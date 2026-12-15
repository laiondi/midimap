begin;

-- Solo añade campos: conserva fichas, usuarios, contactos y solicitudes existentes.
alter table public.fichas add column cv_ruta text,
  add column galeria_rutas text[] not null default '{}',
  add constraint ficha_cv_tipo check (cv_ruta is null or (tipo_perfil='profesional' and char_length(cv_ruta)<=90)),
  add constraint ficha_galeria_limite check (cardinality(galeria_rutas)<=4 and array_position(galeria_rutas,null) is null);
alter table public.fichas_publicadas add column cv_ruta text,
  add column galeria_rutas text[] not null default '{}',
  add constraint publicada_cv_tipo check (cv_ruta is null or (tipo_perfil='profesional' and char_length(cv_ruta)<=90)),
  add constraint publicada_galeria_limite check (cardinality(galeria_rutas)<=4 and array_position(galeria_rutas,null) is null);
create index fichas_cv_publicado on public.fichas_publicadas(cv_ruta) where cv_ruta is not null;
create index fichas_galeria_publicada on public.fichas_publicadas using gin(galeria_rutas);

-- Se ejecuta al aprobar: los archivos del borrador no reemplazan la versión pública antes de la revisión.
create or replace function midi_privado.publicar_tipo_perfil() returns trigger
language plpgsql security definer set search_path='' as $fn$
begin
  select tipo_perfil, case when tipo_perfil='profesional' then cv_ruta end, galeria_rutas
    into new.tipo_perfil,new.cv_ruta,new.galeria_rutas from public.fichas where id=new.id;
  return new;
end; $fn$;

create or replace function public.guardar_ficha(p_version integer, p_datos jsonb)
returns public.fichas language plpgsql security definer set search_path = ''
as $fn$
declare
  usuario uuid := auth.uid();
  ficha public.fichas;
  rubro text := nullif(btrim(p_datos ->> 'categoria'), '');
  es_produccion boolean;
  ruta text := nullif(btrim(p_datos ->> 'foto_ruta'), '');
  curriculum text;
  galeria text[];
  tipo text;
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

  tipo := coalesce(nullif(btrim(p_datos ->> 'tipo_perfil'), ''), ficha.tipo_perfil, 'profesional');
  curriculum := case when p_datos ? 'cv_ruta' then nullif(btrim(p_datos ->> 'cv_ruta'), '') else ficha.cv_ruta end;
  if tipo <> 'profesional' then
    if nullif(btrim(p_datos ->> 'cv_ruta'), '') is not null then
      raise exception 'El CV está disponible solo para profesionales independientes.';
    end if;
    curriculum := null;
  end if;
  if curriculum is not null and not exists (
    select 1 from storage.objects where bucket_id='cv-fichas' and name=curriculum
      and curriculum ~ ('^' || ficha.id::text || '/[a-f0-9-]{36}\.pdf$')
  ) then raise exception 'Subí el CV desde tu ficha.'; end if;
  if p_datos ? 'galeria_rutas' then
    if jsonb_typeof(p_datos->'galeria_rutas') <> 'array' then
      raise exception 'Las imágenes de la galería son inválidas.';
    end if;
    if jsonb_array_length(p_datos->'galeria_rutas') > 4 then
      raise exception 'La galería admite hasta 4 imágenes.';
    end if;
    if exists(select 1 from jsonb_array_elements(p_datos->'galeria_rutas') e where jsonb_typeof(e)<>'string') then
      raise exception 'Las imágenes de la galería son inválidas.';
    end if;
    select coalesce(array_agg(value), '{}'::text[]) into galeria from jsonb_array_elements_text(p_datos->'galeria_rutas');
  else galeria := ficha.galeria_rutas; end if;
  if cardinality(galeria) <> (select count(distinct value) from unnest(galeria) value) then
    raise exception 'No repitas imágenes en la galería.';
  end if;
  if exists(select 1 from unnest(galeria) ruta_galeria where not exists(
    select 1 from storage.objects where bucket_id='fotos-fichas' and name=ruta_galeria
      and ruta_galeria ~ ('^' || ficha.id::text || '/[a-f0-9-]{36}\.jpg$')
  )) then raise exception 'Subí las imágenes desde tu ficha.'; end if;

  es_produccion := exists (
    select 1 from midi_privado.rubros where id = rubro and familia = 'produccion'
  );

  update public.fichas set
    tipo_perfil = tipo,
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
    cv_ruta = curriculum,
    galeria_rutas = galeria,
    acepta_publicar = (p_datos -> 'acepta_publicar') is not distinct from 'true'::jsonb,
    estado = case when ficha.estado = 'correcciones' then 'correcciones' else 'borrador' end,
    version = ficha.version + 1,
    actualizada = now()
  where id = ficha.id returning * into ficha;
  return ficha;
end;
$fn$;


create or replace function midi_privado.puede_leer_foto(ruta text) returns boolean
language sql stable security definer set search_path='' as $fn$
  select exists(select 1 from public.fichas_publicadas where foto_ruta=ruta or galeria_rutas @> array[ruta])
    or exists(select 1 from public.fichas where titular=auth.uid() and ruta like id::text || '/%')
    or midi_privado.puede_moderar();
$fn$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('cv-fichas','cv-fichas',false,5000000,array['application/pdf']);
create function midi_privado.puede_leer_cv(ruta text) returns boolean
language sql stable security definer set search_path='' as $fn$
  select exists(select 1 from public.fichas_publicadas where cv_ruta=ruta and tipo_perfil='profesional')
    or exists(select 1 from public.fichas where titular=auth.uid() and ruta like id::text || '/%')
    or midi_privado.puede_moderar();
$fn$;
revoke all on function midi_privado.puede_leer_cv(text) from public,anon,authenticated;
grant execute on function midi_privado.puede_leer_cv(text) to anon,authenticated;
create policy cv_fichas_lectura_autorizada on storage.objects for select to anon,authenticated
using(bucket_id='cv-fichas' and midi_privado.puede_leer_cv(name));

create table midi_privado.cuotas_de_cv(
  titular uuid primary key references auth.users(id) on delete cascade,
  ventana timestamptz not null,
  cantidad integer not null
);
alter table midi_privado.cuotas_de_cv enable row level security;
revoke all on midi_privado.cuotas_de_cv from public,anon,authenticated;
create function public.reservar_cv() returns text
language plpgsql security definer set search_path='' as $fn$
declare usuario uuid:=auth.uid(); ficha_id uuid; ventana_actual timestamptz:=date_trunc('hour',now());
begin
  if usuario is null or midi_privado.es_administrador() then
    raise exception using errcode='42501',message='Ingresá como titular para subir tu CV.';
  end if;
  select id into ficha_id from public.fichas where titular=usuario and tipo_perfil='profesional' and estado<>'en_revision';
  if not found then raise exception 'Guardá un borrador de profesional independiente antes de subir tu CV.';end if;
  insert into midi_privado.cuotas_de_cv(titular,ventana,cantidad) values(usuario,ventana_actual,1)
  on conflict(titular) do update set cantidad=case when cuotas_de_cv.ventana=ventana_actual then cuotas_de_cv.cantidad+1 else 1 end,
    ventana=ventana_actual where cuotas_de_cv.ventana<>ventana_actual or cuotas_de_cv.cantidad<6;
  if not found then raise exception 'Alcanzaste el límite de CV por hora. Probá más tarde.';end if;
  return ficha_id::text || '/' || gen_random_uuid()::text || '.pdf';
end; $fn$;
revoke all on function public.reservar_cv() from public,anon,authenticated;
grant execute on function public.reservar_cv() to authenticated;

commit;
