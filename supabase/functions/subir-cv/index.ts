import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import { PDFDocument, PDFDict, PDFArray, PDFStream, PDFName, PDFInvalidObject, PDFString, PDFHexString } from "npm:pdf-lib@1.17.1";

const maxBytes = 5_000_000;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
const response = (status: number, payload: Record<string, unknown>) => Response.json(payload, { status, headers: cors });
function key(name: string, legacy: string) {
  const value = Deno.env.get(name);
  return (value ? JSON.parse(value).default : null) || Deno.env.get(legacy) || "";
}
async function readLimited(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}

// Se interpreta la estructura PDF, incluidos objetos comprimidos y nombres escapados.
// Nunca se acepta HTML/SVG renombrado. El archivo se descarga; no se incrusta en el sitio.
export async function normalizarCv(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > maxBytes || !/^%PDF-(1\.[0-7]|2\.0)/.test(new TextDecoder().decode(bytes.subarray(0, 8)))) {
    throw Error("Subí un archivo PDF válido de hasta 5 MB.");
  }
  const source = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  if (source.isEncrypted || source.getPageCount() < 1 || source.getPageCount() > 30) {
    throw Error("El CV debe ser un PDF sin contraseña de hasta 30 páginas.");
  }
  const blocked = new Set(["JS","JavaScript","AA","OpenAction","Launch","RichMedia","EmbeddedFiles","EmbeddedFile","Filespec","EF","XFA","AcroForm","SubmitForm","ImportData","GoToR","GoToE","Rendition","Movie","Sound","3D","Collection"]);
  const seen = new Set<unknown>();
  const todo: unknown[] = source.context.enumerateIndirectObjects().map(([, object]) => object);
  let count = 0;
  while (todo.length) {
    const object = todo.pop();
    if (seen.has(object)) continue;
    seen.add(object);
    if (++count > 20000 || object instanceof PDFInvalidObject) throw Error("El PDF no tiene un formato válido para un CV.");
    if (object instanceof PDFName && blocked.has(object.decodeText())) throw Error("Exportá el CV como PDF sin contenido interactivo ni archivos adjuntos.");
    if (object instanceof PDFStream) todo.push(object.dict);
    if (object instanceof PDFArray) todo.push(...object.asArray());
    if (object instanceof PDFDict) {
      for (const [name, value] of object.entries()) {
        if (blocked.has(name.decodeText())) throw Error("Exportá el CV como PDF sin contenido interactivo ni archivos adjuntos.");
        todo.push(value);
      }
      const action = object.get(PDFName.of("URI"));
      if (action) {
        const uri = source.context.lookup(action);
        const value = uri instanceof PDFString || uri instanceof PDFHexString ? uri.decodeText() : "";
        if (!/^(https:\/\/|mailto:|tel:)/i.test(value) || /[\x00-\x20<>]/.test(value)) {
          throw Error("El PDF contiene un enlace no permitido. Usá enlaces HTTPS, correo o teléfono.");
        }
      }
    }
  }
  const clean = await PDFDocument.create();
  for (const page of await clean.copyPages(source, source.getPageIndices())) clean.addPage(page);
  clean.setTitle("Currículum");
  clean.setAuthor("");
  const result = await clean.save();
  if (result.length > maxBytes) throw Error("El PDF supera 5 MB. Exportalo con un tamaño menor.");
  return result;
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, {status: 204, headers: cors});
  if (request.method !== "POST") return response(405, {error: "Método inválido."});
  const authorization = request.headers.get("Authorization") || "";
  const token = /^Bearer ([^\s]+)$/i.exec(authorization)?.[1];
  if (!token) return response(401, {error: "Ingresá para subir tu CV."});
  try {
    const url = Deno.env.get("SUPABASE_URL") || "";
    const publishable = key("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
    const secret = key("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !publishable || !secret) return response(503, {error: "La subida de CV requiere configuración."});
    const auth = {persistSession: false, autoRefreshToken: false, detectSessionInUrl: false};
    const userClient = createClient(url, publishable, {auth, global: {headers: {Authorization: authorization}}});
    const {data: account, error: authError} = await userClient.auth.getUser(token);
    if (authError || !account.user) return response(401, {error: "Volvé a ingresar para subir tu CV."});
    if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/pdf") {
      return response(415, {error: "Elegí un CV en formato PDF."});
    }
    if (Number(request.headers.get("Content-Length") || 0) > maxBytes) return response(413, {error: "El CV supera 5 MB."});
    // La cuota se consume antes de interpretar el documento para limitar solicitudes costosas.
    const {data: path, error: reserveError} = await userClient.rpc("reservar_cv");
    if (reserveError || !path) return response(reserveError?.code === "42501" ? 403 : 409, {
      error: reserveError?.code === "P0001" ? reserveError.message : "Guardá un borrador de profesional independiente antes de subir tu CV.",
    });
    const bytes = await readLimited(request);
    if (!bytes) return response(413, {error: "El CV supera 5 MB."});
    let clean;
    try { clean = await normalizarCv(bytes); }
    catch (error) {
      const known = error instanceof Error && /^(Subí |El CV |El PDF |El archivo |Exportá )/.test(error.message);
      return response(422, {error: known ? (error as Error).message : "No pudimos leer el PDF. Exportalo nuevamente como un PDF sin contraseña."});
    }
    const adminClient = createClient(url, secret, {auth});
    const {error: uploadError} = await adminClient.storage.from("cv-fichas").upload(path, clean, {
      contentType: "application/pdf", cacheControl: "300", upsert: false,
    });
    if (uploadError) return response(502, {error: "No se pudo guardar el CV. Probá de nuevo."});
    return response(200, {path});
  } catch { return response(500, {error: "No se pudo completar la subida del CV."}); }
});

