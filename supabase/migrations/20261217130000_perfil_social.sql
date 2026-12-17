-- Perfil social: cada ficha del mapa tiene un perfil con lo que publicó en el Feed.
-- Las publicaciones pueden llevar un link de video (YouTube, Vimeo o Instagram).
-- Las fichas básicas también pueden participar en Conecta.
-- No borra datos: agrega una columna y reemplaza funciones.

begin;

-- 1. Videos por link -------------------------------------------------------------

alter table midi_privado.publicaciones add column video_url text
  check (video_url ~ '^https://(www\.youtube\.com/(watch\?v=|shorts/)[A-Za-z0-9_-]{11}|vimeo\.com/[0-9]{1,12}|www\.instagram\.com/(p|reel|tv)/[A-Za-z0-9_-]{5,40}/)$');

drop function public.crear_publicacion(uuid, text, text);

-- La llama solo la función del servidor, después de revisar el texto.
create function public.crear_publicacion(p_usuario uuid, p_texto text, p_imagen text default null, p_video text default null)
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
  if p_video is not null and p_video !~ '^https://(www\.youtube\.com/(watch\?v=|shorts/)[A-Za-z0-9_-]{11}|vimeo\.com/[0-9]{1,12}|www\.instagram\.com/(p|reel|tv)/[A-Za-z0-9_-]{5,40}/)$' then
    raise exception 'El link del video tiene que ser de YouTube, Vimeo o Instagram.';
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
  insert into midi_privado.publicaciones (ficha, autor, texto, imagen_ruta, video_url)
    values (v_ficha, p_usuario, texto, p_imagen, p_video) returning id into nueva;
  return jsonb_build_object('id', nueva);
