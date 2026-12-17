-- Muro de novedades: las fichas del mapa (también las básicas) publican un texto corto, con o sin
-- imagen. Cualquiera puede leerlo; para dar «me gusta» hay que tener cuenta.
-- El texto pasa una revisión automática en la función "novedades" antes de guardarse.
-- La imagen pasa por la misma revisión que las fotos de las fichas: si queda con alerta, la
-- publicación se ve solo para quien la hizo hasta que Gestión apruebe la imagen en Seguridad.

begin;

create table midi_privado.publicaciones (
  id uuid primary key default gen_random_uuid(),
  ficha uuid not null references public.fichas(id) on delete cascade,
  autor uuid not null references auth.users(id) on delete cascade,
  texto text not null check (char_length(texto) between 1 and 500),
  imagen_ruta text check (char_length(imagen_ruta) <= 90),
  creada timestamptz not null default now()
);
create index publicaciones_recientes on midi_privado.publicaciones (creada desc);
create index publicaciones_por_ficha on midi_privado.publicaciones (ficha, creada desc);
create unique index publicaciones_imagen_unica on midi_privado.publicaciones (imagen_ruta) where imagen_ruta is not null;

create table midi_privado.publicacion_megusta (
  publicacion uuid not null references midi_privado.publicaciones(id) on delete cascade,
  usuario uuid not null references auth.users(id) on delete cascade,
  creada timestamptz not null default now(),
  primary key (publicacion, usuario)
);
create index megusta_por_usuario on midi_privado.publicacion_megusta (usuario);

alter table midi_privado.publicaciones enable row level security;
alter table midi_privado.publicacion_megusta enable row level security;
revoke all on midi_privado.publicaciones, midi_privado.publicacion_megusta from public, anon, authenticated;

-- Visible para todos: la ficha sigue en el mapa y la imagen (si tiene) está sin alertas o aprobada.
create function midi_privado.publicacion_visible(p_ficha uuid, p_imagen text)
returns boolean language sql stable security definer set search_path = ''
as $fn$
  select exists (select 1 from public.fichas_publicadas where id = p_ficha)
    and (p_imagen is null or exists (
      select 1 from midi_privado.imagenes_moderadas i
      where i.bucket = 'fotos-fichas' and i.ruta = p_imagen and i.estado in ('sin_alertas', 'aprobada')));
$fn$;
revoke all on function midi_privado.publicacion_visible(uuid, text) from public, anon, authenticated;

-- Lista del muro, de la más nueva a la más vieja. p_antes pagina; p_ficha filtra por ficha.
create function public.muro(p_antes timestamptz default null, p_ficha uuid default null, p_limite integer default 20)
returns jsonb language sql stable security definer set search_path = ''
as $fn$
  select coalesce(jsonb_agg(fila order by (fila ->> 'creada') desc), '[]'::jsonb)
  from (
    select jsonb_build_object(
      'id', p.id, 'ficha', p.ficha, 'texto', p.texto, 'imagen_ruta', p.imagen_ruta, 'creada', p.creada,
      'nombre', f.nombre, 'categoria', f.categoria, 'localidad', f.localidad, 'foto_ruta', f.foto_ruta, 'basica', f.basica,
      'megusta', (select count(*) from midi_privado.publicacion_megusta m where m.publicacion = p.id),
      'me_gusta', exists (select 1 from midi_privado.publicacion_megusta m where m.publicacion = p.id and m.usuario = auth.uid()),
      'mia', p.autor = auth.uid(),
      'pendiente', not midi_privado.publicacion_visible(p.ficha, p.imagen_ruta)
    ) as fila
    from midi_privado.publicaciones p
    join public.fichas_publicadas f on f.id = p.ficha
    where (p_antes is null or p.creada < p_antes)
      and (p_ficha is null or p.ficha = p_ficha)
      and (midi_privado.publicacion_visible(p.ficha, p.imagen_ruta) or p.autor = auth.uid() or midi_privado.puede_moderar())
    order by p.creada desc
    limit least(greatest(coalesce(p_limite, 20), 1), 50)
  ) filas;
$fn$;

