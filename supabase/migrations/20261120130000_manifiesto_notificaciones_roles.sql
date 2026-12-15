begin;

create table public.manifiesto (
  id boolean primary key default true check (id),
  version integer not null default 1 check (version > 0),
  titulo text not null check (char_length(btrim(titulo)) between 2 and 120),
  bajada text not null default '' check (char_length(bajada) <= 250),
  contenido text not null check (char_length(btrim(contenido)) between 20 and 20000),
  cierre text not null default '' check (char_length(cierre) <= 500),
  actualizado timestamptz not null default now()
);
alter table public.manifiesto enable row level security;
revoke all on public.manifiesto from public, anon, authenticated;
grant select on public.manifiesto to anon, authenticated;
create policy manifiesto_lectura_publica on public.manifiesto
for select to anon, authenticated using (true);

insert into public.manifiesto (id, titulo, bajada, contenido, cierre) values
(true, $midi$Mapa Creativo de Misiones$midi$, $midi$Una red para conectar el talento, el conocimiento y la producción.$midi$, $midi$El Mapa Creativo de Misiones es una iniciativa impulsada por MiDi para visibilizar, conectar y fortalecer a los profesionales, estudios, talleres, empresas y espacios vinculados al diseño y las industrias creativas de la provincia.

Creemos que el desarrollo del sector depende de la capacidad de encontrarnos, reconocer nuestras capacidades y generar nuevas oportunidades de colaboración.

Esta plataforma busca facilitar el encuentro entre quienes ofrecen servicios, conocimientos y capacidades productivas, y quienes necesitan desarrollarlos.

Un espacio abierto para descubrir talentos, encontrar proveedores, establecer vínculos profesionales y potenciar el trabajo colaborativo.$midi$, $midi$Nuestro objetivo es simple: conectar necesidades con capacidades y transformar esas conexiones en oportunidades.$midi$);

create function public.guardar_manifiesto(p_version integer, p_datos jsonb)
returns public.manifiesto language plpgsql security definer set search_path = ''
as $fn$
declare
  resultado public.manifiesto;
begin
  if not midi_privado.puede_moderar() then
    raise exception using errcode = '42501', message = 'El manifiesto requiere un administrador con segundo factor.';
  end if;
  if p_datos is null or jsonb_typeof(p_datos) <> 'object' then
    raise exception 'Revisá los campos del manifiesto.';
  end if;
  update public.manifiesto set
    titulo = btrim(p_datos ->> 'titulo'), bajada = coalesce(btrim(p_datos ->> 'bajada'), ''),
    contenido = btrim(p_datos ->> 'contenido'), cierre = coalesce(btrim(p_datos ->> 'cierre'), ''),
    version = version + 1, actualizado = now()
  where id = true and version = p_version returning * into resultado;
  if not found then
    raise exception 'El manifiesto cambió. Recargalo antes de volver a guardar.';
  end if;
  return resultado;
end;
$fn$;
revoke all on function public.guardar_manifiesto(integer, jsonb) from public, anon, authenticated;
grant execute on function public.guardar_manifiesto(integer, jsonb) to authenticated;

create table midi_privado.solicitudes_leidas (
  administrador uuid not null references midi_privado.administradores(usuario) on delete cascade,
  ficha uuid not null references public.fichas(id) on delete cascade,
  version integer not null check (version > 0),
  leida_en timestamptz not null default now(),
  primary key (administrador, ficha)
);
alter table midi_privado.solicitudes_leidas enable row level security;
revoke all on midi_privado.solicitudes_leidas from public, anon, authenticated;

create function public.notificaciones_de_gestion()
returns table (ficha uuid, version integer, nombre text, actualizada timestamptz, tipo text, leida boolean)
language plpgsql security definer set search_path = ''
as $fn$
begin
  if not midi_privado.puede_moderar() then
    raise exception using errcode = '42501', message = 'Las notificaciones requieren un administrador con segundo factor.';
  end if;
  return query select f.id, f.version, f.nombre, f.actualizada,
    case when exists(select 1 from public.fichas_publicadas p where p.id = f.id)
      then 'modificacion'::text else 'alta'::text end,
    coalesce(l.version >= f.version, false)
  from public.fichas f
  left join midi_privado.solicitudes_leidas l on l.ficha = f.id and l.administrador = auth.uid()
  where f.estado = 'en_revision'
  order by f.actualizada desc, f.id;
end;
$fn$;

create function public.marcar_solicitud_leida(p_ficha uuid, p_version integer)
returns boolean language plpgsql security definer set search_path = ''
as $fn$
begin
  if not midi_privado.puede_moderar() then
    raise exception using errcode = '42501', message = 'Las notificaciones requieren un administrador con segundo factor.';
  end if;
  perform 1 from public.fichas where id = p_ficha and version = p_version and estado = 'en_revision' for share;
  if not found then return false; end if;
  insert into midi_privado.solicitudes_leidas(administrador, ficha, version)
  values (auth.uid(), p_ficha, p_version)
  on conflict (administrador, ficha) do update
  set version = greatest(solicitudes_leidas.version, excluded.version), leida_en = now();
  return true;
end;
$fn$;
revoke all on function public.notificaciones_de_gestion(), public.marcar_solicitud_leida(uuid, integer)
from public, anon, authenticated;
grant execute on function public.notificaciones_de_gestion(), public.marcar_solicitud_leida(uuid, integer) to authenticated;

create or replace function public.guardar_ficha(p_version integer, p_datos jsonb)
returns public.fichas language plpgsql security definer set search_path = ''
as $fn$
declare
  usuario uuid := auth.uid();
  ficha public.fichas;
  rubro text := nullif(btrim(p_datos ->> 'categoria'), '');
  es_produccion boolean;
  ruta text := nullif(btrim(p_datos ->> 'foto_ruta'), '');
