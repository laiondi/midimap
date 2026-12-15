begin;
-- Retira únicamente el dato CUIT, incluidas sus copias ya publicadas.
-- Conserva las fichas, versiones, estados, medios, herramientas y solicitudes.
-- Las migraciones anteriores se conservan sin modificaciones.
create or replace function midi_privado.publicar_tipo_perfil() returns trigger
language plpgsql security definer set search_path='' as $fn$
begin
  select tipo_perfil, case when tipo_perfil='profesional' then cv_ruta end, galeria_rutas, herramientas
    into new.tipo_perfil,new.cv_ruta,new.galeria_rutas,new.herramientas from public.fichas where id=new.id;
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
  equipos text[];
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

  if p_datos ? 'herramientas' then
    if jsonb_typeof(p_datos->'herramientas')<>'array' or jsonb_array_length(p_datos->'herramientas')>20 then
      raise exception 'Podés agregar hasta 20 herramientas o máquinas.';end if;
    if exists(select 1 from jsonb_array_elements(p_datos->'herramientas') t where jsonb_typeof(t)<>'string') then
      raise exception 'Los nombres de las herramientas son inválidos.';end if;
    select coalesce(array_agg(regexp_replace(btrim(value),'\s+',' ','g')),'{}'::text[]) into equipos from jsonb_array_elements_text(p_datos->'herramientas');
    if not midi_privado.herramientas_validas(equipos) then raise exception 'Revisá las herramientas: hasta 20, sin repetir, con nombres de 2 a 80 caracteres.';end if;
  else equipos:=ficha.herramientas;end if;

  es_produccion := exists (
    select 1 from midi_privado.rubros where id = rubro and familia = 'produccion'
  );

  update public.fichas set
    tipo_perfil = tipo,
    herramientas = equipos,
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

alter table public.fichas drop column cuit, drop column publicar_cuit;
alter table public.fichas_publicadas drop column cuit;
drop function midi_privado.cuit_valido(text);

notify pgrst, 'reload schema';
commit;