-- Si la cuenta que inició sesión puede publicar, y con qué ficha.
create function public.mi_muro()
returns jsonb language sql stable security definer set search_path = ''
as $fn$
  select case
    when auth.uid() is null then jsonb_build_object('puede', false, 'motivo', 'sin_sesion')
    when midi_privado.puede_moderar() then jsonb_build_object('puede', false, 'motivo', 'gestion', 'modera', true)
    when midi_privado.es_administrador() then jsonb_build_object('puede', false, 'motivo', 'gestion')
    when exists (select 1 from midi_privado.restricciones_publicacion r where r.usuario = auth.uid() and r.activa)
      then jsonb_build_object('puede', false, 'motivo', 'restringida')
    else coalesce((
      select jsonb_build_object('puede', true, 'ficha', p.id, 'nombre', p.nombre, 'foto_ruta', p.foto_ruta)
      from public.fichas f join public.fichas_publicadas p on p.id = f.id where f.titular = auth.uid()
    ), jsonb_build_object('puede', false, 'motivo', 'sin_ficha'))
  end;
$fn$;

-- La llama solo la función del servidor, después de revisar el texto.
create function public.crear_publicacion(p_usuario uuid, p_texto text, p_imagen text default null)
returns jsonb language plpgsql security definer set search_path = ''
as $fn$
declare
  texto text := btrim(coalesce(p_texto, ''));
  v_ficha uuid;
  nueva uuid;
begin
  if exists (select 1 from midi_privado.administradores where usuario = p_usuario) then
    raise exception using errcode = '42501', message = 'La cuenta de Gestión no publica en el muro.';
  end if;
  if exists (select 1 from midi_privado.restricciones_publicacion where usuario = p_usuario and activa) then
    raise exception using errcode = '42501', message = 'Tu cuenta no puede publicar. Escribí a MiDi.';
  end if;
  select f.id into v_ficha from public.fichas f join public.fichas_publicadas p on p.id = f.id where f.titular = p_usuario;
  if v_ficha is null then
    raise exception using errcode = '42501', message = 'Para publicar necesitás aparecer en el mapa.';
  end if;
  if char_length(texto) < 1 or char_length(texto) > 500 then
    raise exception 'Escribí hasta 500 caracteres.';
  end if;
  if (select count(*) from midi_privado.publicaciones where autor = p_usuario and creada > now() - interval '24 hours') >= 3 then
    raise exception 'Podés publicar hasta 3 novedades por día. Probá de nuevo mañana.';
  end if;
  if p_imagen is not null and not exists (
    select 1 from midi_privado.imagenes_moderadas i
    where i.titular = p_usuario and i.bucket = 'fotos-fichas' and i.ruta = p_imagen
      and i.ruta like v_ficha::text || '/%'
      and i.estado in ('sin_alertas', 'revision_prioritaria', 'pendiente_analisis', 'aprobada')
  ) then
    raise exception 'Volvé a subir la imagen.';
  end if;
  insert into midi_privado.publicaciones (ficha, autor, texto, imagen_ruta)
    values (v_ficha, p_usuario, texto, p_imagen) returning id into nueva;
  return jsonb_build_object('id', nueva);
end;
$fn$;

