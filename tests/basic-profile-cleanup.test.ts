import assert from "node:assert/strict";
import worker, { cleanExpiredFiles } from "../supabase/functions/limpiar-fichas-basicas/index.ts";

const ficha = "00000000-0000-4000-8000-000000000001";
const reclamo = "00000000-0000-4000-8000-000000000002";

Deno.test("Storage: paginar antes de borrar; limpiar solo carpetas reclamadas en fotos y CV", async () => {
  const calls: string[] = [], removed: string[] = [];
  const server = {
    rpc: async (name: string) => ({ data: name === "reclamar_archivos_basicas_vencidas" ? [{ ficha, reclamo }] : true, error: null }),
    storage: { from: (bucket: string) => ({
      list: async (prefix: string, { offset }: { offset: number }) => {
        assert.equal(prefix, ficha); calls.push(`${bucket}:list:${offset}`);
        return { data: bucket === "cv-fichas" ? [{ id: "cv", name: "documento.pdf" }] : Array.from({ length: offset === 0 ? 1000 : 1 }, (_, i) => ({ id: `f${offset + i}`, name: `${offset + i}.jpg` })), error: null };
      },
      remove: async (paths: string[]) => { assert.ok(paths.length <= 100); calls.push(`${bucket}:remove`); removed.push(...paths); return { data: null, error: null }; },
    }) },
  };
  assert.deepEqual(await cleanExpiredFiles(server), { fichas: 1, archivos: 1002, pendientes: 0 });
  assert.ok(calls.indexOf("fotos-fichas:list:1000") < calls.indexOf("fotos-fichas:remove"));
  assert.equal(removed.length, new Set(removed).size);
  assert.ok(removed.every((path) => path.startsWith(ficha + "/")));
});

Deno.test("Storage: un fallo conserva el reclamo para reintentar y no confirma la limpieza", async () => {
  const acks: Record<string, unknown>[] = [];
  const result = await cleanExpiredFiles({
    rpc: async (name, args) => {
      if (name === "reclamar_archivos_basicas_vencidas") return { data: [{ ficha, reclamo }], error: null };
      acks.push(args || {}); return { data: true, error: null };
    },
    storage: { from: () => ({ list: async () => ({ data: null, error: { message: "Storage no disponible" } }), remove: async () => { throw Error("No debía borrar"); } }) },
  });
  assert.deepEqual(result, { fichas: 0, archivos: 0, pendientes: 1 });
  assert.equal(acks.length, 1); assert.equal(acks[0].p_error, "Storage no disponible");
});

Deno.test("la función rechaza llamadas sin clave o con clave publicable", async () => {
  const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_prueba_solo_local" }), SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: "sb_publishable_prueba_solo_local" }) };
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, Deno.env.get(name)]));
  try {
    for (const [name, value] of Object.entries(env)) Deno.env.set(name, value);
    for (const key of [null, "sb_publishable_prueba_solo_local"]) {
      const headers = new Headers();
      if (key) headers.set("apikey", key);
      const response = await worker.fetch(new Request("https://example.test", { method: "POST", headers }));
      assert.equal(response.status, 401);
    }
  } finally {
    for (const [name, value] of Object.entries(previous)) value === undefined ? Deno.env.delete(name) : Deno.env.set(name, value);
  }
});
