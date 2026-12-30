import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('publicidad directa autorizada, con usuarios todavía sujetos al análisis', async t => {
  const db = new PGlite();
  const query = (sql, args = []) => db.query(sql, args);
  const scalar = async (sql, args = []) => (await query(sql, args)).rows[0]?.value;
  const identity = (id, aal = 'aal1') => query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub:id, aal })]);
  const as = async (role, sql, args = []) => { await db.exec(`set role ${role}`); try { return await scalar(sql,args); } finally { await db.exec('reset role'); } };
  const account = async () => { const id = randomUUID(); await query('insert into auth.users values ($1,$2,now())',[id,`${id}@example.test`]); return id; };
  const reserve = (target, consent = '') => as('authenticated','select public.reservar_imagen_moderada($1,$2,$3) as value',[target,target==='patrocinio'?'image/png':'image/jpeg',consent]);
  const complete = row => as('authenticated','select public.registrar_publicidad_verificada($1,$2,$3) as value',[row.id,row.version,'a'.repeat(64)]);
  const object = row => query('insert into storage.objects(bucket_id,name) values ($1,$2)',[row.bucket,row.ruta]);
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
    const migrations = new URL('../supabase/migrations/',import.meta.url);
    for(const file of (await readdir(migrations)).filter(f=>f.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(file,migrations),'utf8'));
    const admin = await account(), user = await account();
    await query('insert into midi_privado.administradores values ($1)',[admin]);
    const basic = await scalar('select public.crear_ficha_basica($1,$2,$3,$4) as value',[user,'Perfil de prueba','posadas','industrial']);
    let ad, photo;
    await t.test('el anuncio se reserva sin consentimiento de IA solo con Gestión y AAL2',async()=>{
      await identity(user);
      await assert.rejects(reserve('patrocinio'),/segundo factor/);
      await identity(admin);
      await assert.rejects(reserve('patrocinio'),/segundo factor/);
      await identity(admin,'aal2'); ad = await reserve('patrocinio');
      assert.equal(ad.bucket,'fotos-patrocinios');
      assert.equal(await scalar('select consentimiento as value from midi_privado.imagenes_moderadas where id=$1',[ad.id]),'gestion-directa-2026-12-30');
      await assert.rejects(complete(ad),/archivo privado/);
      await object(ad); const done = await complete(ad);
      assert.equal(done.estado,'aprobada');
      assert.equal(await scalar('select modelo as value from midi_privado.imagenes_moderadas where id=$1',[ad.id]),null);
      assert.equal(await scalar("select count(*)::int as value from midi_privado.actividad_imagenes where imagen=$1 and actor=$2 and evento='publicidad_gestion_directa'",[ad.id,admin]),1);
      await assert.rejects(complete(ad),/imagen cambió/);
    });
    await t.test('la foto de un usuario requiere consentimiento y permanece en estado no publicable',async()=>{
      await identity(user);
      await assert.rejects(reserve('ficha'),/Aceptá el análisis/);
      photo = await reserve('ficha','imagenes-2026-12-01'); await object(photo);
      assert.equal(photo.bucket,'fotos-fichas');
      assert.ok(photo.ruta.startsWith(basic.ficha+'/'));
      await assert.rejects(complete(photo),/segundo factor/);
      await scalar('select public.registrar_analisis_imagen($1,$2,$3,$4,null,$5,$6) as value',[photo.id,photo.version,'pendiente_analisis','b'.repeat(64),['clave_analisis_invalida'],{}]);
      await identity(admin,'aal2');
      await assert.rejects(complete(photo),/solo admite imágenes de publicidad/);
      await assert.rejects(as('authenticated','select public.resolver_imagen_moderada($1,$2,$3,$4) as value',[photo.id,photo.version+1,'aprobar','Prueba de autorización']),/no se puede aprobar/);
      assert.equal(await scalar("select midi_privado.publicacion_visible($1,$2) as value",[basic.ficha,photo.ruta]),false);
    });
    await t.test('el anuncio aprobado se puede activar sin una revisión adicional',async()=>{
      await identity(admin,'aal2');
      const row = await as('authenticated','select to_jsonb(public.guardar_patrocinio($1,0,$2)) as value',[randomUUID(),{titulo:'Patrocinador de prueba',texto:'',enlace:'',orden:1,activo:true,imagen_ruta:ad.ruta}]);
      assert.equal(row.activo,true);
      assert.equal(await as('anon','select midi_privado.puede_leer_patrocinio($1) as value',[ad.ruta]),true);
      await assert.rejects(as('anon','select public.registrar_publicidad_verificada($1,$2,$3) as value',[ad.id,ad.version,'c'.repeat(64)]),/permission denied/);
    });
    await t.test('las imágenes de publicidad anteriores con fallo se pueden recuperar sin aceptar IA',async()=>{
      await identity(admin,'aal2');
      const legacy = await reserve('patrocinio'); await object(legacy);
      await query("update midi_privado.imagenes_moderadas set estado='pendiente_analisis',consentimiento='imagenes-2026-12-01',motivos=array['analisis_no_disponible'] where id=$1",[legacy.id]);
      const prepared = await as('authenticated','select public.preparar_reanalisis_imagen($1,$2) as value',[legacy.id,legacy.version]);
      assert.equal((await complete(prepared)).estado,'aprobada');
    });
  } finally { await db.close(); }
});
