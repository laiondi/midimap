begin;

-- Amplía las fichas existentes; cada organización conserva su cuenta y su ficha.
alter table public.fichas add column tipo_perfil text not null default 'profesional'
  check (tipo_perfil in ('profesional','estudio','empresa','taller','espacio'));
alter table public.fichas_publicadas add column tipo_perfil text not null default 'profesional'
  check (tipo_perfil in ('profesional','estudio','empresa','taller','espacio'));
create function midi_privado.publicar_tipo_perfil() returns trigger
language plpgsql security definer set search_path = '' as $fn$
begin
  select tipo_perfil into new.tipo_perfil from public.fichas where id=new.id;
  return new;
end; $fn$;
revoke all on function midi_privado.publicar_tipo_perfil() from public,anon,authenticated;
create trigger tipo_perfil_publicado before insert or update on public.fichas_publicadas
for each row execute function midi_privado.publicar_tipo_perfil();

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
    tipo_perfil = coalesce(nullif(btrim(p_datos ->> 'tipo_perfil'), ''), ficha.tipo_perfil, 'profesional'),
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

create function midi_privado.ficha_activa() returns uuid
language sql stable security definer set search_path = '' as $fn$
  select f.id from public.fichas f join public.fichas_publicadas p on p.id=f.id
  where f.titular=auth.uid() and not midi_privado.es_administrador();
$fn$;
create function midi_privado.es_organizacion() returns boolean
language sql stable security definer set search_path = '' as $fn$
  select exists(select 1 from public.fichas_publicadas where id=midi_privado.ficha_activa()
    and tipo_perfil in ('estudio','empresa','taller','espacio'));
$fn$;
revoke all on function midi_privado.ficha_activa(),midi_privado.es_organizacion() from public,anon,authenticated;
grant execute on function midi_privado.ficha_activa(),midi_privado.es_organizacion() to authenticated;

create table public.oportunidades (
  id uuid primary key default gen_random_uuid(),
  organizacion uuid not null references public.fichas(id) on delete cascade,
  titular uuid not null references auth.users(id) on delete cascade,
  version integer not null default 1 check(version>0),
  titulo text not null check(char_length(btrim(titulo)) between 4 and 120),
  descripcion text not null check(char_length(btrim(descripcion)) between 30 and 5000),
  requisitos text not null default '' check(char_length(requisitos)<=2000),
  modalidad text not null check(modalidad in ('presencial','remoto','hibrido')),
  vinculo text not null check(vinculo in ('empleo','proyecto','practica','colaboracion')),
  localidad text references midi_privado.localidades(id),
  remuneracion text not null default '' check(char_length(remuneracion)<=180),
  fecha_cierre date not null,
  estado text not null default 'borrador' check(estado in ('borrador','en_revision','publicada','correcciones','cerrada','eliminada')),
  nota_revision text check(char_length(nota_revision)<=500),
  creada timestamptz not null default now(), actualizada timestamptz not null default now(),
  check(modalidad='remoto' or localidad is not null)
);
create index oportunidades_visibles on public.oportunidades(estado,fecha_cierre,actualizada desc,id);
create index oportunidades_por_titular on public.oportunidades(titular,actualizada desc);
alter table public.oportunidades enable row level security;
revoke all on public.oportunidades from public,anon,authenticated;
grant select on public.oportunidades to authenticated;
create policy oportunidades_lectura on public.oportunidades for select to authenticated using (
  midi_privado.puede_moderar() or
  (midi_privado.ficha_activa() is not null and (
    titular=auth.uid() or (estado='publicada' and fecha_cierre>=current_date and exists(
      select 1 from public.fichas_publicadas p where p.id=organizacion and p.tipo_perfil<>'profesional'))))
);

create function public.guardar_oportunidad(p_id uuid,p_version integer,p_datos jsonb)
returns public.oportunidades language plpgsql security definer set search_path='' as $fn$
declare o public.oportunidades; ficha uuid:=midi_privado.ficha_activa();
begin
  if ficha is null or not midi_privado.es_organizacion() then
    raise exception using errcode='42501',message='Necesitás una ficha aprobada de estudio, empresa, taller o espacio para publicar oportunidades.';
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

