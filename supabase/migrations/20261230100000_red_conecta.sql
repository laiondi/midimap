-- Red Conecta: publicaciones y seguimiento, con la misma cuenta y ficha del mapa.
-- Conserva publicaciones, fotos, me gusta y cuentas. Los matches anteriores quedan
-- archivados: un vínculo privado NO se convierte automáticamente en seguimiento.
begin;

create table midi_privado.seguimientos (
  origen uuid not null references public.fichas(id) on delete cascade,
  destino uuid not null references public.fichas(id) on delete cascade,
  creada timestamptz not null default now(),
  primary key (origen, destino),
  check (origen <> destino)
);
create index seguimientos_por_destino on midi_privado.seguimientos (destino, creada desc);
alter table midi_privado.seguimientos enable row level security;
revoke all on midi_privado.seguimientos from public, anon, authenticated;

-- Avisos privados para la ficha que recibe el seguimiento. Una sola entrada por par
-- evita generar avisos repetidos al seguir/dejar de seguir una y otra vez.
create table midi_privado.notificaciones_red (
  id uuid primary key default gen_random_uuid(),
  actor uuid not null references public.fichas(id) on delete cascade,
  destinataria uuid not null references public.fichas(id) on delete cascade,
  creada timestamptz not null default now(),
  leida_en timestamptz,
  unique (actor, destinataria),
  check (actor <> destinataria)
);
create index notificaciones_red_destinataria on midi_privado.notificaciones_red (destinataria, creada desc);
alter table midi_privado.notificaciones_red enable row level security;
revoke all on midi_privado.notificaciones_red from public, anon, authenticated;

-- Al retirarse una ficha (también por vencimiento), se retira su actividad social.
-- Publicaciones y seguimientos ya tienen FK con cascada; los me gusta usan la cuenta.
create function midi_privado.retirar_actividad_social() returns trigger
language plpgsql security definer set search_path = '' as $fn$
begin
  delete from midi_privado.publicacion_megusta where usuario = old.titular;
  return old;
end;
$fn$;
revoke all on function midi_privado.retirar_actividad_social() from public, anon, authenticated;
create trigger retirar_actividad_social before delete on public.fichas
for each row execute function midi_privado.retirar_actividad_social();

-- Una ficha publicada participa sin tener que activar el antiguo slider.
create function midi_privado.perfil_red_visible(p_ficha uuid)
returns boolean language sql stable security definer set search_path = '' as $fn$
  select exists (
    select 1 from public.fichas_publicadas p join public.fichas f on f.id = p.id
    where p.id = p_ficha
      and not exists (select 1 from midi_privado.administradores a where a.usuario = f.titular)
      and midi_privado.publicacion_habilitada(f.titular)
      and midi_privado.sin_bloqueo(midi_privado.ficha_conecta(), p.id)
  );
$fn$;
revoke all on function midi_privado.perfil_red_visible(uuid) from public, anon, authenticated;

-- Idempotente: repetir "seguir" no duplica ni invierte la decisión.
create function public.seguir_ficha(p_destino uuid, p_seguir boolean)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare f uuid := midi_privado.ficha_conecta();
begin
  if f is null or p_destino is null or p_destino = f or p_seguir is null
      or not midi_privado.publicacion_habilitada(auth.uid()) then
    raise exception using errcode = '42501', message = 'Necesitás una ficha publicada para seguir perfiles.';
  end if;
  -- El mismo bloqueo por par que usa bloquear_ficha evita seguir mientras se bloquea.
  perform pg_advisory_xact_lock(hashtextextended(least(f, p_destino)::text || greatest(f, p_destino)::text, 0));
  if p_seguir then
    if not midi_privado.perfil_red_visible(p_destino) then
      raise exception using errcode = '42501', message = 'Este perfil no está disponible.';
    end if;
    if not exists (select 1 from midi_privado.seguimientos where origen = f and destino = p_destino) then
      perform midi_privado.consumir_limite_imagen('seguimientos:' || auth.uid()::text, date_trunc('hour', now()), 100);
      insert into midi_privado.seguimientos (origen, destino) values (f, p_destino) on conflict do nothing;
      insert into midi_privado.notificaciones_red (actor, destinataria) values (f, p_destino) on conflict do nothing;
    end if;
  else
    delete from midi_privado.seguimientos where origen = f and destino = p_destino;
  end if;
  return jsonb_build_object('siguiendo', p_seguir,
    'seguidores', (select count(*) from midi_privado.seguimientos s
      where s.destino = p_destino and midi_privado.perfil_red_visible(s.origen)));