begin
  if midi_privado.es_administrador() then
    raise exception using errcode = '42501', message = 'La cuenta administradora se usa para Gestión. Usá una cuenta titular para publicar una ficha.';
  end if;
  if usuario is null then
    raise exception using errcode = '42501', message = 'Ingresá para guardar tu ficha.';
  end if;
  if p_datos is null or jsonb_typeof(p_datos) <> 'object' then
    raise exception 'Los campos de la ficha son inválidos.';
  end if;

  if p_version = 0 then
    insert into public.fichas (titular) values (usuario)
    on conflict (titular) do nothing;
  end if;
  select * into ficha from public.fichas where titular = usuario for update;
  if not found or ficha.version is distinct from p_version then
    raise exception 'La ficha cambió. Volvé a abrirla antes de guardar.';
  end if;
  if ficha.estado = 'en_revision' then
    raise exception 'Retirá la ficha de revisión para editarla.';
  end if;
  if ruta is not null and not exists (
    select 1 from storage.objects
    where bucket_id = 'fotos-fichas' and name = ruta
      and ruta ~ ('^' || ficha.id::text || '/[a-f0-9-]{36}\.jpg$')
  ) then
    raise exception 'Subí una foto desde tu ficha.';
  end if;

  es_produccion := exists (
    select 1 from midi_privado.rubros where id = rubro and familia = 'produccion'
  );

  update public.fichas set
    nombre = coalesce(btrim(p_datos ->> 'nombre'), ''),
    categoria = rubro,
    localidad = nullif(btrim(p_datos ->> 'localidad'), ''),
    servicios = coalesce(btrim(p_datos ->> 'servicios'), ''),
    descripcion = coalesce(btrim(p_datos ->> 'descripcion'), ''),
    web = nullif(btrim(p_datos ->> 'web'), ''),
    correo_publico = nullif(btrim(p_datos ->> 'correo_publico'), ''),
    whatsapp = nullif(btrim(p_datos ->> 'whatsapp'), ''),
    telefono = nullif(btrim(p_datos ->> 'telefono'), ''),
    red_social = nullif(btrim(p_datos ->> 'red_social'), ''),
    procesos = case when es_produccion then nullif(btrim(p_datos ->> 'procesos'), '') end,
    materiales = case when es_produccion then nullif(btrim(p_datos ->> 'materiales'), '') end,
    escala_produccion = case when es_produccion then nullif(btrim(p_datos ->> 'escala_produccion'), '') end,
    direccion = nullif(btrim(p_datos ->> 'direccion'), ''),
    latitud = nullif(p_datos ->> 'latitud', '')::double precision,
    longitud = nullif(p_datos ->> 'longitud', '')::double precision,
    foto_ruta = ruta,
    acepta_publicar = (p_datos -> 'acepta_publicar') is not distinct from 'true'::jsonb,
    estado = case when ficha.estado = 'correcciones' then 'correcciones' else 'borrador' end,
    version = ficha.version + 1,
    actualizada = now()
  where id = ficha.id returning * into ficha;
  return ficha;
end;
$fn$;

create or replace function public.enviar_a_revision(p_version integer)
returns public.fichas language plpgsql security definer set search_path = ''
as $fn$
declare
  ficha public.fichas;
begin
  if midi_privado.es_administrador() then
    raise exception using errcode = '42501', message = 'La cuenta administradora se usa para Gestión. Usá una cuenta titular para publicar una ficha.';
  end if;
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Ingresá para enviar a revisión.';
  end if;
  select * into ficha from public.fichas where titular = auth.uid() for update;
  if not found or ficha.version is distinct from p_version
    or ficha.estado not in ('borrador', 'correcciones', 'pausada') then
    raise exception 'Volvé a abrir el borrador para enviarlo a revisión.';
  end if;
  perform midi_privado.validar_alta(ficha);
  update public.fichas set estado = 'en_revision', nota_revision = null,
    version = ficha.version + 1, actualizada = now()
  where id = ficha.id returning * into ficha;
  insert into midi_privado.actividad (ficha, actor, evento)
    values (ficha.id, auth.uid(), 'enviada');
  return ficha;
end;
$fn$;

create or replace function public.reservar_foto()
returns text language plpgsql security definer set search_path = ''
as $fn$
declare
  usuario uuid := auth.uid();
  ficha_id uuid;
  ventana_actual timestamptz := date_trunc('hour', now());
begin
  if midi_privado.es_administrador() then
    raise exception using errcode = '42501', message = 'La cuenta administradora se usa para Gestión. Usá una cuenta titular para publicar una ficha.';
  end if;
  if usuario is null then
    raise exception using errcode = '42501', message = 'Ingresá para subir una foto.';
  end if;
  select id into ficha_id from public.fichas
    where titular = usuario and estado <> 'en_revision';
  if not found then
    raise exception 'Guardá un borrador editable antes de subir una foto.';
  end if;
  insert into midi_privado.cuotas_de_fotos (titular, ventana, cantidad)
    values (usuario, ventana_actual, 1)
  on conflict (titular) do update set
    cantidad = case when cuotas_de_fotos.ventana = ventana_actual
      then cuotas_de_fotos.cantidad + 1 else 1 end,
    ventana = ventana_actual
  where cuotas_de_fotos.ventana <> ventana_actual or cuotas_de_fotos.cantidad < 12;
  if not found then
    raise exception 'Alcanzaste el límite de fotos por hora. Probá más tarde.';
  end if;
  return ficha_id::text || '/' || gen_random_uuid()::text || '.jpg';
end;
$fn$;

commit;