create function public.accion_oportunidad(p_id uuid,p_version integer,p_accion text,p_nota text default null)
returns public.oportunidades language plpgsql security definer set search_path='' as $fn$
declare o public.oportunidades; propio boolean; moderador boolean:=midi_privado.puede_moderar(); nuevo text;
begin
  select * into o from public.oportunidades where id=p_id for update;
  propio:=o.titular=auth.uid() and midi_privado.es_organizacion();
  if not coalesce(propio,false) and not moderador then raise exception using errcode='42501',message='Esta cuenta no puede gestionar la oportunidad.';end if;
  if not found or o.version is distinct from p_version or o.estado='eliminada' then raise exception 'La oportunidad cambió. Actualizá la lista.';end if;
  if p_accion='enviar' and propio and o.estado in ('borrador','correcciones','cerrada') then
    if o.fecha_cierre<current_date then raise exception 'Actualizá la fecha de cierre antes de enviar.';end if;nuevo:='en_revision';
  elsif p_accion='retirar' and propio and o.estado='en_revision' then nuevo:='borrador';
  elsif p_accion='aprobar' and moderador and o.estado='en_revision' then
    if o.fecha_cierre<current_date then raise exception 'La oportunidad ya venció. Pedí corregir la fecha.';end if;
    if not exists(select 1 from public.fichas_publicadas where id=o.organizacion and tipo_perfil<>'profesional') then raise exception 'La organización necesita una ficha aprobada.';end if;
    nuevo:='publicada';
  elsif p_accion='correcciones' and moderador and o.estado='en_revision' then
    if p_nota is null or char_length(btrim(p_nota)) not between 3 and 500 then raise exception 'Escribí una indicación de 3 a 500 caracteres.';end if;nuevo:='correcciones';
  elsif p_accion='cerrar' then nuevo:='cerrada';
  elsif p_accion='eliminar' then nuevo:='eliminada';
  else raise exception 'La acción no está disponible para esta versión.';end if;
  update public.oportunidades set estado=nuevo,nota_revision=case when nuevo='correcciones' then btrim(p_nota) end,version=version+1,actualizada=now() where id=p_id returning * into o;
  return o;
end;$fn$;

create table public.postulaciones (
  id uuid primary key default gen_random_uuid(),oportunidad uuid not null references public.oportunidades(id) on delete cascade,
  ficha uuid not null references public.fichas(id) on delete cascade,titular uuid not null references auth.users(id) on delete cascade,
  mensaje text not null default '' check(char_length(mensaje)<=1200),
  estado text not null default 'enviada' check(estado in ('enviada','retirada','seleccionada','descartada')),
  version integer not null default 1 check(version>0),creada timestamptz not null default now(),actualizada timestamptz not null default now(),unique(oportunidad,ficha)
);
create index postulaciones_por_titular on public.postulaciones(titular,actualizada desc);
create index postulaciones_por_oportunidad on public.postulaciones(oportunidad,actualizada desc);
alter table public.postulaciones enable row level security;
revoke all on public.postulaciones from public,anon,authenticated;grant select on public.postulaciones to authenticated;
create function midi_privado.gestiona_oportunidad(p_id uuid) returns boolean language sql stable security definer set search_path='' as $fn$
  select midi_privado.es_organizacion() and exists(select 1 from public.oportunidades where id=p_id and titular=auth.uid());
$fn$;
revoke all on function midi_privado.gestiona_oportunidad(uuid) from public,anon,authenticated;
grant execute on function midi_privado.gestiona_oportunidad(uuid) to authenticated;
create policy postulaciones_lectura on public.postulaciones for select to authenticated using (
  midi_privado.puede_moderar() or titular=auth.uid() or midi_privado.gestiona_oportunidad(oportunidad));

