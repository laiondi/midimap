-- Estadísticas de Conecta y del Feed en Gestión.
-- Casi todo sale de lo que ya se guarda para que funcionen. Se suman tres contadores anónimos:
-- visitas al Feed, clics desde el Feed hacia una ficha y publicaciones borradas por Gestión.

begin;

alter table midi_privado.metricas drop constraint metricas_evento_check;
alter table midi_privado.metricas add constraint metricas_evento_check
  check (evento in ('visita', 'ficha_vista', 'contacto', 'feed_visita', 'feed_a_ficha', 'feed_borrada'));

create or replace function public.registrar_metrica(p_evento text, p_ficha uuid default null)
returns void language plpgsql security definer set search_path = ''
as $fn$
declare
  v_ficha uuid := case when p_evento in ('visita', 'feed_visita') then null else p_ficha end;
begin
  if p_evento not in ('visita', 'ficha_vista', 'contacto', 'feed_visita', 'feed_a_ficha') then return; end if;
  if p_evento not in ('visita', 'feed_visita') and (v_ficha is null
      or not exists (select 1 from public.fichas_publicadas where id = v_ficha)
      -- No cuentan las visitas de la propia persona a su ficha.
      or exists (select 1 from public.fichas where id = v_ficha and titular = auth.uid())) then
    return;
  end if;
  -- Tampoco cuenta lo que hace Gestión.
  if auth.uid() is not null and midi_privado.es_administrador() then return; end if;
  if not midi_privado.permitir_metrica() then return; end if;
  insert into midi_privado.metricas (evento, ficha, cantidad) values (p_evento, v_ficha, 1)
  on conflict (dia, evento, coalesce(ficha, '00000000-0000-0000-0000-000000000000'::uuid))
  do update set cantidad = metricas.cantidad + 1;
end;
$fn$;

-- Igual que antes, y cuenta cuando la borra Gestión (no quien la publicó).
create or replace function public.borrar_publicacion(p_id uuid)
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
  if fila.autor is distinct from auth.uid() then
    insert into midi_privado.metricas (evento, cantidad) values ('feed_borrada', 1)
    on conflict (dia, evento, coalesce(ficha, '00000000-0000-0000-0000-000000000000'::uuid))
    do update set cantidad = metricas.cantidad + 1;
  end if;
  return jsonb_build_object('imagen_ruta', fila.imagen_ruta);
end;
$fn$;

-- Resumen de Conecta y del Feed para Gestión (con segundo factor).
create function public.metricas_comunidad(p_dias integer default 30)
returns jsonb language plpgsql stable security definer set search_path = ''
as $fn$
declare
  dias integer := least(greatest(coalesce(p_dias, 30), 7), 365);
  desde timestamptz := date_trunc('day', now()) - make_interval(days => dias - 1);
  semanas jsonb;
begin
  if not midi_privado.puede_moderar() then
    raise exception using errcode = '42501', message = 'Ingresá a Gestión con segundo factor.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'semana', s.semana::date,
      'decisiones', (select count(*) from midi_privado.matching_decisiones d where d.creada >= s.semana and d.creada < s.semana + interval '7 days'),
      'conexiones', (select count(*) from midi_privado.matching_pares m where m.creada >= s.semana and m.creada < s.semana + interval '7 days'),
      'publicaciones', (select count(*) from midi_privado.publicaciones p where p.creada >= s.semana and p.creada < s.semana + interval '7 days'),
      'megusta', (select count(*) from midi_privado.publicacion_megusta g where g.creada >= s.semana and g.creada < s.semana + interval '7 days'),
      'visitas_feed', (select coalesce(sum(cantidad), 0) from midi_privado.metricas x where x.evento = 'feed_visita' and x.dia >= s.semana::date and x.dia < (s.semana + interval '7 days')::date)
    ) order by s.semana), '[]'::jsonb)
  into semanas
  from generate_series(date_trunc('week', desde), date_trunc('week', now()), interval '7 days') as s(semana);

  return jsonb_build_object(
    'dias', dias,
    'semanas', semanas,
    'conecta', jsonb_build_object(
      'activos', (select count(*) from public.matching_preferencias where activa),
      'decisiones', (select count(*) from midi_privado.matching_decisiones where creada >= desde),
      'interes', (select count(*) from midi_privado.matching_decisiones where creada >= desde and interes),
      'conexiones', (select count(*) from midi_privado.matching_pares where creada >= desde),
      'reportes', (select count(*) from public.matching_reportes where creada >= desde),
      'bloqueos', (select count(*) from midi_privado.matching_bloqueos)),
    'feed', jsonb_build_object(
      'publicaciones', (select count(*) from midi_privado.publicaciones where creada >= desde),
      'autores', (select count(distinct ficha) from midi_privado.publicaciones where creada >= desde),
      'con_imagen', (select count(*) from midi_privado.publicaciones where creada >= desde and imagen_ruta is not null),
      'megusta', (select count(*) from midi_privado.publicacion_megusta where creada >= desde),
      'visitas', (select coalesce(sum(cantidad), 0) from midi_privado.metricas where evento = 'feed_visita' and dia >= desde::date),
      'clics_ficha', (select coalesce(sum(cantidad), 0) from midi_privado.metricas where evento = 'feed_a_ficha' and dia >= desde::date),
      'reportes', (select count(*) from midi_privado.reportes_contenido where creada >= desde and motivo like 'Publicación del muro:%'),
      'borradas', (select coalesce(sum(cantidad), 0) from midi_privado.metricas where evento = 'feed_borrada' and dia >= desde::date),
      'destacadas', coalesce((
        select jsonb_agg(jsonb_build_object('nombre', t.nombre, 'texto', t.texto, 'megusta', t.megusta) order by t.megusta desc, t.creada desc)
        from (
          select f.nombre, left(p.texto, 120) as texto, p.creada,
            (select count(*) from midi_privado.publicacion_megusta g where g.publicacion = p.id) as megusta
          from midi_privado.publicaciones p join public.fichas_publicadas f on f.id = p.ficha
          where p.creada >= desde
          order by 4 desc, p.creada desc limit 5
        ) t where t.megusta > 0), '[]'::jsonb))
  );
end;
$fn$;

revoke all on function public.metricas_comunidad(integer) from public, anon, authenticated;
grant execute on function public.metricas_comunidad(integer) to authenticated;

commit;
