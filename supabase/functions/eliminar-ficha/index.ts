import { createClient } from "npm:@supabase/supabase-js@2.119.0";

// Eliminación completa de una ficha:
//  1. La base verifica el permiso (titular o Gestión con segundo factor) y borra la ficha
//     con sus recomendaciones, postulaciones, oportunidades y datos de Conecta.
//  2. Se borran sus fotos, galería y CV del almacenamiento.
//  3. Si la elimina el propio titular, se borra también su cuenta de ingreso.
// Gestión puede además limpiar archivos que quedaron de fichas eliminadas antes ("limpiar").

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
const response = (status: number, payload: Record<string, unknown>) => Response.json(payload, { status, headers: cors });
const BUCKETS = ["fotos-fichas", "cv-fichas"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function key(name: string, legacy: string) {
  const value = Deno.env.get(name);
  return (value ? JSON.parse(value).default : null) || Deno.env.get(legacy) || "";
}

// deno-lint-ignore no-explicit-any
async function listAll(server: any, bucket: string, prefix: string) {
  const items: { name: string; id: string | null }[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await server.storage.from(bucket).list(prefix, { limit: 1000, offset });
    if (error) throw error;
    items.push(...data);
    if (data.length < 1000) return items;
  }
}

// Borra todos los archivos de la carpeta de una ficha en los buckets indicados.
// deno-lint-ignore no-explicit-any
async function removeFolder(server: any, ficha: string, buckets = BUCKETS) {
  let total = 0;
  for (const bucket of buckets) {
    const paths = (await listAll(server, bucket, ficha)).filter((item) => item.id).map((item) => `${ficha}/${item.name}`);
    for (let i = 0; i < paths.length; i += 100) {
      const { error } = await server.storage.from(bucket).remove(paths.slice(i, i + 100));
      if (error) throw error;
    }
    total += paths.length;
  }
  return total;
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
    if (!url || !publishable || !secret) return response(503, { error: "La eliminación requiere configuración." });
    const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
    const user = createClient(url, publishable, { auth, global: { headers: { Authorization: authorization } } });
    const { data: account, error: authError } = await user.auth.getUser(token);
    if (authError || !account.user) return response(401, { error: "Volvé a ingresar para continuar." });
    const server = createClient(url, secret, { auth });

    let body;
    try { body = await request.json(); } catch { return response(400, { error: "Solicitud inválida." }); }

    if (body?.accion === "limpiar") {
      // Solo Gestión con segundo factor.
      const { data: allowed, error } = await user.rpc("soy_moderador");
      if (error || allowed !== true) return response(403, { error: "Ingresá a Gestión con segundo factor." });
      const existing = new Set<string>();
      for (let from = 0; ; from += 1000) {
        const { data, error: listError } = await server.from("fichas").select("id").range(from, from + 999);
        if (listError) throw listError;
        for (const row of data) existing.add(row.id);
        if (data.length < 1000) break;
      }
      let removed = 0;
      for (const bucket of BUCKETS) {
        const folders = (await listAll(server, bucket, "")).filter((item) => !item.id && UUID.test(item.name) && !existing.has(item.name));
        for (const folder of folders) removed += await removeFolder(server, folder.name, [bucket]);
      }
      return response(200, { archivos: removed });
    }

    const ficha = String(body?.ficha || "");
    if (!UUID.test(ficha) || !Number.isSafeInteger(body?.version)) return response(400, { error: "Ficha inválida." });
    const { data: row } = await server.from("fichas").select("titular").eq("id", ficha).maybeSingle();
    const own = Boolean(row && row.titular === account.user.id);

    // La base comprueba permiso y versión, y borra la ficha con todo lo asociado.
    const { error: deleteError } = await user.rpc("eliminar_ficha", { p_ficha: ficha, p_version: body.version });
    if (deleteError) {
      return response(deleteError.code === "42501" ? 403 : 409, { error: deleteError.message || "No se pudo eliminar la ficha." });
    }

    let files = 0;
    try {
      files = await removeFolder(server, ficha);
    } catch {
      return response(207, { fichaEliminada: true, error: "La ficha se eliminó, pero quedaron archivos. Gestión puede borrarlos con «Limpiar archivos»." });
    }

    if (own) {
      const { error: userError } = await server.auth.admin.deleteUser(account.user.id);
      if (userError) {
        return response(207, { fichaEliminada: true, archivos: files, error: "La ficha y sus archivos se eliminaron, pero no la cuenta de ingreso. Escribí a MiDi para completarlo." });
      }
    }
    return response(200, { fichaEliminada: true, archivos: files, cuentaEliminada: own });
  } catch {
    return response(500, { error: "No se pudo completar la eliminación. Probá de nuevo." });
  }
});