create function public.postular_oportunidad(p_id uuid,p_mensaje text default '') returns public.postulaciones
language plpgsql security definer set search_path='' as $fn$
declare f uuid:=midi_privado.ficha_activa();o public.oportunidades;r public.postulaciones;
begin
  if f is null then raise exception using errcode='42501',message='Necesitás una ficha aprobada para postularte.';end if;
  select * into o from public.oportunidades where id=p_id for share;
  if not found or o.estado<>'publicada' or o.fecha_cierre<current_date or not exists(select 1 from public.fichas_publicadas where id=o.organizacion and tipo_perfil<>'profesional') then raise exception 'La oportunidad ya no está disponible.';end if;
  if o.titular=auth.uid() then raise exception 'No podés postularte a tu propia oportunidad.';end if;
  if char_length(coalesce(p_mensaje,''))>1200 then raise exception 'La presentación admite hasta 1200 caracteres.';end if;
  insert into public.postulaciones(oportunidad,ficha,titular,mensaje) values(p_id,f,auth.uid(),coalesce(btrim(p_mensaje),''))
    on conflict(oportunidad,ficha) do update set mensaje=excluded.mensaje,estado='enviada',version=postulaciones.version+1,actualizada=now()
    where postulaciones.estado='retirada' returning * into r;
  if not found then raise exception 'Ya tenés una postulación para esta oportunidad.';end if;return r;
end;$fn$;
create function public.accion_postulacion(p_id uuid,p_version integer,p_estado text) returns public.postulaciones
language plpgsql security definer set search_path='' as $fn$
declare r public.postulaciones;
begin
  select * into r from public.postulaciones where id=p_id for update;
  if not found or r.version is distinct from p_version then raise exception 'La postulación cambió. Actualizá la lista.';end if;
  if p_estado='retirada' and r.titular=auth.uid() then null;
  elsif p_estado in ('seleccionada','descartada') and r.estado<>'retirada' and midi_privado.gestiona_oportunidad(r.oportunidad) then null;
  else raise exception using errcode='42501',message='No podés cambiar esta postulación.';end if;
  update public.postulaciones set estado=p_estado,version=version+1,actualizada=now() where id=p_id returning * into r;return r;
end;$fn$;

create table midi_privado.oportunidades_leidas(administrador uuid not null references midi_privado.administradores(usuario) on delete cascade,
  oportunidad uuid not null references public.oportunidades(id) on delete cascade,version integer not null,primary key(administrador,oportunidad));
alter table midi_privado.oportunidades_leidas enable row level security;revoke all on midi_privado.oportunidades_leidas from public,anon,authenticated;
create function public.notificaciones_oportunidades() returns table(ficha uuid,version integer,nombre text,actualizada timestamptz,tipo text,leida boolean)
language plpgsql security definer set search_path='' as $fn$
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Las notificaciones requieren Gestión con segundo factor.';end if;
  return query select o.id,o.version,o.titulo,o.actualizada,'oportunidad'::text,coalesce(l.version>=o.version,false)
    from public.oportunidades o left join midi_privado.oportunidades_leidas l on l.oportunidad=o.id and l.administrador=auth.uid()
    where o.estado='en_revision' order by o.actualizada desc,o.id;
end;$fn$;
create function public.leer_oportunidad(p_id uuid,p_version integer) returns boolean language plpgsql security definer set search_path='' as $fn$
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  perform 1 from public.oportunidades where id=p_id and version=p_version and estado='en_revision' for share;
  if not found then return false;end if;
  insert into midi_privado.oportunidades_leidas values(auth.uid(),p_id,p_version)
    on conflict(administrador,oportunidad) do update set version=greatest(oportunidades_leidas.version,excluded.version);return true;
end;$fn$;

create table public.matching_preferencias(ficha uuid primary key references public.fichas(id) on delete cascade,
  activa boolean not null default false,actualizada timestamptz not null default now());
create table midi_privado.matching_decisiones(origen uuid not null references public.fichas(id) on delete cascade,
  destino uuid not null references public.fichas(id) on delete cascade,interes boolean not null,creada timestamptz not null default now(),primary key(origen,destino),check(origen<>destino));