end;
$fn$;
revoke all on function public.seguir_ficha(uuid, boolean) from public, anon, authenticated;
grant execute on function public.seguir_ficha(uuid, boolean) to authenticated;

-- Cada cuenta solo consulta y marca sus propios avisos. Los bloqueados,
-- retirados o quienes dejaron de seguir no aparecen ni cuentan como pendientes.
create function public.notificaciones_red(p_limite integer default 50)
returns jsonb language sql stable security definer set search_path = '' as $fn$
  with visibles as (
    select n.id, n.actor, n.creada, n.leida_en, f.nombre, f.foto_ruta, f.categoria, f.localidad
    from midi_privado.notificaciones_red n join public.fichas_publicadas f on f.id = n.actor
    where n.destinataria = midi_privado.ficha_conecta() and midi_privado.perfil_red_visible(n.actor)
      and exists (select 1 from midi_privado.seguimientos s where s.origen = n.actor and s.destino = n.destinataria)
  ) select jsonb_build_object(
    'pendientes', (select count(*) from visibles where leida_en is null),
    'items', coalesce((select jsonb_agg(to_jsonb(v) order by (v.leida_en is null) desc, v.creada desc, v.id desc)
      from (select * from visibles order by (leida_en is null) desc, creada desc, id desc
        limit least(greatest(coalesce(p_limite, 50), 1), 50)) v), '[]'::jsonb));
$fn$;
create function public.marcar_notificaciones_red(p_ids uuid[])
returns integer language plpgsql security definer set search_path = '' as $fn$
declare cantidad integer;
begin
  if cardinality(p_ids) > 50 then raise exception 'Seleccioná hasta 50 avisos por vez.'; end if;
  update midi_privado.notificaciones_red set leida_en = now()
    where id = any(p_ids) and destinataria = midi_privado.ficha_conecta() and leida_en is null;
  get diagnostics cantidad = row_count;
  return cantidad;
end;
$fn$;
revoke all on function public.notificaciones_red(integer), public.marcar_notificaciones_red(uuid[]) from public, anon, authenticated;
grant execute on function public.notificaciones_red(integer), public.marcar_notificaciones_red(uuid[]) to authenticated;

create or replace function public.bloquear_ficha(p_destino uuid)
returns void language plpgsql security definer set search_path = '' as $fn$
declare f uuid := midi_privado.ficha_conecta(); v_a uuid; v_b uuid;
begin
  if f is null or p_destino is null or p_destino = f
      or not exists (select 1 from public.fichas where id = p_destino) then
    raise exception using errcode = '42501', message = 'No se pudo bloquear este perfil.';
  end if;
  v_a := least(f, p_destino); v_b := greatest(f, p_destino);
  perform pg_advisory_xact_lock(hashtextextended(v_a::text || v_b::text, 0));
  insert into midi_privado.matching_bloqueos (origen, destino) values (f, p_destino) on conflict do nothing;
  delete from midi_privado.matching_pares where matching_pares.a = v_a and matching_pares.b = v_b;
  delete from midi_privado.seguimientos where (origen = f and destino = p_destino) or (origen = p_destino and destino = f);
end;
$fn$;

create or replace function public.mi_muro()
returns jsonb language sql stable security definer set search_path = '' as $fn$
  select case
    when auth.uid() is null then jsonb_build_object('puede', false, 'motivo', 'sin_sesion')
    when midi_privado.es_administrador() then jsonb_build_object('puede', false, 'motivo', 'gestion', 'modera', midi_privado.puede_moderar())
    when not midi_privado.publicacion_habilitada(auth.uid()) then jsonb_build_object('puede', false, 'motivo', 'restringida')
    else coalesce((
      select jsonb_build_object('puede', true, 'ficha', p.id, 'nombre', p.nombre, 'foto_ruta', p.foto_ruta,
        'categoria', p.categoria, 'localidad', p.localidad, 'correo_publico', p.correo_publico, 'basica', p.basica)
      from public.fichas f join public.fichas_publicadas p on p.id = f.id where f.titular = auth.uid()
    ), jsonb_build_object('puede', false, 'motivo', 'sin_ficha')) end;
