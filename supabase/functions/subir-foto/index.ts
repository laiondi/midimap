import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import jpeg from "npm:jpeg-js@0.4.4";
// @deno-types="npm:@types/pngjs@6.0.5"
import { PNG } from "npm:pngjs@7.0.0";
import { Buffer } from "node:buffer";

const maxBytes = 1_500_000;
const maxDimension = 1600;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type, x-midi-imagen, x-midi-consentimiento",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function response(status: number, payload: Record<string, unknown>) {
  return Response.json(payload, { status, headers: cors });
}

function defaultKey(mapName: string, legacyName: string): string {
  const value = Deno.env.get(mapName);
  return (value ? JSON.parse(value).default : null) || Deno.env.get(legacyName) || "";
}

async function readLimited(request: Request, limit = maxBytes): Promise<Uint8Array | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

const sofMarkers = new Set([0xc0, 0xc1, 0xc2]);

function jpegValido(bytes: Uint8Array) {
  if (bytes.length < 32 || bytes[0] !== 0xff || bytes[1] !== 0xd8
    || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return false;

  let dimensionsFound = false;
  let i = 2;
  while (i + 4 < bytes.length) {
    if (bytes[i++] !== 0xff) return false;
    while (bytes[i] === 0xff) i++;
    const marker = bytes[i++];
    const length = bytes[i] * 256 + bytes[i + 1];
    if (length < 2 || i + length > bytes.length - 2) return false;
    if (sofMarkers.has(marker)) {
      if (dimensionsFound || length < 8 || bytes[i + 2] !== 8) return false;
      const height = bytes[i + 3] * 256 + bytes[i + 4];
      const width = bytes[i + 5] * 256 + bytes[i + 6];
      if (!width || !height || width > maxDimension || height > maxDimension) return false;
      dimensionsFound = true;
    }
    if (marker === 0xda) return dimensionsFound;
    i += length;
  }
  return false;
}

const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function pngCrc(bytes: Uint8Array, start: number, end: number) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function pngValido(bytes: Uint8Array) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 57 || !signature.every((value, i) => bytes[i] === value)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  let width = 0, height = 0, channels = 0;
  let imageData = false, dataClosed = false, ended = false;
  for (let offset = 8; offset < bytes.length;) {
    if (offset + 12 > bytes.length) return false;
    const size = view.getUint32(offset);
    const data = offset + 8, end = data + size;
    if (end + 4 > bytes.length || pngCrc(bytes, offset + 4, end) !== view.getUint32(end)) return false;
    const type = String.fromCharCode(...bytes.subarray(offset + 4, data));
    if (offset === 8 && type !== "IHDR") return false;
    if (type === "IHDR") {
      if (offset !== 8 || size !== 13) return false;
      width = view.getUint32(data); height = view.getUint32(data + 4);
      channels = bytes[data + 9] === 6 ? 4 : bytes[data + 9] === 2 ? 3 : 0;
      if (!width || !height || width > maxDimension || height > maxDimension || !channels
        || bytes[data + 8] !== 8 || bytes[data + 10] || bytes[data + 11] || bytes[data + 12]) return false;
    } else if (type === "IDAT") {
      if (dataClosed) return false;
      imageData = true;
      parts.push(bytes.subarray(data, end));
    } else if (type === "IEND") {
      if (size || !imageData || end + 4 !== bytes.length) return false;
      ended = true;
    } else {
      // Canvas normalizes the upload; no scripts, animation or arbitrary metadata.
      const safeChunks: Record<string, number> = { sRGB: 1, gAMA: 4, cHRM: 32, pHYs: 9 };
      if (safeChunks[type] !== size) return false;
      if (imageData) dataClosed = true;
    }
    offset = end + 4;
  }
  if (!ended) return false;
  // Bound decompression and verify the raster's row lengths and filter bytes.
  const rowSize = width * channels + 1, expected = rowSize * height;
  try {
    const reader = new Blob(parts.map(part => new Uint8Array(part).buffer)).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
    let decoded = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return decoded === expected;
      if (decoded + value.length > expected) { await reader.cancel(); return false; }
      for (let i = (rowSize - decoded % rowSize) % rowSize; i < value.length; i += rowSize) {
        if (value[i] > 4) { await reader.cancel(); return false; }
      }
      decoded += value.length;
    }
  } catch {
    return false;
  }
}