create table midi_privado.matching_pares(a uuid not null references public.fichas(id) on delete cascade,b uuid not null references public.fichas(id) on delete cascade,
  creada timestamptz not null default now(),primary key(a,b),check(a<b));
create table midi_privado.matching_bloqueos(origen uuid not null references public.fichas(id) on delete cascade,destino uuid not null references public.fichas(id) on delete cascade,
  primary key(origen,destino),check(origen<>destino));
create table public.matching_reportes(id uuid primary key default gen_random_uuid(),ficha uuid not null references public.fichas(id) on delete cascade,
  denunciante uuid not null references auth.users(id) on delete cascade,motivo text not null check(char_length(btrim(motivo)) between 5 and 1000),
  revisado boolean not null default false,creada timestamptz not null default now(),unique(ficha,denunciante));
alter table public.matching_preferencias enable row level security;
alter table midi_privado.matching_decisiones enable row level security;
alter table midi_privado.matching_pares enable row level security;
alter table midi_privado.matching_bloqueos enable row level security;
alter table public.matching_reportes enable row level security;
revoke all on public.matching_preferencias,public.matching_reportes,midi_privado.matching_decisiones,midi_privado.matching_pares,midi_privado.matching_bloqueos from public,anon,authenticated;
grant select on public.matching_preferencias,public.matching_reportes to authenticated;
create policy preferencias_propias on public.matching_preferencias for select to authenticated using(ficha=midi_privado.ficha_activa());
create policy reportes_gestion on public.matching_reportes for select to authenticated using(midi_privado.puede_moderar());

create function midi_privado.app_activa(p_ficha uuid) returns boolean language sql stable security definer set search_path='' as $fn$
  select exists(select 1 from public.matching_preferencias m join public.fichas_publicadas p on p.id=m.ficha join public.fichas f on f.id=p.id
    where m.ficha=p_ficha and m.activa and not exists(select 1 from midi_privado.administradores a where a.usuario=f.titular));
$fn$;
create function midi_privado.sin_bloqueo(p_a uuid,p_b uuid) returns boolean language sql stable security definer set search_path='' as $fn$
  select not exists(select 1 from midi_privado.matching_bloqueos where (origen=p_a and destino=p_b) or (origen=p_b and destino=p_a));
$fn$;
revoke all on function midi_privado.app_activa(uuid),midi_privado.sin_bloqueo(uuid,uuid) from public,anon,authenticated;

create function public.contexto_comunidad() returns jsonb language sql stable security definer set search_path='' as $fn$
  select jsonb_build_object('ficha',to_jsonb(p),'puede_publicar',coalesce(midi_privado.es_organizacion(),false),
    'matching_activo',coalesce((select activa from public.matching_preferencias where ficha=p.id),false))
    from (select 1) dummy left join public.fichas_publicadas p on p.id=midi_privado.ficha_activa();
$fn$;
create function public.configurar_matching(p_activa boolean) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare f uuid:=midi_privado.ficha_activa();
begin
  if f is null or p_activa is null then raise exception using errcode='42501',message='Necesitás una ficha aprobada del mapa para usar la app.';end if;
  insert into public.matching_preferencias(ficha,activa) values(f,p_activa) on conflict(ficha) do update set activa=excluded.activa,actualizada=now();
  return public.contexto_comunidad();
end;$fn$;
create function public.feed_matching(p_categoria text default null,p_localidad text default null,p_tipo text default null)
returns setof public.fichas_publicadas language plpgsql security definer set search_path='' as $fn$
declare f uuid:=midi_privado.ficha_activa();
begin
  if not coalesce(midi_privado.app_activa(f),false) then raise exception using errcode='42501',message='Activá tu participación en la app con una ficha aprobada.';end if;
  return query select p.* from public.fichas_publicadas p where p.id<>f and midi_privado.app_activa(p.id) and midi_privado.sin_bloqueo(f,p.id)
    and (p_categoria is null or p.categoria=p_categoria) and (p_localidad is null or p.localidad=p_localidad) and (p_tipo is null or p.tipo_perfil=p_tipo)
    and not exists(select 1 from midi_privado.matching_decisiones where origen=f and destino=p.id)
    order by p.publicada desc,p.id limit 50;
