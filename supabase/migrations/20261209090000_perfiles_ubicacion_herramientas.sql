begin;
-- Ampliación sin borrar fichas, archivos ni solicitudes existentes.
create function midi_privado.cuit_valido(p_cuit text) returns boolean
language plpgsql immutable set search_path='' as $fn$
declare suma integer:=0; pesos integer[]:=array[5,4,3,2,7,6,5,4,3,2]; i integer;
begin
  if p_cuit is null then return true;end if;
  if p_cuit !~ '^[0-9]{11}$' or p_cuit ~ '^([0-9])\1{10}$' then return false;end if;
  for i in 1..10 loop suma:=suma+substring(p_cuit,i,1)::integer*pesos[i];end loop;
  return ((11-(suma%11))%11)=substring(p_cuit,11,1)::integer;
end;$fn$;
create function midi_privado.clave_herramienta(p_nombre text) returns text
language sql immutable set search_path='' as $fn$
  select regexp_replace(translate(lower(btrim(p_nombre)),'áéíóúüñ','aeiouun'),'[^a-z0-9]','','g');
$fn$;
create function midi_privado.herramientas_validas(p_lista text[]) returns boolean
language sql immutable set search_path='' as $fn$
  select p_lista is not null and cardinality(p_lista)<=20 and array_position(p_lista,null) is null
    and not exists(select 1 from unnest(p_lista) t where char_length(btrim(t)) not between 2 and 80
      or t ~ '[<>[:cntrl:]]' or midi_privado.clave_herramienta(t)='')
    and cardinality(p_lista)=(select count(distinct midi_privado.clave_herramienta(t)) from unnest(p_lista) t);
$fn$;
revoke all on function midi_privado.cuit_valido(text),midi_privado.clave_herramienta(text),midi_privado.herramientas_validas(text[]) from public,anon,authenticated;
alter table public.fichas add column cuit text,
  add column publicar_cuit boolean not null default false,
  add column herramientas text[] not null default '{}',
  add constraint ficha_cuit_valido check(midi_privado.cuit_valido(cuit)),
  add constraint ficha_herramientas_validas check(midi_privado.herramientas_validas(herramientas));
alter table public.fichas_publicadas add column cuit text,
  add column herramientas text[] not null default '{}',
  add constraint publicada_cuit_valido check(midi_privado.cuit_valido(cuit)),
  add constraint publicada_herramientas_validas check(midi_privado.herramientas_validas(herramientas));
create index fichas_herramientas_publicadas on public.fichas_publicadas using gin(herramientas);
create or replace function midi_privado.publicar_tipo_perfil() returns trigger
language plpgsql security definer set search_path='' as $fn$
begin
  select tipo_perfil, case when tipo_perfil='profesional' then cv_ruta end, galeria_rutas, herramientas, case when publicar_cuit then cuit end
    into new.tipo_perfil,new.cv_ruta,new.galeria_rutas,new.herramientas,new.cuit from public.fichas where id=new.id;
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
  fiscal text;
  mostrar_fiscal boolean;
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

  fiscal := case when p_datos ? 'cuit' then nullif(btrim(p_datos->>'cuit'),'') else ficha.cuit end;
  if fiscal is not null then
    if fiscal !~ '^[0-9 -]+$' then raise exception 'El CUIT admite solo números, espacios y guiones.';end if;
    fiscal:=regexp_replace(fiscal,'[ -]','','g');
    if not midi_privado.cuit_valido(fiscal) then raise exception 'Revisá los 11 dígitos y el dígito verificador del CUIT.';end if;
  end if;
  mostrar_fiscal:=case when p_datos ? 'publicar_cuit' then (p_datos->'publicar_cuit') is not distinct from 'true'::jsonb else ficha.publicar_cuit end;
  if fiscal is null then mostrar_fiscal:=false;end if;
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
    cuit = fiscal, publicar_cuit = mostrar_fiscal, herramientas = equipos,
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

create or replace function public.guardar_oportunidad(p_id uuid,p_version integer,p_datos jsonb)
returns public.oportunidades language plpgsql security definer set search_path='' as $fn$
declare o public.oportunidades; ficha uuid:=midi_privado.ficha_activa();
begin
  if ficha is null then
    raise exception using errcode='42501',message='Necesitás una ficha aprobada y publicada para ofrecer una oportunidad.';
  end if;
  if p_datos is null or jsonb_typeof(p_datos)<>'object' then raise exception 'Revisá los campos de la oportunidad.';end if;
  if p_id is null then
    if p_version is distinct from 0 then raise exception 'Volvé a abrir la oportunidad.';end if;
    if (select count(*) from public.oportunidades where titular=auth.uid() and creada>now()-interval '1 day')>=20 then raise exception 'Alcanzaste el límite de oportunidades por día.';end if;
    insert into public.oportunidades(organizacion,titular,titulo,descripcion,requisitos,modalidad,vinculo,localidad,remuneracion,fecha_cierre)
    values(ficha,auth.uid(),btrim(p_datos->>'titulo'),btrim(p_datos->>'descripcion'),coalesce(btrim(p_datos->>'requisitos'),''),p_datos->>'modalidad',p_datos->>'vinculo',nullif(p_datos->>'localidad',''),coalesce(btrim(p_datos->>'remuneracion'),''),(p_datos->>'fecha_cierre')::date) returning * into o;
  else
    select * into o from public.oportunidades where id=p_id and titular=auth.uid() for update;
    if not found or o.version is distinct from p_version or o.estado in ('en_revision','eliminada') then raise exception 'La oportunidad cambió o está en revisión. Volvé a abrirla.';end if;
    update public.oportunidades set titulo=btrim(p_datos->>'titulo'),descripcion=btrim(p_datos->>'descripcion'),requisitos=coalesce(btrim(p_datos->>'requisitos'),''),
      modalidad=p_datos->>'modalidad',vinculo=p_datos->>'vinculo',localidad=nullif(p_datos->>'localidad',''),remuneracion=coalesce(btrim(p_datos->>'remuneracion'),''),
      fecha_cierre=(p_datos->>'fecha_cierre')::date,estado='borrador',nota_revision=null,version=version+1,actualizada=now()
      where id=p_id returning * into o;
  end if;
  if o.fecha_cierre<current_date or o.fecha_cierre>current_date+365 then raise exception 'La fecha de cierre debe estar entre hoy y los próximos 365 días.';end if;
  return o;
