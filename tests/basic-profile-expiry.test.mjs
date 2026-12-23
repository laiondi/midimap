import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import '../docs/basic-profile.js';

const migration = '20261223090000_vencimiento_fichas_basicas.sql';
const migrations = new URL('../supabase/migrations/', import.meta.url);
const day = 86400000;

test('el aviso usa el reloj del servidor y distingue revisión, vencimiento y ficha completa', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const received = MidiBasicProfile.received({ vence: new Date(now + 7 * day).toISOString(), ahora: new Date(now).toISOString() }, now - day);
  assert.match(MidiBasicProfile.notice(received, now - day).text, /7 días/);
  assert.equal(MidiBasicProfile.notice(received, now + 5 * day).kind, 'urgent');
  assert.equal(MidiBasicProfile.notice(received, now + 6 * day).kind, 'expired');
  assert.equal(MidiBasicProfile.notice({ ...received, en_revision: true }, now + 20 * day).kind, 'review');
  assert.equal(MidiBasicProfile.notice({ vence: null }), null);
  assert.match(MidiBasicProfile.notice({ eliminada: true }).text, /cuenta sigue activa/);
});

test('ciclo completo de las fichas básicas contra todas las migraciones reales', async (t) => {
  const db = new PGlite();
  const query = (sql, args = []) => db.query(sql, args);
  const scalar = async (sql, args = []) => (await query(sql, args)).rows[0]?.value;
  const identity = (id, aal = 'aal1') => query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: id, aal })]);
  const account = async () => {
    const id = randomUUID();
    await query('insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())', [id, `${id}@example.test`]);
    return id;
  };
  const basic = async () => {
    const user = await account();
    const { ficha: id } = await scalar('select public.crear_ficha_basica($1, $2, $3, $4) as value', [user, 'Taller de prueba', 'posadas', 'industrial']);
    return { user, id };
  };
  const due = (id) => query("update midi_privado.plazos_fichas_basicas set vence = now() - interval '1 second' where ficha = $1", [id]);
  const exists = (id) => scalar('select exists (select 1 from public.fichas where id = $1) as value', [id]);
  const expire = () => scalar('select public.vencer_fichas_basicas() as value');
  const deadline = (id) => scalar('select vence::text as value from midi_privado.plazos_fichas_basicas where ficha = $1', [id]);
  const send = async ({ user }) => {
    await identity(user);
    const model = { nombre: 'Taller de prueba', localidad: 'posadas', categoria: 'industrial', tipo_perfil: 'profesional', servicios: 'Diseño de productos', descripcion: 'Diseño y producción de objetos a medida para empresas.', correo_publico: 'contacto@example.test', acepta_publicar: true };
    const version = await scalar('select version as value from public.fichas where titular = $1', [user]);
    const saved = await scalar('select to_jsonb(public.guardar_ficha($1, $2)) as value', [version, model]);
    return scalar('select to_jsonb(public.enviar_a_revision($1)) as value', [saved.version]);
  };
  try {
    // Contratos externos mínimos de Supabase. El SQL del proyecto se aplica sin cambiarlo.
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create schema auth; create schema storage;
      create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      grant usage on schema auth to anon, authenticated, service_role;
      grant execute on function auth.jwt(), auth.uid() to anon, authenticated, service_role;
      create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text);
      alter table storage.objects enable row level security;
    `);
    const files = (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort();
    for (const file of files.filter((name) => name < migration)) await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    const existing = await basic();
    await query("update public.fichas_publicadas set publicada = now() - interval '30 days' where id = $1", [existing.id]);
    await db.exec(await readFile(new URL(migration, migrations), 'utf8'));

    await t.test('la ficha básica existente recibe siete días completos; la nueva también', async () => {
      const created = await basic();
      for (const id of [existing.id, created.id]) {
        assert.equal(await scalar("select vence > now() + interval '6 days 23 hours' and vence <= now() + interval '7 days' as value from midi_privado.plazos_fichas_basicas where ficha = $1", [id]), true);
      }
    });

    await t.test('guardar o repetir el registro no renueva el plazo y no se elimina antes', async () => {
      const row = await basic(), initial = await deadline(row.id);
      await identity(row.user);
      await query("update public.fichas set estado = 'borrador', nombre = 'Otro nombre' where id = $1", [row.id]);
      await scalar('select public.crear_ficha_basica($1, $2, $3, $4) as value', [row.user, 'Reintento', 'posadas', 'industrial']);
      assert.equal(await deadline(row.id), initial);
      await expire(); assert.equal(await exists(row.id), true);
    });

    await t.test('la ficha enviada a revisión se protege y al pedir correcciones recibe 7 días', async () => {
      const row = await basic(), sent = await send(row);
      await due(row.id); await expire(); assert.equal(await exists(row.id), true);
      await identity(row.user);
      assert.equal((await scalar('select public.plazo_ficha_basica() as value')).en_revision, true);
      const admin = await account(); await query('insert into midi_privado.administradores values ($1)', [admin]); await identity(admin, 'aal2');
      await scalar('select public.resolver_revision($1, $2, false, $3) as value', [row.id, sent.version, 'Completá la descripción de tus servicios.']);
      assert.equal(await scalar("select vence > now() + interval '6 days 23 hours' as value from midi_privado.plazos_fichas_basicas where ficha = $1", [row.id]), true);
    });

    await t.test('retirar el envío renueva el plazo; una aprobación completa lo elimina definitivamente', async () => {
      const row = await basic(); let sent = await send(row);
      await due(row.id); await identity(row.user);
      await scalar('select public.retirar_de_revision($1) as value', [sent.version]);
      assert.equal(await scalar("select vence > now() + interval '6 days 23 hours' as value from midi_privado.plazos_fichas_basicas where ficha = $1", [row.id]), true);
      sent = await send(row);
      const admin = await account(); await query('insert into midi_privado.administradores values ($1)', [admin]); await identity(admin, 'aal2');
      await scalar('select public.resolver_revision($1, $2, true) as value', [row.id, sent.version]);
      assert.equal(await deadline(row.id), undefined);
      await expire(); assert.equal(await exists(row.id), true);
    });

    await t.test('al vencer se retiran mapa, Feed y matching, conservando la cuenta y la cola de archivos', async () => {
      const row = await basic(); await identity(row.user);
      await query('insert into midi_privado.publicaciones (ficha, autor, texto) values ($1, $2, $3)', [row.id, row.user, 'Proyecto en curso']);
      await query('insert into public.matching_preferencias (ficha, activa) values ($1, true)', [row.id]);
      await due(row.id); await identity(null); assert.equal(await expire(), 1);
      assert.equal(await exists(row.id), false);
      assert.equal(await scalar('select exists (select 1 from public.fichas_publicadas where id = $1) as value', [row.id]), false);
      assert.equal(await scalar('select exists (select 1 from midi_privado.publicaciones where ficha = $1) as value', [row.id]), false);
      assert.equal(await scalar('select exists (select 1 from public.matching_preferencias where ficha = $1) as value', [row.id]), false);
      assert.equal(await scalar('select exists (select 1 from auth.users where id = $1) as value', [row.user]), true);
      await identity(row.user);
      assert.equal((await scalar('select public.plazo_ficha_basica() as value')).eliminada, true);
      assert.equal(await expire(), 0);
    });

    await t.test('no se puede enviar una ficha ya vencida antes de que corra el Cron', async () => {
      const row = await basic(); await due(row.id);
      await assert.rejects(send(row), /Venció el plazo/);
      await expire(); assert.equal(await exists(row.id), false);
    });

    await t.test('pausar una ficha básica no deja un perfil incompleto sin vencimiento', async () => {
      const row = await basic(); await identity(row.user);
      await scalar('select public.pausar_ficha($1, 1) as value', [row.id]);
      assert.ok(await deadline(row.id));
      await due(row.id); await expire(); assert.equal(await exists(row.id), false);
    });

    await t.test('la cola tiene margen, reclamos exclusivos, reintentos y protección contra confirmaciones viejas', async () => {
      assert.equal((await query('select * from public.reclamar_archivos_basicas_vencidas()')).rows.length, 0);
      await query("update midi_privado.archivos_basicas_vencidas set disponible = now() - interval '1 second'");
      const claimed = (await query('select * from public.reclamar_archivos_basicas_vencidas()')).rows;
      assert.ok(claimed.length > 0);
      assert.equal((await query('select * from public.reclamar_archivos_basicas_vencidas()')).rows.length, 0);
      const row = claimed[0];
      assert.equal(await scalar('select public.finalizar_archivos_basica_vencida($1, $2) as value', [row.ficha, randomUUID()]), false);
      assert.equal(await scalar('select public.finalizar_archivos_basica_vencida($1, $2, $3) as value', [row.ficha, row.reclamo, 'Storage no disponible']), true);
      assert.equal((await query('select * from public.reclamar_archivos_basicas_vencidas()')).rows.length, 0);
      await query("update midi_privado.archivos_basicas_vencidas set disponible = now() - interval '1 second' where ficha = $1", [row.ficha]);
      const second = (await query('select * from public.reclamar_archivos_basicas_vencidas()')).rows[0];
      assert.notEqual(second.reclamo, row.reclamo);
      assert.equal(await scalar('select public.finalizar_archivos_basica_vencida($1, $2) as value', [second.ficha, second.reclamo]), true);
    });

    await t.test('los clientes no pueden borrar fichas ni reclamar archivos usando los RPC del Cron', async () => {
      for (const role of ['anon', 'authenticated']) {
        assert.equal(await scalar('select has_function_privilege($1, $2, $3) as value', [role, 'public.vencer_fichas_basicas()', 'execute']), false);
        assert.equal(await scalar('select has_function_privilege($1, $2, $3) as value', [role, 'public.reclamar_archivos_basicas_vencidas()', 'execute']), false);
        assert.equal(await scalar('select has_table_privilege($1, $2, $3) as value', [role, 'midi_privado.plazos_fichas_basicas', 'update']), false);
      }
      assert.equal(await scalar("select has_function_privilege('service_role', 'public.vencer_fichas_basicas()', 'execute') as value"), true);
    });

    await t.test('el Cron conserva el vencimiento aunque Vault no esté configurado o falle el envío HTTP', async () => {
      // Se comprueba el cuerpo real del planificador. Cron, Vault y pg_net son
      // servicios de Supabase, representados acá por sus contratos de SQL.
      const source = await readFile(new URL('../supabase/schedules/vencimiento_fichas_basicas.sql', import.meta.url), 'utf8');
      const start = source.indexOf('create or replace function midi_privado.mantener_fichas_basicas()');
      const end = source.indexOf('revoke all on function midi_privado.mantener_fichas_basicas()');
      await db.exec(source.slice(start, end));
      await db.exec('create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text); create schema net;');
      await query("update midi_privado.archivos_basicas_vencidas set disponible = now(), tomada_hasta = null");
      const first = await basic(); await due(first.id);
      await query('select midi_privado.mantener_fichas_basicas()'); assert.equal(await exists(first.id), false);
      await query("insert into vault.decrypted_secrets values ('midi_supabase_url', 'https://example.supabase.co'), ('midi_cron_secret', 'sb_secret_solo_para_prueba')");
      await db.exec(`create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer) returns bigint language plpgsql as $$ begin raise exception 'Simulación de caída de pg_net'; end; $$;`);
      const second = await basic(); await due(second.id);
      await query('select midi_privado.mantener_fichas_basicas()'); assert.equal(await exists(second.id), false);
    });
  } finally { await db.close(); }
});