end;$fn$;
create function public.deslizar_ficha(p_destino uuid,p_interes boolean) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare f uuid:=midi_privado.ficha_activa();v_a uuid;v_b uuid;coincidencia boolean;
begin
  if not coalesce(midi_privado.app_activa(f),false) or p_destino=f or p_interes is null then raise exception using errcode='42501',message='Activá tu perfil para conectar.';end if;
  v_a:=least(f,p_destino);v_b:=greatest(f,p_destino);
  perform pg_advisory_xact_lock(hashtextextended(v_a::text||v_b::text,0));
  if not coalesce(midi_privado.app_activa(p_destino),false) or not midi_privado.sin_bloqueo(f,p_destino) then raise exception 'Este perfil ya no está disponible.';end if;
  insert into midi_privado.matching_decisiones(origen,destino,interes) values(f,p_destino,p_interes) on conflict(origen,destino) do update set interes=excluded.interes,creada=now();
  coincidencia:=p_interes and exists(select 1 from midi_privado.matching_decisiones where origen=p_destino and destino=f and interes);
  if coincidencia then insert into midi_privado.matching_pares(a,b) values(v_a,v_b) on conflict do nothing;
  else delete from midi_privado.matching_pares where matching_pares.a=v_a and matching_pares.b=v_b;end if;
  return jsonb_build_object('match',coincidencia);
end;$fn$;
create function public.mis_matches() returns jsonb language plpgsql security definer set search_path='' as $fn$
declare f uuid:=midi_privado.ficha_activa();r jsonb;
begin
  if not coalesce(midi_privado.app_activa(f),false) then raise exception using errcode='42501',message='Activá tu perfil para ver las conexiones.';end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',m.a::text||':'||m.b::text,'ficha',to_jsonb(p),'creada',m.creada) order by m.creada desc),'[]'::jsonb) into r
    from midi_privado.matching_pares m join public.fichas_publicadas p on p.id=case when m.a=f then m.b else m.a end
    where (m.a=f or m.b=f) and midi_privado.app_activa(p.id) and midi_privado.sin_bloqueo(f,p.id);
  return r;
end;$fn$;
create function public.reiniciar_descartados() returns void language plpgsql security definer set search_path='' as $fn$
declare f uuid:=midi_privado.ficha_activa();
begin
  if not coalesce(midi_privado.app_activa(f),false) then raise exception using errcode='42501',message='Activá tu perfil para continuar.';end if;
  delete from midi_privado.matching_decisiones where origen=f and not interes;
end;$fn$;
create function public.bloquear_ficha(p_destino uuid) returns void language plpgsql security definer set search_path='' as $fn$
declare f uuid:=midi_privado.ficha_activa();v_a uuid;v_b uuid;
begin
  if f is null or p_destino=f or not exists(select 1 from public.fichas where id=p_destino) then raise exception 'No se pudo bloquear este perfil.';end if;
  v_a:=least(f,p_destino);v_b:=greatest(f,p_destino);perform pg_advisory_xact_lock(hashtextextended(v_a::text||v_b::text,0));
  insert into midi_privado.matching_bloqueos values(f,p_destino) on conflict do nothing;
  delete from midi_privado.matching_pares where matching_pares.a=v_a and matching_pares.b=v_b;
end;$fn$;
create function public.reportar_ficha(p_destino uuid,p_motivo text) returns void language plpgsql security definer set search_path='' as $fn$
declare f uuid:=midi_privado.ficha_activa();
begin
  if f is null or f=p_destino or not exists(select 1 from public.fichas_publicadas where id=p_destino) then raise exception using errcode='42501',message='El perfil no está disponible para reportar.';end if;
  insert into public.matching_reportes(ficha,denunciante,motivo) values(p_destino,auth.uid(),btrim(p_motivo))
    on conflict(ficha,denunciante) do update set motivo=excluded.motivo,revisado=false,creada=now();