end;$fn$;

create or replace function public.accion_oportunidad(p_id uuid,p_version integer,p_accion text,p_nota text default null)
returns public.oportunidades language plpgsql security definer set search_path='' as $fn$
declare o public.oportunidades; propio boolean; moderador boolean:=midi_privado.puede_moderar(); nuevo text;
begin
  select * into o from public.oportunidades where id=p_id for update;
  propio:=o.titular=auth.uid() and midi_privado.ficha_activa()=o.organizacion;
  if not coalesce(propio,false) and not moderador then raise exception using errcode='42501',message='Esta cuenta no puede gestionar la oportunidad.';end if;
  if not found or o.version is distinct from p_version or o.estado='eliminada' then raise exception 'La oportunidad cambió. Actualizá la lista.';end if;
  if p_accion='enviar' and propio and o.estado in ('borrador','correcciones','cerrada') then
    if o.fecha_cierre<current_date then raise exception 'Actualizá la fecha de cierre antes de enviar.';end if;nuevo:='en_revision';
  elsif p_accion='retirar' and propio and o.estado='en_revision' then nuevo:='borrador';
  elsif p_accion='aprobar' and moderador and o.estado='en_revision' then
    if o.fecha_cierre<current_date then raise exception 'La oportunidad ya venció. Pedí corregir la fecha.';end if;
    if not exists(select 1 from public.fichas_publicadas where id=o.organizacion) then raise exception 'El perfil que publica necesita una ficha aprobada.';end if;
    nuevo:='publicada';
  elsif p_accion='correcciones' and moderador and o.estado='en_revision' then
    if p_nota is null or char_length(btrim(p_nota)) not between 3 and 500 then raise exception 'Escribí una indicación de 3 a 500 caracteres.';end if;nuevo:='correcciones';
  elsif p_accion='cerrar' then nuevo:='cerrada';
  elsif p_accion='eliminar' then nuevo:='eliminada';
  else raise exception 'La acción no está disponible para esta versión.';end if;
  update public.oportunidades set estado=nuevo,nota_revision=case when nuevo='correcciones' then btrim(p_nota) end,version=version+1,actualizada=now() where id=p_id returning * into o;
  return o;
end;$fn$;

create or replace function public.postular_oportunidad(p_id uuid,p_mensaje text default '') returns public.postulaciones
language plpgsql security definer set search_path='' as $fn$
declare f uuid:=midi_privado.ficha_activa();o public.oportunidades;r public.postulaciones;
begin
  if f is null then raise exception using errcode='42501',message='Necesitás una ficha aprobada para postularte.';end if;
  select * into o from public.oportunidades where id=p_id for share;
  if not found or o.estado<>'publicada' or o.fecha_cierre<current_date or not exists(select 1 from public.fichas_publicadas where id=o.organizacion) then raise exception 'La oportunidad ya no está disponible.';end if;
  if o.titular=auth.uid() then raise exception 'No podés postularte a tu propia oportunidad.';end if;
  if char_length(coalesce(p_mensaje,''))>1200 then raise exception 'La presentación admite hasta 1200 caracteres.';end if;
  insert into public.postulaciones(oportunidad,ficha,titular,mensaje) values(p_id,f,auth.uid(),coalesce(btrim(p_mensaje),''))
    on conflict(oportunidad,ficha) do update set mensaje=excluded.mensaje,estado='enviada',version=postulaciones.version+1,actualizada=now()
    where postulaciones.estado='retirada' returning * into r;
  if not found then raise exception 'Ya tenés una postulación para esta oportunidad.';end if;return r;
end;$fn$;

create or replace function public.contexto_comunidad() returns jsonb language sql stable security definer set search_path='' as $fn$
  select jsonb_build_object('ficha',to_jsonb(p),'puede_publicar',(p.id is not null),
    'matching_activo',coalesce((select activa from public.matching_preferencias where ficha=p.id),false))
    from (select 1) dummy left join public.fichas_publicadas p on p.id=midi_privado.ficha_activa();
$fn$;

create or replace function midi_privado.gestiona_oportunidad(p_id uuid) returns boolean language sql stable security definer set search_path='' as $fn$
  select midi_privado.ficha_activa() is not null and exists(select 1 from public.oportunidades where id=p_id and titular=auth.uid() and organizacion=midi_privado.ficha_activa());
$fn$;
drop policy oportunidades_lectura on public.oportunidades;
create policy oportunidades_lectura on public.oportunidades for select to authenticated using (
  midi_privado.puede_moderar() or (midi_privado.ficha_activa() is not null and (
    titular=auth.uid() or (estado='publicada' and fecha_cierre>=current_date and exists(
      select 1 from public.fichas_publicadas p where p.id=organizacion))))
);

commit;
