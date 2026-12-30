import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { normalizeVideo } from '../docs/conecta/video.mjs';

test('los enlaces de video se normalizan y rechazan protocolos y sitios ajenos', () => {
  assert.equal(normalizeVideo('https://youtu.be/abcdefghijk'), 'https://www.youtube.com/watch?v=abcdefghijk');
  for (const value of ['javascript:alert(1)', 'https://youtube.com.ejemplo.test/watch?v=abcdefghijk', 'https://user:pass@youtube.com/watch?v=abcdefghijk', 'https://example.test/video.mp4']) assert.equal(normalizeVideo(value), null);
});

test('Red Conecta sobre todas las migraciones: permisos, seguimiento, paginación y moderación', async t => {
  const db = new PGlite();
  const query = (sql, args = []) => db.query(sql, args);
  const scalar = async (sql, args = []) => (await query(sql, args)).rows[0]?.value;
  const identity = (id, aal = 'aal1') => query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: id, aal })]);
  const as = async (role, sql, args = []) => { await db.exec(`set role ${role}`); try { return await scalar(sql, args); } finally { await db.exec('reset role'); } };
  const account = async () => { const user = randomUUID(); await query('insert into auth.users values ($1,$2,now())', [user, `${user}@example.test`]); return user; };
  const basic = async name => { const user = await account(); const { ficha: id } = await scalar('select public.crear_ficha_basica($1,$2,$3,$4) as value', [user, name, 'posadas', 'industrial']); return { user, id }; };
  const publish = (row, text, image = null) => scalar('select public.crear_publicacion($1,$2,$3,null) as value', [row.user, text, image]);
  const follow = (id, next = true) => as('authenticated', 'select public.seguir_ficha($1,$2) as value', [id, next]);
  const wall = (args = [null, null, null, false, 20]) => as('authenticated', 'select public.muro_red($1,$2,$3,$4,$5) as value', args);
  try {
    await db.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
      create schema auth; create schema storage;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb) $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      grant usage on schema auth to anon,authenticated,service_role;
      grant execute on function auth.jwt(),auth.uid() to anon,authenticated,service_role;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),name text);
      alter table storage.objects enable row level security;
    `);
    const migrations = new URL('../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(migrations)).filter(f => f.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    const a = await basic('Persona A'), b = await basic('Taller B'), c = await basic('Estudio C');
    const postA = await publish(a, 'Proyecto de prueba A');
    const postB = await publish(b, 'Proyecto de prueba B');
    const postC = await publish(c, 'Proyecto de prueba C');
    await identity(a.user);

    await t.test('el registro básico ya crea el perfil social sin activación adicional', async () => {
      const profile = await as('anon', 'select public.perfil_social($1) as value', [a.id]);
      assert.equal(profile.id, a.id); assert.equal(profile.basica, true); assert.equal(profile.publicaciones, 1);
      assert.equal(await scalar('select count(*)::int as value from public.matching_preferencias'), 0);
    });

    await t.test('seguir es idempotente; no se permite a anónimos, a sí mismo ni escribir la tabla privada', async () => {
      assert.equal((await follow(b.id)).siguiendo, true);
      assert.equal((await follow(b.id)).seguidores, 1);
      assert.equal(await scalar('select count(*)::int as value from midi_privado.seguimientos'), 1);
      await assert.rejects(follow(a.id), /ficha publicada/);
      await assert.rejects(as('anon', 'select public.seguir_ficha($1,true) as value', [b.id]), /permission denied/);
      await assert.rejects(as('authenticated', 'select count(*) as value from midi_privado.seguimientos'), /permission denied/);
      const p = await as('authenticated', 'select public.perfil_social($1) as value', [b.id]);
      assert.equal(p.seguidores, 1); assert.equal(p.lo_sigo, true); assert.equal(p.correo_publico, null);
      assert.ok(!JSON.stringify(p).includes(b.user)); assert.ok(!JSON.stringify(p).includes('@example.test'));
    });
    await t.test('el nuevo seguidor genera un aviso privado, con lectura limitada a su destinatario', async () => {
      const source = await as('authenticated', 'select public.notificaciones_red() as value');
      assert.equal(source.pendientes, 0);
      await identity(b.user);
      const inbox = await as('authenticated', 'select public.notificaciones_red() as value');
      assert.equal(inbox.pendientes, 1); assert.equal(inbox.items.length, 1); assert.equal(inbox.items[0].actor, a.id);
      const notice = inbox.items[0].id;
      await identity(a.user);
      assert.equal(await as('authenticated', 'select public.marcar_notificaciones_red($1) as value', [[notice]]), 0);
      await assert.rejects(as('authenticated', 'select count(*) as value from midi_privado.notificaciones_red'), /permission denied/);
      await assert.rejects(as('anon', 'select public.notificaciones_red() as value'), /permission denied/);
      await identity(b.user);
      assert.equal(await as('authenticated', 'select public.marcar_notificaciones_red($1) as value', [[notice]]), 1);
      assert.equal((await as('authenticated', 'select public.notificaciones_red() as value')).pendientes, 0);
      await identity(a.user); await follow(b.id, false); await follow(b.id);
      await identity(b.user); assert.equal((await as('authenticated', 'select public.notificaciones_red() as value')).pendientes, 0);
      await identity(a.user);
    });

    await t.test('Siguiendo filtra antes del límite y el cursor compuesto no pierde fechas empatadas', async () => {
      await query("update midi_privado.publicaciones set creada = '2026-12-30T12:00:00Z'");
      const followed = await wall([null, null, null, true, 1]);
      assert.equal(followed.length, 1); assert.equal(followed[0].id, postB.id);
      const first = await wall([null, null, null, false, 2]);
      const next = await wall([first.at(-1).creada, first.at(-1).id, null, false, 2]);
      assert.equal(new Set([...first, ...next].map(p => p.id)).size, 3);
    });
    await t.test('la imagen pendiente solo se ve para su titular o Gestión con MFA', async () => {
      const path = `${b.id}/${randomUUID()}.jpg`;
      await query("insert into midi_privado.imagenes_moderadas(titular,ficha,bucket,ruta,consentimiento,estado) values ($1,$2,'fotos-fichas',$3,'imagenes-2026-12-01','pendiente_analisis')", [b.user, b.id, path]);
      const pending = await publish(b, 'Foto pendiente', path);
      assert.ok(!(await wall()).some(p => p.id === pending.id));
      await identity(b.user); assert.ok((await wall()).find(p => p.id === pending.id)?.pendiente);
      const admin = await account(); await query('insert into midi_privado.administradores values ($1)', [admin]);
      await identity(admin); assert.ok(!(await wall()).some(p => p.id === pending.id));
      await identity(admin, 'aal2'); assert.ok((await wall()).some(p => p.id === pending.id));
      const stats = await as('authenticated', 'select public.metricas_comunidad(30) as value'); assert.equal(stats.red.seguimientos, 1); assert.ok(!stats.conecta);
      await identity(a.user); await assert.rejects(as('authenticated', 'select public.metricas_comunidad(30) as value'), /segundo factor/);
    });
    await t.test('bloquear retira seguimientos en ambas direcciones e impide ver o dar me gusta', async () => {
      await identity(b.user); await follow(a.id);
      await identity(a.user); await as('authenticated', 'select public.bloquear_ficha($1) as value', [b.id]);
      assert.equal(await scalar('select count(*)::int as value from midi_privado.seguimientos'), 0);
      assert.ok(!(await wall()).some(p => p.ficha === b.id));
      assert.equal(await as('authenticated', 'select public.perfil_social($1) as value', [b.id]), null);
      assert.equal((await as('authenticated', 'select public.notificaciones_red() as value')).pendientes, 0);
      await assert.rejects(follow(b.id), /no está disponible/);
      await assert.rejects(as('authenticated', 'select public.alternar_megusta($1) as value', [postB.id]), /no está disponible/);
      await identity(b.user); assert.ok(!(await wall()).some(p => p.ficha === a.id));
    });
    await t.test('suspensión impide seguir y las fichas vencidas borran los seguimientos por cascada', async () => {
      await identity(a.user); await follow(c.id);
      await query('insert into midi_privado.restricciones_publicacion(usuario,activa,motivo,actor) values ($1,true,$2,$1)', [a.user, 'Prueba de suspensión']);
      await assert.rejects(follow(c.id), /ficha publicada/);
      await query('delete from midi_privado.restricciones_publicacion where usuario = $1', [a.user]);
      await identity(c.user);
      await as('authenticated', 'select public.alternar_megusta($1) as value', [postA.id]);
      await query("update midi_privado.plazos_fichas_basicas set vence = now() - interval '1 second' where ficha = $1", [c.id]);
      await scalar('select public.vencer_fichas_basicas() as value');
      assert.equal(await scalar('select count(*)::int as value from midi_privado.seguimientos'), 0);
      assert.equal(await scalar('select exists(select 1 from auth.users where id=$1) as value', [c.user]), true);
      assert.equal(await as('anon', 'select public.perfil_social($1) as value', [c.id]), null);
      assert.ok(!(await wall()).some(p => p.ficha === c.id));
      assert.equal(await scalar('select count(*)::int as value from midi_privado.publicacion_megusta where usuario=$1', [c.user]), 0);
      assert.equal(await scalar('select count(*)::int as value from midi_privado.notificaciones_red where actor=$1 or destinataria=$1', [c.id]), 0);
      await assert.rejects(as('authenticated', 'select public.alternar_megusta($1) as value', [postA.id]), /cuenta de la comunidad/);
    });
    await t.test('los clientes no pueden reactivar el slider ni editar o leer el manifiesto', async () => {
      await identity(a.user);
      await assert.rejects(as('authenticated', 'select public.configurar_matching(true) as value'), /permission denied/);
      await assert.rejects(as('authenticated', 'select public.deslizar_ficha($1,true) as value', [b.id]), /permission denied/);
      await assert.rejects(as('anon', 'select count(*) as value from public.manifiesto'), /permission denied/);
      await assert.rejects(as('authenticated', 'select public.guardar_manifiesto(1,$1) as value', [{}]), /permission denied/);
    });
  } finally { await db.close(); }
});