end;$fn$;
create function public.revisar_reporte(p_id uuid) returns void language plpgsql security definer set search_path='' as $fn$
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  update public.matching_reportes set revisado=true where id=p_id;
end;$fn$;

create table public.descargas_app(id boolean primary key default true check(id),android_url text,ios_url text,actualizada timestamptz not null default now());
alter table public.descargas_app enable row level security;revoke all on public.descargas_app from public,anon,authenticated;grant select on public.descargas_app to anon,authenticated;
create policy descargas_publicas on public.descargas_app for select to anon,authenticated using(true);
insert into public.descargas_app(id) values(true);
create function public.guardar_descargas_app(p_android text,p_ios text) returns public.descargas_app language plpgsql security definer set search_path='' as $fn$
declare a text:=nullif(btrim(p_android),'');i text:=nullif(btrim(p_ios),'');r public.descargas_app;
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  if not midi_privado.url_publica_valida(a) or not midi_privado.url_publica_valida(i) then raise exception 'Ingresá enlaces HTTPS válidos para las descargas.';end if;
  update public.descargas_app set android_url=a,ios_url=i,actualizada=now() where id returning * into r;return r;
end;$fn$;

-- Ninguna escritura nueva queda accesible fuera de estas funciones con controles de sesión.
revoke all on function public.guardar_oportunidad(uuid,integer,jsonb) from public,anon,authenticated;
grant execute on function public.guardar_oportunidad(uuid,integer,jsonb) to authenticated;
revoke all on function public.accion_oportunidad(uuid,integer,text,text) from public,anon,authenticated;
grant execute on function public.accion_oportunidad(uuid,integer,text,text) to authenticated;
revoke all on function public.postular_oportunidad(uuid,text) from public,anon,authenticated;
grant execute on function public.postular_oportunidad(uuid,text) to authenticated;
revoke all on function public.accion_postulacion(uuid,integer,text) from public,anon,authenticated;
grant execute on function public.accion_postulacion(uuid,integer,text) to authenticated;
revoke all on function public.notificaciones_oportunidades() from public,anon,authenticated;
grant execute on function public.notificaciones_oportunidades() to authenticated;
revoke all on function public.leer_oportunidad(uuid,integer) from public,anon,authenticated;
grant execute on function public.leer_oportunidad(uuid,integer) to authenticated;
revoke all on function public.contexto_comunidad() from public,anon,authenticated;
grant execute on function public.contexto_comunidad() to authenticated;
revoke all on function public.configurar_matching(boolean) from public,anon,authenticated;
grant execute on function public.configurar_matching(boolean) to authenticated;
revoke all on function public.feed_matching(text,text,text) from public,anon,authenticated;
grant execute on function public.feed_matching(text,text,text) to authenticated;
revoke all on function public.deslizar_ficha(uuid,boolean) from public,anon,authenticated;
grant execute on function public.deslizar_ficha(uuid,boolean) to authenticated;
revoke all on function public.mis_matches() from public,anon,authenticated;
grant execute on function public.mis_matches() to authenticated;
revoke all on function public.reiniciar_descartados() from public,anon,authenticated;
grant execute on function public.reiniciar_descartados() to authenticated;
revoke all on function public.bloquear_ficha(uuid) from public,anon,authenticated;
grant execute on function public.bloquear_ficha(uuid) to authenticated;
revoke all on function public.reportar_ficha(uuid,text) from public,anon,authenticated;
grant execute on function public.reportar_ficha(uuid,text) to authenticated;
revoke all on function public.revisar_reporte(uuid) from public,anon,authenticated;
grant execute on function public.revisar_reporte(uuid) to authenticated;
revoke all on function public.guardar_descargas_app(text,text) from public,anon,authenticated;
grant execute on function public.guardar_descargas_app(text,text) to authenticated;

commit;