// Se descodifican los píxeles y se crea un archivo nuevo; nunca se almacena el original.
function jpegNuevo(image: {width: number; height: number; data: Uint8Array}) {
  for (const quality of [86, 72, 60]) {
    const bytes = new Uint8Array(jpeg.encode({width: image.width, height: image.height, data: image.data}, quality).data);
    if (bytes.length <= maxBytes) return bytes;
  }
  throw Error("La imagen optimizada supera 1,5 MB. Elegí una imagen más pequeña.");
}
async function normalizarImagen(bytes: Uint8Array, png: boolean) {
  if (png) {
    if (!await pngValido(bytes)) throw Error("PNG inválido o demasiado grande.");
    const image = PNG.sync.read(Buffer.from(bytes), {checkCRC: true});
    const output = new PNG({width: image.width, height: image.height, colorType: 6});
    output.data = image.data;
    const clean = new Uint8Array(PNG.sync.write(output, {colorType: 6, inputColorType: 6, deflateLevel: 7}));
    if (clean.length > maxBytes) throw Error("La imagen optimizada supera 1,5 MB.");
    return clean;
  }
  if (!jpegValido(bytes)) throw Error("JPG inválido o demasiado grande.");
  const image = jpeg.decode(bytes, {useTArray: true, formatAsRGBA: true, tolerantDecoding: false, maxResolutionInMP: 2.56, maxMemoryUsageInMB: 64});
  return jpegNuevo({width: image.width, height: image.height, data: image.data});
}
function imagenesParaAnalizar(bytes: Uint8Array, png: boolean) {
  if (!png) return [bytes];
  // El PNG conserva su transparencia. El análisis considera ambos fondos para evitar contenido oculto por alfa.
  const image = PNG.sync.read(Buffer.from(bytes), {checkCRC: true});
  return [255, 0].map(background => {
    const pixels = new Uint8Array(image.data.length);
    for (let i = 0; i < pixels.length; i += 4) {
      const alpha = image.data[i + 3] / 255;
      for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(image.data[i + c] * alpha + background * (1 - alpha));
      pixels[i + 3] = 255;
    }
    return jpegNuevo({width: image.width, height: image.height, data: pixels});
  });
}
const moderationModel = "omni-moderation-latest";
const imageCategories = ["sexual", "violence", "violence/graphic", "self-harm"];
function interpretarAnalisis(payload: any) {
  if (!Array.isArray(payload?.results) || !payload.results.length || payload.results.length > 4) throw Error("Respuesta de moderación incompleta.");
  const scores: Record<string, number> = {};
  let flagged = false;
  for (const result of payload.results) {
    if (typeof result.flagged !== "boolean") throw Error("Respuesta de moderación inválida.");
    flagged ||= result.flagged;
    for (const category of imageCategories) {
      const score = result.category_scores?.[category];
      if (!Number.isFinite(score) || score < 0 || score > 1 || typeof result.categories?.[category] !== "boolean"
        || !result.category_applied_input_types?.[category]?.includes("image")) throw Error("Categorías de imagen incompletas.");
      scores[category] = Math.max(scores[category] || 0, score);
      flagged ||= result.categories[category];
    }
  }
  // Política inicial conservadora, revisable por MiDi. Los puntajes no son porcentajes de certeza.
  const blocked = scores.sexual >= 0.90 || scores["violence/graphic"] >= 0.90;
  const reasons = imageCategories.filter(category => scores[category] >= 0.20 || payload.results.some((r: any) => r.categories[category]));
  const review = flagged || reasons.length > 0;
  return {estado: blocked ? "bloqueada" : review ? "revision_prioritaria" : "sin_alertas", motivos: reasons, puntajes: scores, modelo: moderationModel};
}
// Motivos acotados: no se guardan claves, imágenes ni mensajes completos del proveedor.
function analisisPendiente(motivo: string, status?: number) {
  console.warn(JSON.stringify({evento: "moderacion_imagen_pendiente", motivo, ...(status ? {http_status: status} : {})}));
  return {estado: "pendiente_analisis", motivos: [motivo], puntajes: {}, modelo: null};
}
async function analizarImagen(bytes: Uint8Array, png: boolean) {
  const apiKey = Deno.env.get("OPENAI_API_KEY")?.trim();
  if (!apiKey) return analisisPendiente("servicio_no_configurado");
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch("https://api.openai.com/v1/moderations", {
      method: "POST", signal: controller.signal,
      headers: {Authorization: "Bearer " + apiKey, "Content-Type": "application/json"},
      body: JSON.stringify({model: moderationModel, input: imagenesParaAnalizar(bytes, png).map(image => ({
        type: "image_url", image_url: {url: "data:image/jpeg;base64," + Buffer.from(image).toString("base64")},
      }))}),
    });
    if (!res.ok) {
      let code = "";
      if (res.status === 429) {
        try { const body = await readLimited(res as unknown as Request, 4096); code = body ? JSON.parse(new TextDecoder().decode(body))?.error?.code : ""; } catch { /* solo se usa un código conocido */ }
      } else await res.body?.cancel();
      const reason = res.status === 401 ? "clave_analisis_invalida" : res.status === 403 ? "analisis_sin_permiso"
        : res.status === 429 ? (code === "insufficient_quota" ? "cuota_analisis_agotada" : "limite_analisis")
        : res.status === 400 ? "solicitud_analisis_invalida" : "analisis_no_disponible";
      return analisisPendiente(reason, res.status);
    }
    const body = await readLimited(res as unknown as Request, 65536);
    if (!body) return analisisPendiente("respuesta_analisis_invalida");
    try { return interpretarAnalisis(JSON.parse(new TextDecoder().decode(body))); }
    catch { return analisisPendiente("respuesta_analisis_invalida"); }
  } catch {
    return analisisPendiente(controller.signal.aborted ? "analisis_tiempo_agotado" : "analisis_sin_conexion");
  } finally { clearTimeout(timeout); }
}
async function hashImagen(bytes: Uint8Array) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer))).map(x => x.toString(16).padStart(2, "0")).join("");
}