-- La borra quien la publicó o Gestión. Devuelve la imagen para que el servidor borre el archivo.
create function public.borrar_publicacion(p_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $fn$
declare
  fila midi_privado.publicaciones;
begin
  select * into fila from midi_privado.publicaciones where id = p_id;
  if not found then return jsonb_build_object('imagen_ruta', null); end if;
  if fila.autor is distinct from auth.uid() and not midi_privado.puede_moderar() then
    raise exception using errcode = '42501', message = 'No podés borrar esta publicación.';
  end if;
  delete from midi_privado.publicaciones where id = p_id;
  return jsonb_build_object('imagen_ruta', fila.imagen_ruta);
end;
$fn$;

create function public.alternar_megusta(p_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $fn$
declare
  u uuid := auth.uid();
  fila midi_privado.publicaciones;
  quedo boolean;
begin
  if u is null then
    raise exception using errcode = '42501', message = 'Ingresá para marcar «me gusta».';
  end if;
  select * into fila from midi_privado.publicaciones where id = p_id;
  if not found or not midi_privado.publicacion_visible(fila.ficha, fila.imagen_ruta) then
    raise exception 'Esta publicación ya no está disponible.';
  end if;
  delete from midi_privado.publicacion_megusta where publicacion = p_id and usuario = u;
  if found then
    quedo := false;
  else
    insert into midi_privado.limites_imagenes values ('megusta:' || u::text, date_trunc('hour', now()), 1)
      on conflict (clave, ventana) do update set cantidad = limites_imagenes.cantidad + 1
      where limites_imagenes.cantidad < 200;
    if not found then
      raise exception 'Muchos «me gusta» seguidos. Probá en un rato.';
    end if;
    insert into midi_privado.publicacion_megusta (publicacion, usuario) values (p_id, u);
    quedo := true;
  end if;
  return jsonb_build_object('me_gusta', quedo,
    'megusta', (select count(*) from midi_privado.publicacion_megusta where publicacion = p_id));
end;
$fn$;

revoke all on function public.muro(timestamptz, uuid, integer), public.mi_muro(), public.crear_publicacion(uuid, text, text),
  public.borrar_publicacion(uuid), public.alternar_megusta(uuid) from public, anon, authenticated;
grant execute on function public.muro(timestamptz, uuid, integer) to anon, authenticated;
grant execute on function public.mi_muro(), public.borrar_publicacion(uuid), public.alternar_megusta(uuid) to authenticated;
grant execute on function public.crear_publicacion(uuid, text, text) to service_role;

-- Imágenes del muro: se reservan en la carpeta de la ficha (así se borran con ella).
create or replace function public.reservar_imagen_moderada(p_destino text,p_tipo text,p_consentimiento text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid();f uuid;r midi_privado.imagenes_moderadas;b text;ext text;
begin
  if u is null or not midi_privado.publicacion_habilitada(u) then
    raise exception using errcode='42501',message='Esta cuenta no tiene habilitada la carga de imágenes.';end if;
  if p_consentimiento is distinct from 'imagenes-2026-12-01' then
    raise exception 'Aceptá el análisis de imágenes antes de subir archivos.';end if;
  if p_destino='patrocinio' and midi_privado.puede_moderar() then b:='fotos-patrocinios';
  elsif p_destino='ficha' and not midi_privado.es_administrador() then
    select id into f from public.fichas where titular=u and estado<>'en_revision';b:='fotos-fichas';
    if f is null then raise exception 'Guardá un borrador editable antes de subir una foto.';end if;
  elsif p_destino='muro' and not midi_privado.es_administrador() then
    select fi.id into f from public.fichas fi join public.fichas_publicadas p on p.id=fi.id where fi.titular=u;b:='fotos-fichas';
    if f is null then raise exception using errcode='42501',message='Para publicar necesitás aparecer en el mapa.';end if;
  else raise exception using errcode='42501',message='Esta cuenta no puede cargar imágenes en ese destino.';end if;
  if p_tipo='image/jpeg' then ext:='.jpg';
  elsif p_tipo='image/png' and p_destino='patrocinio' then ext:='.png';
  else raise exception 'Formato de imagen no permitido.';end if;
  -- Cuotas atómicas: incluyen archivos inválidos y errores del proveedor. Antes del procesamiento costoso.
  perform midi_privado.consumir_limite_imagen('usuario-hora:'||u::text,date_trunc('hour',now()),12);
  perform midi_privado.consumir_limite_imagen('usuario-dia:'||u::text,date_trunc('day',now()),60);
  perform midi_privado.consumir_limite_imagen('global-hora',date_trunc('hour',now()),500);
  if (select count(*) from midi_privado.imagenes_moderadas where titular=u and estado='recibiendo' and creada>now()-interval '2 minutes')>=3 then
    raise exception 'Esperá a que terminen las cargas anteriores.';end if;
  insert into midi_privado.imagenes_moderadas(titular,ficha,bucket,ruta,consentimiento)
    values(u,f,b,coalesce(f,u)::text||'/'||gen_random_uuid()::text||ext,p_consentimiento) returning * into r;
  return jsonb_build_object('id',r.id,'ruta',r.ruta,'bucket',r.bucket,'version',r.version);
end;$$;

-- Lectura de fotos: suma las imágenes de publicaciones visibles del muro.
create or replace function midi_privado.puede_leer_foto(ruta text) returns boolean
language sql stable security definer set search_path='' as $$
  select midi_privado.puede_moderar() or exists(select 1 from midi_privado.imagenes_moderadas i where i.bucket='fotos-fichas' and i.ruta=$1
    and ((i.titular=auth.uid() and i.estado in ('aprobada','sin_alertas','revision_prioritaria','pendiente_analisis'))
      or (i.estado='aprobada' and exists(select 1 from public.fichas_publicadas p where p.foto_ruta=$1 or p.galeria_rutas @> array[$1]))
      or (i.estado in ('sin_alertas','aprobada') and exists(select 1 from midi_privado.publicaciones m
            join public.fichas_publicadas p on p.id=m.ficha where m.imagen_ruta=$1))));
$$;

commit;
