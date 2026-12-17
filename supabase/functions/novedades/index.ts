import { createClient } from "npm:@supabase/supabase-js@2.119.0";

// Muro de novedades.
//  "publicar": revisa el texto con la moderación automática (OpenAI) y guarda la publicación.
//              La imagen, si hay, ya pasó por "subir-foto" con destino "muro".
//              El video va como link (YouTube, Vimeo o Instagram): MiDi no lo guarda ni lo incrusta.
//  "borrar":   la borra quien la publicó o Gestión, junto con su imagen.

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
const response = (status: number, payload: Record<string, unknown>) => Response.json(payload, { status, headers: cors });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Deja el link de video en una forma única y segura, o devuelve null si no es de una plataforma admitida.
export function normalizarVideo(valor: string): string | null {
  let url: URL;
  try { url = new URL(valor.trim()); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || (url.port && url.port !== "443")) return null;
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, "");
  const parts = url.pathname.split("/").filter(Boolean);
  const yt = /^[A-Za-z0-9_-]{11}$/;
  if (host === "youtube.com" || host === "music.youtube.com") {
    if (parts[0] === "watch" && yt.test(url.searchParams.get("v") || "")) return "https://www.youtube.com/watch?v=" + url.searchParams.get("v");
    if (["shorts", "live", "embed"].includes(parts[0]) && yt.test(parts[1] || "")) {
      return parts[0] === "shorts" ? "https://www.youtube.com/shorts/" + parts[1] : "https://www.youtube.com/watch?v=" + parts[1];
    }
    return null;
  }
  if (host === "youtu.be") return yt.test(parts[0] || "") ? "https://www.youtube.com/watch?v=" + parts[0] : null;
  if (host === "vimeo.com") {
    const id = parts.find((part) => /^[0-9]{1,12}$/.test(part));
    return id ? "https://vimeo.com/" + id : null;
  }
  if (host === "instagram.com") {
    const kind = parts[0] === "reels" ? "reel" : parts[0];
    if (["p", "reel", "tv"].includes(kind) && /^[A-Za-z0-9_-]{5,40}$/.test(parts[1] || "")) return `https://www.instagram.com/${kind}/${parts[1]}/`;
    return null;
  }
  return null;
}

function key(name: string, legacy: string) {
  const value = Deno.env.get(name);
  return (value ? JSON.parse(value).default : null) || Deno.env.get(legacy) || "";
}

// true = apto, false = no apto, null = no se pudo revisar.
async function textoApto(texto: string): Promise<boolean | null> {
  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) return null;
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch("https://api.openai.com/v1/moderations", {
      method: "POST", signal: controller.signal,
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "omni-moderation-latest", input: texto }),
    });
    if (!res.ok) { await res.body?.cancel(); return null; }
    const result = (await res.json())?.results?.[0];
    if (typeof result?.flagged !== "boolean") return null;
    const scores = Object.values(result.category_scores || {}).filter((n) => typeof n === "number") as number[];
    return !result.flagged && !scores.some((score) => score >= 0.4);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return response(405, { error: "Método inválido." });
  const authorization = request.headers.get("Authorization") || "";
  const token = /^Bearer ([^\s]+)$/i.exec(authorization)?.[1];
  if (!token) return response(401, { error: "Ingresá para continuar." });
  try {
    const url = Deno.env.get("SUPABASE_URL") || "";
    const publishable = key("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
    const secret = key("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !publishable || !secret) return response(503, { error: "Falta configuración del servidor." });
    const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
    const user = createClient(url, publishable, { auth, global: { headers: { Authorization: authorization } } });
    const { data: account, error: authError } = await user.auth.getUser(token);
    if (authError || !account.user) return response(401, { error: "Volvé a ingresar para continuar." });
    const server = createClient(url, secret, { auth });

    let body;
    try { body = await request.json(); } catch { return response(400, { error: "Solicitud inválida." }); }

    if (body?.accion === "borrar") {
      if (!UUID.test(String(body.id || ""))) return response(400, { error: "Publicación inválida." });
      const { data, error } = await user.rpc("borrar_publicacion", { p_id: body.id });
      if (error) return response(error.code === "42501" ? 403 : 400, { error: error.message });
      if (data?.imagen_ruta) {
        const removed = await server.storage.from("fotos-fichas").remove([data.imagen_ruta]);
        if (removed.error) console.error("novedades: no se pudo borrar la imagen", removed.error);
      }
      return response(200, { borrada: true });
    }

    if (body?.accion !== "publicar") return response(400, { error: "Acción inválida." });
    const texto = String(body.texto || "").replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    const imagen = body.imagen ? String(body.imagen) : null;
    if (texto.length < 1 || texto.length > 500) return response(400, { error: "Escribí hasta 500 caracteres." });
    if (imagen && !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg$/.test(imagen)) return response(400, { error: "Volvé a subir la imagen." });
    const videoTexto = body.video ? String(body.video).slice(0, 300) : "";
    const video = videoTexto ? normalizarVideo(videoTexto) : null;
    if (videoTexto && !video) return response(400, { error: "El link del video tiene que ser de YouTube, Vimeo o Instagram." });

    const apto = await textoApto(texto);
    if (apto === null) return response(503, { error: "No pudimos revisar el texto en este momento. Probá de nuevo en un rato." });
    if (!apto) return response(422, { error: "Ese texto no se puede publicar. Revisalo y probá de nuevo." });

    const { data, error } = await server.rpc("crear_publicacion", { p_usuario: account.user.id, p_texto: texto, p_imagen: imagen, p_video: video });
    if (error) return response(error.code === "42501" ? 403 : 400, { error: error.message });
    return response(200, { id: data?.id });
  } catch (error) {
    console.error("novedades: error inesperado", error);
    return response(500, { error: "No se pudo completar la acción. Probá de nuevo." });
  }
});