$fn$;

create or replace function public.perfil_social(p_ficha uuid)
returns jsonb language sql stable security definer set search_path = '' as $fn$
  select jsonb_build_object(
    'id', p.id, 'nombre', p.nombre, 'categoria', p.categoria, 'localidad', p.localidad,
    'tipo_perfil', p.tipo_perfil, 'foto_ruta', p.foto_ruta, 'basica', p.basica,
    'descripcion', case when p.basica then null else p.descripcion end,
    -- Solo el correo público de la ficha. Nunca auth.users.email.
    'correo_publico', p.correo_publico,
    'es_mio', p.id = midi_privado.ficha_conecta(),
    'lo_sigo', exists (select 1 from midi_privado.seguimientos s where s.origen = midi_privado.ficha_conecta() and s.destino = p.id),
    'seguidores', (select count(*) from midi_privado.seguimientos s join public.fichas_publicadas o on o.id = s.origen
      where s.destino = p.id and midi_privado.sin_bloqueo(s.origen, s.destino)),
    'publicaciones', (select count(*) from midi_privado.publicaciones m where m.ficha = p.id
      and (midi_privado.publicacion_visible(m.ficha, m.imagen_ruta) or m.autor = auth.uid() or midi_privado.puede_moderar())))
  from public.fichas_publicadas p where p.id = p_ficha and midi_privado.perfil_red_visible(p.id);
$fn$;

-- Cursor compuesto: dos publicaciones con la misma hora tampoco se pierden al paginar.
-- El filtro Siguiendo se aplica ANTES del límite, no en el navegador.
create function public.muro_red(p_antes timestamptz default null, p_ultimo uuid default null,
  p_ficha uuid default null, p_siguiendo boolean default false, p_limite integer default 20)
returns jsonb language sql stable security definer set search_path = '' as $fn$
  select coalesce(jsonb_agg(fila order by creada desc, id desc), '[]'::jsonb) from (
    select m.id, m.creada, jsonb_build_object(
      'id', m.id, 'ficha', m.ficha, 'texto', m.texto, 'imagen_ruta', m.imagen_ruta, 'video_url', m.video_url, 'creada', m.creada,
      'nombre', f.nombre, 'categoria', f.categoria, 'localidad', f.localidad, 'foto_ruta', f.foto_ruta, 'basica', f.basica,
      'megusta', (select count(*) from midi_privado.publicacion_megusta g where g.publicacion = m.id),
      'me_gusta', exists (select 1 from midi_privado.publicacion_megusta g where g.publicacion = m.id and g.usuario = auth.uid()),
      'lo_sigo', exists (select 1 from midi_privado.seguimientos s where s.origen = midi_privado.ficha_conecta() and s.destino = f.id),
      'mia', coalesce(m.autor = auth.uid(), false), 'pendiente', not midi_privado.publicacion_visible(m.ficha, m.imagen_ruta)
    ) as fila
    from midi_privado.publicaciones m join public.fichas_publicadas f on f.id = m.ficha
    where (p_antes is null or m.creada < p_antes or (m.creada = p_antes and m.id < p_ultimo))
      and (p_ficha is null or m.ficha = p_ficha)
      and midi_privado.perfil_red_visible(f.id)
      and (not coalesce(p_siguiendo, false) or exists (
        select 1 from midi_privado.seguimientos s where s.origen = midi_privado.ficha_conecta() and s.destino = f.id))
      and (midi_privado.publicacion_visible(m.ficha, m.imagen_ruta) or m.autor = auth.uid() or midi_privado.puede_moderar())
    order by m.creada desc, m.id desc limit least(greatest(coalesce(p_limite, 20), 1), 60)
  ) filas;
$fn$;
revoke all on function public.muro_red(timestamptz, uuid, uuid, boolean, integer) from public, anon, authenticated;
grant execute on function public.muro_red(timestamptz, uuid, uuid, boolean, integer) to anon, authenticated;

