import { withSupabase } from "npm:@supabase/server@1.10.0";

// Solo el Cron con la clave secreta del proyecto puede entrar. No acepta IDs de
// fichas del llamador: procesa únicamente la cola de fichas ya eliminadas en SQL.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

type Result = { data: unknown; error: { message: string } | null };
type Server = {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<Result>;
  storage: { from(bucket: string): {
    list(prefix: string, options: { limit: number; offset: number }): PromiseLike<Result>;
    remove(paths: string[]): PromiseLike<Result>;
  } };
};

async function removeFiles(server: Server, ficha: string) {
  let count = 0;
  for (const name of ["fotos-fichas", "cv-fichas"]) {
    const bucket = server.storage.from(name), paths: string[] = [];
    // Se termina de paginar antes de borrar: borrar la primera página alteraría
    // el offset y dejaría archivos sin visitar.
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await bucket.list(ficha, { limit: 1000, offset });
      if (error) throw Error(error.message);
      if (!Array.isArray(data)) throw Error("No se pudo leer la carpeta de archivos.");
      for (const item of data) {
        if (item.id && typeof item.name === "string") {
          if (item.name.includes("/") || item.name === "." || item.name === "..") throw Error("Ruta de archivo inválida.");
          paths.push(`${ficha}/${item.name}`);
        }
      }
      if (data.length < 1000) break;
    }
    for (let i = 0; i < paths.length; i += 100) {
      const { error } = await bucket.remove(paths.slice(i, i + 100));
      if (error) throw Error(error.message);
    }
    count += paths.length;
  }
  return count;
}

export async function cleanExpiredFiles(server: Server) {
  const { data, error } = await server.rpc("reclamar_archivos_basicas_vencidas");
  if (error) throw Error(error.message);
  if (!Array.isArray(data)) throw Error("No se pudo leer la cola de limpieza.");
  const result = { fichas: 0, archivos: 0, pendientes: 0 };
  for (const row of data) {
    if (!uuid.test(row.ficha) || !uuid.test(row.reclamo)) throw Error("Reclamo de limpieza inválido.");
    try {
      const removed = await removeFiles(server, row.ficha);
      const ack = await server.rpc("finalizar_archivos_basica_vencida", { p_ficha: row.ficha, p_reclamo: row.reclamo });
      if (ack.error || ack.data !== true) throw Error(ack.error?.message || "El reclamo de limpieza cambió.");
      result.fichas++; result.archivos += removed;
    } catch (error) {
      result.pendientes++;
      const note = error instanceof Error ? error.message : "No se pudo limpiar la carpeta.";
      const retry = await server.rpc("finalizar_archivos_basica_vencida", {
        p_ficha: row.ficha, p_reclamo: row.reclamo, p_error: note,
      });
      if (retry.error) throw Error(retry.error.message);
    }
  }
  return result;
}

export default {
  fetch: withSupabase({ auth: "secret" }, async (request, ctx) => {
    if (request.method !== "POST") return Response.json({ error: "Método inválido." }, { status: 405, headers });
    try {
      const result = await cleanExpiredFiles(ctx.supabaseAdmin);
      return Response.json(result, { status: result.pendientes ? 207 : 200, headers });
    } catch (error) {
      console.error("limpiar-fichas-basicas: no se pudo completar la limpieza", error);
      return Response.json({ error: "La limpieza no se completó. Se reintentará en la próxima ejecución." }, { status: 500, headers });
    }
  }),
};