export async function handleImageRequest(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, {status: 204, headers: cors});
  if (request.method !== "POST") return response(405, {error: "Método inválido."});
  const authorization = request.headers.get("Authorization") || "";
  const token = /^Bearer ([^\s]+)$/i.exec(authorization)?.[1];
  if (!token) return response(401, {error: "Ingresá para subir una imagen."});
  try {
    const url = Deno.env.get("SUPABASE_URL") || "";
    const publishable = defaultKey("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
    const secret = defaultKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !publishable || !secret) return response(503, {error: "La subida de imágenes requiere configuración."});
    const auth = {persistSession: false, autoRefreshToken: false, detectSessionInUrl: false};
    const user = createClient(url, publishable, {auth, global: {headers: {Authorization: authorization}}});
    const {data: account, error: authError} = await user.auth.getUser(token);
    if (authError || !account.user) return response(401, {error: "Volvé a ingresar para continuar."});
    const server = createClient(url, secret, {auth});
    const contentType = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
    let reservation: any, bytes: Uint8Array, png = false;
    if (contentType === "application/json") {
      // Acciones administrativas: todas pasan primero por una función que exige rol y AAL2.
      const body = await readLimited(request, 2048);
      if (!body) return response(413, {error: "Solicitud demasiado grande."});
      let data;
      try { data = JSON.parse(new TextDecoder().decode(body)); } catch { return response(400, {error: "Solicitud inválida."}); }
      if (!/^[a-f0-9-]{36}$/.test(data.id || "") || !Number.isSafeInteger(data.version)) return response(400, {error: "Imagen inválida."});
      if (["aprobar", "rechazar"].includes(data.accion)) {
        const result = await user.rpc("resolver_imagen_moderada", {p_id: data.id, p_version: data.version, p_accion: data.accion, p_nota: data.nota});
        if (result.error) return response(result.error.code === "42501" ? 403 : 409, {error: result.error.message});
        if (data.accion === "rechazar") {
          const removed = await server.storage.from(result.data.bucket).remove([result.data.ruta]);
          if (removed.error) return response(502, {error: "La imagen quedó retirada. Falta borrar el archivo: actualizá Seguridad y repetí Rechazar para completar la retirada."});
        }
        return response(200, result.data);
      }
      if (data.accion !== "reanalizar") return response(400, {error: "Acción inválida."});
      const result = await user.rpc("preparar_reanalisis_imagen", {p_id: data.id, p_version: data.version});
      if (result.error) return response(result.error.code === "42501" ? 403 : 409, {error: result.error.message});
      reservation = result.data;
      const file = await server.storage.from(reservation.bucket).download(reservation.ruta);
      if (file.error || !file.data || file.data.size > maxBytes) return response(502, {error: "No se pudo recuperar la imagen privada. Actualizá la lista y reintentá más tarde."});
      bytes = new Uint8Array(await file.data.arrayBuffer()); png = reservation.ruta.endsWith(".png");
      // La recuperación de publicidad también valida y limpia el archivo antes de habilitarlo.
      if (reservation.bucket === "fotos-patrocinios") {
        try { bytes = await normalizarImagen(bytes, png); }
        catch { return response(422, {error: "El archivo de publicidad no es válido. Volvé a subir una imagen JPG o PNG desde Publicidad."}); }
        const clean = await server.storage.from(reservation.bucket).upload(reservation.ruta, bytes,
          {contentType: png ? "image/png" : "image/jpeg", upsert: true, cacheControl: "0"});
        if (clean.error) return response(502, {error: "No se pudo guardar la imagen de publicidad validada."});
      }
    } else {
      const target = request.headers.get("x-midi-imagen") || "ficha";
      png = target === "patrocinio" && contentType === "image/png";
      if (contentType !== "image/jpeg" && !png) return response(415, {error: "Subí una imagen JPG o un PNG de publicidad desde el formulario."});
      if (Number(request.headers.get("Content-Length") || 0) > maxBytes) return response(413, {error: "La imagen supera 1,5 MB."});
      const reserved = await user.rpc("reservar_imagen_moderada", {p_destino: target, p_tipo: contentType,
        p_consentimiento: request.headers.get("x-midi-consentimiento") || ""});
      if (reserved.error || !reserved.data) return response(reserved.error?.code === "42501" ? 403 : 409,
        {error: reserved.error?.message || "No se pudo preparar la carga. Revisá el SQL de moderación."});
      reservation = reserved.data;
      try {
        const raw = await readLimited(request);
        if (!raw) throw Error("La imagen supera 1,5 MB.");
        bytes = await normalizarImagen(raw, png);
      } catch {
        await server.rpc("registrar_analisis_imagen", {p_id: reservation.id, p_version: reservation.version, p_estado: "fallida", p_sha256: null, p_modelo: null, p_motivos: ["archivo_invalido"], p_puntajes: {}});
        return response(422, {error: "La imagen no es válida. Elegí otra de hasta 1600 px y volvé a cargarla desde el formulario."});
      }
      const saved = await server.storage.from(reservation.bucket).upload(reservation.ruta, bytes,
        {contentType: png ? "image/png" : "image/jpeg", upsert: false, cacheControl: "0"});
      if (saved.error) {
        await server.rpc("registrar_analisis_imagen", {p_id: reservation.id, p_version: reservation.version, p_estado: "fallida", p_sha256: null, p_modelo: null, p_motivos: ["error_almacenamiento"], p_puntajes: {}});
        return response(502, {error: "No se pudo guardar la imagen privada."});
      }
    }
    // La decisión se basa en la reserva autorizada de la base, no en una bandera del navegador.
    // La función SQL vuelve a exigir administrador con segundo factor y bucket de publicidad.
    if (reservation.bucket === "fotos-patrocinios") {
      const result = await user.rpc("registrar_publicidad_verificada", {p_id: reservation.id,
        p_version: reservation.version, p_sha256: await hashImagen(bytes)});
      if (result.error) return response(result.error.code === "42501" ? 403 : 409,
        {error: "La imagen quedó privada, pero no se pudo habilitar. Revisá la migración de publicidad y tu segundo factor."});
      return response(201, {path: reservation.ruta, id: reservation.id, estado: "aprobada", analisis: "no_requerido_gestion"});
    }
    const analysis = await analizarImagen(bytes, png);
    const result = await server.rpc("registrar_analisis_imagen", {p_id: reservation.id, p_version: reservation.version,
      p_estado: analysis.estado, p_sha256: await hashImagen(bytes), p_modelo: analysis.modelo, p_motivos: analysis.motivos, p_puntajes: analysis.puntajes});
    if (result.error) return response(409, {error: "La imagen quedó privada, pero no se pudo registrar el análisis. Revisá Seguridad antes de reintentar."});
    if (analysis.estado === "bloqueada") return response(422, {error: "La imagen fue bloqueada por posibles contenidos no permitidos. Podés elegir otra o solicitar revisión desde Mi ficha.", id: reservation.id, estado: analysis.estado, motivos: analysis.motivos});
    return response(analysis.estado === "sin_alertas" ? 201 : 202, {path: reservation.ruta, id: reservation.id, estado: analysis.estado, motivos: analysis.motivos});
  } catch {
    return response(500, {error: "No se pudo completar la revisión. La imagen no se publicará sin los controles requeridos."});
  }
}

Deno.serve(handleImageRequest);