end;
$fn$;
revoke all on function public.crear_publicacion(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.crear_publicacion(uuid, text, text, text) to service_role;

-- Igual que antes, ahora con el link del video.
create or replace function public.muro(p_antes timestamptz default null, p_ficha uuid default null, p_limite integer default 20)
returns jsonb language sql stable security definer set search_path = ''
as $fn$
  select coalesce(jsonb_agg(fila order by (fila ->> 'creada') desc), '[]'::jsonb)
  from (
    select jsonb_build_object(
      'id', p.id, 'ficha', p.ficha, 'texto', p.texto, 'imagen_ruta', p.imagen_ruta, 'video_url', p.video_url, 'creada', p.creada,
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
    limit least(greatest(coalesce(p_limite, 20), 1), 60)
  ) filas;
$fn$;

-- 2. Perfil social ---------------------------------------------------------------

-- Datos públicos del perfil: los mismos de la ficha del mapa, más sus números del Feed.
create function public.perfil_social(p_ficha uuid)
returns jsonb language sql stable security definer set search_path = ''
as $fn$
  select jsonb_build_object(
    'id', f.id, 'nombre', f.nombre, 'categoria', f.categoria, 'localidad', f.localidad,
    'tipo_perfil', f.tipo_perfil, 'foto_ruta', f.foto_ruta, 'basica', f.basica,
    'descripcion', case when f.basica then null else f.descripcion end,
    'publicaciones', (select count(*) from midi_privado.publicaciones p
      where p.ficha = f.id and midi_privado.publicacion_visible(p.ficha, p.imagen_ruta)),
    'megusta', (select count(*) from midi_privado.publicacion_megusta m join midi_privado.publicaciones p on p.id = m.publicacion
      where p.ficha = f.id and midi_privado.publicacion_visible(p.ficha, p.imagen_ruta)))
  from public.fichas_publicadas f where f.id = p_ficha;
$fn$;
revoke all on function public.perfil_social(uuid) from public, anon, authenticated;
grant execute on function public.perfil_social(uuid) to anon, authenticated;

-- 3. Conecta también para las fichas básicas --------------------------------------

-- Ficha con la que la cuenta usa Conecta: cualquier ficha que esté en el mapa, también la básica.
-- (ficha_activa sigue sin contar la básica, para oportunidades y recomendaciones.)
create function midi_privado.ficha_conecta() returns uuid
language sql stable security definer set search_path = '' as $fn$
  select f.id from public.fichas f join public.fichas_publicadas p on p.id = f.id
  where f.titular = auth.uid() and not midi_privado.es_administrador();
$fn$;
revoke all on function midi_privado.ficha_conecta() from public, anon, authenticated;
grant execute on function midi_privado.ficha_conecta() to authenticated;

drop policy preferencias_propias on public.matching_preferencias;
create policy preferencias_propias on public.matching_preferencias for select to authenticated
  using (ficha = midi_privado.ficha_conecta());

-- Contexto propio de Conecta (el del mapa, contexto_comunidad, sigue igual para oportunidades).
create function public.contexto_conecta() returns jsonb language sql stable security definer set search_path = '' as $fn$
  select jsonb_build_object('ficha', to_jsonb(p),
    'matching_activo', coalesce((select activa from public.matching_preferencias where ficha = p.id), false))
    from (select 1) dummy left join public.fichas_publicadas p on p.id = midi_privado.ficha_conecta();
$fn$;
revoke all on function public.contexto_conecta() from public, anon, authenticated;
grant execute on function public.contexto_conecta() to authenticated;

create or replace function public.configurar_matching(p_activa boolean) returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare f uuid := midi_privado.ficha_conecta();
begin
  if f is null or p_activa is null then
    raise exception using errcode = '42501', message = 'Necesitás aparecer en el mapa para usar Conecta.';
  end if;
  insert into public.matching_preferencias (ficha, activa) values (f, p_activa)
    on conflict (ficha) do update set activa = excluded.activa, actualizada = now();
  return public.contexto_conecta();
end;$fn$;

create or replace function public.feed_matching(p_categoria text default null, p_localidad text default null, p_tipo text default null)
returns setof public.fichas_publicadas language plpgsql security definer set search_path = '' as $fn$
declare f uuid := midi_privado.ficha_conecta();
begin
  if not coalesce(midi_privado.app_activa(f), false) then
    raise exception using errcode = '42501', message = 'Activá tu participación en Conecta.';
  end if;
  return query select p.* from public.fichas_publicadas p
    where p.id <> f and midi_privado.app_activa(p.id) and midi_privado.sin_bloqueo(f, p.id)
      and (p_categoria is null or p.categoria = p_categoria) and (p_localidad is null or p.localidad = p_localidad)
      and (p_tipo is null or p.tipo_perfil = p_tipo)
      and not exists (select 1 from midi_privado.matching_decisiones where origen = f and destino = p.id)
    order by p.publicada desc, p.id limit 50;
end;$fn$;

create or replace function public.deslizar_ficha(p_destino uuid, p_interes boolean) returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare f uuid := midi_privado.ficha_conecta(); v_a uuid; v_b uuid; coincidencia boolean;
begin
  if not coalesce(midi_privado.app_activa(f), false) or p_destino = f or p_interes is null then
    raise exception using errcode = '42501', message = 'Activá tu perfil para conectar.';
  end if;
  v_a := least(f, p_destino); v_b := greatest(f, p_destino);
  perform pg_advisory_xact_lock(hashtextextended(v_a::text || v_b::text, 0));
  if not coalesce(midi_privado.app_activa(p_destino), false) or not midi_privado.sin_bloqueo(f, p_destino) then
    raise exception 'Este perfil ya no está disponible.';
  end if;
  insert into midi_privado.matching_decisiones (origen, destino, interes) values (f, p_destino, p_interes)
    on conflict (origen, destino) do update set interes = excluded.interes, creada = now();
  coincidencia := p_interes and exists (select 1 from midi_privado.matching_decisiones where origen = p_destino and destino = f and interes);
  if coincidencia then insert into midi_privado.matching_pares (a, b) values (v_a, v_b) on conflict do nothing;
  else delete from midi_privado.matching_pares where matching_pares.a = v_a and matching_pares.b = v_b; end if;
  return jsonb_build_object('match', coincidencia);
end;$fn$;

create or replace function public.mis_matches() returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare f uuid := midi_privado.ficha_conecta(); r jsonb;
begin
  if not coalesce(midi_privado.app_activa(f), false) then
    raise exception using errcode = '42501', message = 'Activá tu perfil para ver las conexiones.';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', m.a::text || ':' || m.b::text, 'ficha', to_jsonb(p), 'creada', m.creada) order by m.creada desc), '[]'::jsonb) into r
    from midi_privado.matching_pares m join public.fichas_publicadas p on p.id = case when m.a = f then m.b else m.a end
    where (m.a = f or m.b = f) and midi_privado.app_activa(p.id) and midi_privado.sin_bloqueo(f, p.id);
  return r;
end;$fn$;

create or replace function public.reiniciar_descartados() returns void language plpgsql security definer set search_path = '' as $fn$
declare f uuid := midi_privado.ficha_conecta();
begin
  if not coalesce(midi_privado.app_activa(f), false) then
    raise exception using errcode = '42501', message = 'Activá tu perfil para continuar.';
  end if;
  delete from midi_privado.matching_decisiones where origen = f and not interes;
end;$fn$;

create or replace function public.bloquear_ficha(p_destino uuid) returns void language plpgsql security definer set search_path = '' as $fn$
declare f uuid := midi_privado.ficha_conecta(); v_a uuid; v_b uuid;
begin
  if f is null or p_destino = f or not exists (select 1 from public.fichas where id = p_destino) then
    raise exception 'No se pudo bloquear este perfil.';
  end if;
  v_a := least(f, p_destino); v_b := greatest(f, p_destino);
  perform pg_advisory_xact_lock(hashtextextended(v_a::text || v_b::text, 0));
  insert into midi_privado.matching_bloqueos values (f, p_destino) on conflict do nothing;
  delete from midi_privado.matching_pares where matching_pares.a = v_a and matching_pares.b = v_b;
end;$fn$;

create or replace function public.reportar_ficha(p_destino uuid, p_motivo text)
returns void language plpgsql security definer set search_path = ''
as $fn$
declare
  f uuid := midi_privado.ficha_conecta();
begin
  if f is null or f = p_destino or not exists (select 1 from public.fichas_publicadas where id = p_destino) then
    raise exception using errcode = '42501', message = 'El perfil no está disponible para reportar.';
  end if;
  if char_length(btrim(coalesce(p_motivo, ''))) not between 5 and 1000 then
    raise exception 'Explicá el motivo en 5 a 1000 caracteres.';
  end if;
  begin
    perform midi_privado.consumir_limite_imagen('reportes-conecta:' || auth.uid()::text, date_trunc('day', now()), 5);
  exception when raise_exception then
    raise exception 'Alcanzaste el límite de 5 reportes por día. Si es urgente, escribí a MiDi.';
  end;
  insert into public.matching_reportes (ficha, denunciante, motivo)
    values (p_destino, auth.uid(), btrim(p_motivo))
    on conflict (ficha, denunciante) do update set motivo = excluded.motivo, revisado = false, creada = now();
end;
$fn$;

commit;
