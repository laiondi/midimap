import { createClient } from "npm:@supabase/supabase-js@2.119.0";

// Ficha básica: al ingresar por primera vez la persona aparece en el mapa con nombre, localidad
// y rubro, sin esperar la revisión de MiDi. Antes de publicarlo, el nombre pasa por la revisión
// automática de textos (OpenAI). Si el servicio no responde, no se publica nada.

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
const response = (status: number, payload: Record<string, unknown>) => Response.json(payload, { status, headers: cors });
const moderationModel = "omni-moderation-latest";

function key(name: string, legacy: string) {
  const value = Deno.env.get(name);
  return (value ? JSON.parse(value).default : null) || Deno.env.get(legacy) || "";
}

// true = apto, false = no apto, null = no se pudo revisar.
async function nombreApto(nombre: string): Promise<boolean | null> {
  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) return null;
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch("https://api.openai.com/v1/moderations", {
      method: "POST", signal: controller.signal,
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ model: moderationModel, input: nombre }),
    });
    if (!res.ok) { await res.body?.cancel(); return null; }
    const payload = await res.json();
    const result = payload?.results?.[0];
    if (typeof result?.flagged !== "boolean") return null;
    // Política estricta para un texto que se publica sin revisión humana.
    const scores = Object.values(result.category_scores || {}).filter((n) => typeof n === "number") as number[];
    return !result.flagged && !scores.some((score) => score >= 0.3);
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

    let body;
    try { body = await request.json(); } catch { return response(400, { error: "Solicitud inválida." }); }
    const nombre = String(body?.nombre || "").replace(/\s+/g, " ").trim();
    const localidad = String(body?.localidad || "");
    const categoria = String(body?.categoria || "");
    if (nombre.length < 2 || nombre.length > 70) return response(400, { error: "Escribí un nombre de entre 2 y 70 caracteres." });
    if (!/^[a-z0-9-]{1,60}$/.test(localidad) || !/^[a-z0-9-]{1,40}$/.test(categoria)) return response(400, { error: "Elegí la localidad y el rubro." });

    const apto = await nombreApto(nombre);
    if (apto === null) return response(503, { error: "No pudimos revisar el nombre en este momento. Probá de nuevo en un rato o completá tu ficha para que la revise MiDi." });
    if (!apto) return response(422, { error: "Ese nombre no se puede publicar. Probá con otro, o completá tu ficha para que la revise MiDi." });

    const server = createClient(url, secret, { auth });
    const { data: result, error } = await server.rpc("crear_ficha_basica", {
      p_usuario: account.user.id, p_nombre: nombre, p_localidad: localidad, p_categoria: categoria,
    });
    if (error) {
      const status = error.code === "42501" ? 403 : 400;
      return response(status, { error: error.message || "No se pudo crear la ficha." });
    }
    return response(200, { ficha: result?.ficha, creada: Boolean(result?.creada) });
  } catch (error) {
    console.error("crear-ficha-basica: error inesperado", error);
    return response(500, { error: "No se pudo crear la ficha. Probá de nuevo." });
  }
});