-- Compatibilidad con enlaces/clientes antiguos: se conservan las protecciones nuevas.
create or replace function public.muro(p_antes timestamptz default null, p_ficha uuid default null, p_limite integer default 20)
returns jsonb language sql stable security definer set search_path = '' as $fn$
  select public.muro_red(p_antes, null, p_ficha, false, p_limite);
$fn$;

create or replace function public.alternar_megusta(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare u uuid := auth.uid(); fila midi_privado.publicaciones; quedo boolean;
begin
  if u is null or midi_privado.ficha_conecta() is null or midi_privado.es_administrador() or not midi_privado.publicacion_habilitada(u) then
    raise exception using errcode = '42501', message = 'Ingresá con una cuenta de la comunidad para marcar me gusta.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(u::text || p_id::text, 1));
  select * into fila from midi_privado.publicaciones where id = p_id;
  if not found or not midi_privado.perfil_red_visible(fila.ficha)
      or not midi_privado.publicacion_visible(fila.ficha, fila.imagen_ruta) then
    raise exception using errcode = '42501', message = 'Esta publicación ya no está disponible.';
  end if;
  delete from midi_privado.publicacion_megusta where publicacion = p_id and usuario = u;
  if found then quedo := false;
  else
    perform midi_privado.consumir_limite_imagen('megusta:' || u::text, date_trunc('hour', now()), 200);
    insert into midi_privado.publicacion_megusta (publicacion, usuario) values (p_id, u); quedo := true;
  end if;
  return jsonb_build_object('me_gusta', quedo, 'megusta', (select count(*) from midi_privado.publicacion_megusta where publicacion = p_id));
end;
$fn$;

-- Retiro de acciones del slider y del manifiesto. No se borran sus datos históricos.
revoke all on function public.configurar_matching(boolean), public.feed_matching(text, text, text),
  public.deslizar_ficha(uuid, boolean), public.mis_matches(), public.reiniciar_descartados(),
  public.contexto_conecta(), public.guardar_manifiesto(integer, jsonb) from public, anon, authenticated;
revoke all on public.manifiesto from anon, authenticated;

-- Se reutiliza el resumen existente de publicaciones; los indicadores de matching
-- se reemplazan por seguimientos. La función histórica queda solo en el esquema privado.
alter function public.metricas_comunidad(integer) set schema midi_privado;
alter function midi_privado.metricas_comunidad(integer) rename to metricas_comunidad_20261217;
revoke all on function midi_privado.metricas_comunidad_20261217(integer) from public, anon, authenticated;
create function public.metricas_comunidad(p_dias integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
declare base jsonb; dias integer := least(greatest(coalesce(p_dias, 30), 7), 365); desde timestamptz;
begin
  if not midi_privado.puede_moderar() then
    raise exception using errcode = '42501', message = 'Ingresá a Gestión con segundo factor.';
  end if;
  desde := date_trunc('day', now()) - make_interval(days => dias - 1);
  base := midi_privado.metricas_comunidad_20261217(dias);
  return (base - 'conecta') || jsonb_build_object(
    'red', jsonb_build_object(
      'perfiles', (select count(*) from public.fichas_publicadas),
      'seguimientos', (select count(*) from midi_privado.seguimientos),
      'nuevos', (select count(*) from midi_privado.seguimientos where creada >= desde),
      'reportes', (select count(*) from public.matching_reportes where creada >= desde),
      'bloqueos', (select count(*) from midi_privado.matching_bloqueos)),
    'semanas', (select coalesce(jsonb_agg((w - 'decisiones' - 'conexiones') || jsonb_build_object('seguimientos',
        (select count(*) from midi_privado.seguimientos s where s.creada >= (w ->> 'semana')::date
          and s.creada < (w ->> 'semana')::date + interval '7 days')) order by w ->> 'semana'), '[]'::jsonb)
      from jsonb_array_elements(base -> 'semanas') w));
end;
$fn$;
revoke all on function public.metricas_comunidad(integer) from public, anon, authenticated;
grant execute on function public.metricas_comunidad(integer) to authenticated;

notify pgrst, 'reload schema';
commit;
