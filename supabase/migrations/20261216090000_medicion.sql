-- Medición anónima del mapa.
--
-- Medición: se cuentan por día las visitas, las fichas abiertas, los contactos y lo que se busca.
-- No se guarda quién lo hizo: ni cuenta, ni dirección IP, ni nada que identifique a la persona.
-- Las búsquedas que parecen datos personales (correos, teléfonos, enlaces) no se guardan.

begin;

-- ===== Medición =====

create table midi_privado.metricas (
  dia date not null default current_date,
  evento text not null check (evento in ('visita', 'ficha_vista', 'contacto')),
  ficha uuid references public.fichas(id) on delete cascade,
  cantidad integer not null default 0
);
create unique index metricas_por_dia on midi_privado.metricas
  (dia, evento, coalesce(ficha, '00000000-0000-0000-0000-000000000000'::uuid));

create table midi_privado.busquedas (
  dia date not null default current_date,
  termino text not null check (char_length(termino) between 3 and 60),
  cantidad integer not null default 0,
  sin_resultados integer not null default 0,
  primary key (dia, termino)
);

alter table midi_privado.metricas enable row level security;
alter table midi_privado.busquedas enable row level security;
revoke all on midi_privado.metricas, midi_privado.busquedas from public, anon, authenticated;

-- Límite para que nadie infle los números: hasta 300 registros por hora desde una misma conexión
-- y 20.000 por hora en total. La conexión se guarda solo como un código irreversible que cambia
-- cada día, y se usa únicamente para este límite.
create function midi_privado.permitir_metrica()
returns boolean language plpgsql security definer set search_path = ''
as $fn$
declare
  encabezados json := nullif(current_setting('request.headers', true), '')::json;
  origen text := split_part(coalesce(encabezados ->> 'cf-connecting-ip', encabezados ->> 'x-forwarded-for', ''), ',', 1);
  hora timestamptz := date_trunc('hour', now());
begin
  insert into midi_privado.limites_imagenes values ('metricas-global', hora, 1)
  on conflict (clave, ventana) do update set cantidad = limites_imagenes.cantidad + 1
  where limites_imagenes.cantidad < 20000;
  if not found then return false; end if;
  insert into midi_privado.limites_imagenes values ('metricas:' || md5(origen || current_date::text), hora, 1)
  on conflict (clave, ventana) do update set cantidad = limites_imagenes.cantidad + 1
  where limites_imagenes.cantidad < 300;
  return found;
end;
$fn$;
revoke all on function midi_privado.permitir_metrica() from public, anon, authenticated;

create function public.registrar_metrica(p_evento text, p_ficha uuid default null)
returns void language plpgsql security definer set search_path = ''
as $fn$
declare
  v_ficha uuid := case when p_evento = 'visita' then null else p_ficha end;
begin
  if p_evento not in ('visita', 'ficha_vista', 'contacto') then return; end if;
  if p_evento <> 'visita' and (v_ficha is null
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

create function public.registrar_busqueda(p_termino text, p_resultados integer)
returns void language plpgsql security definer set search_path = ''
as $fn$
declare
  t text := lower(regexp_replace(btrim(coalesce(p_termino, '')), '\s+', ' ', 'g'));
begin
  if char_length(t) < 3 or char_length(t) > 60 then return; end if;
  -- Lo que parece un dato personal no se guarda.
  if t ~ '@' or t ~ '[0-9]{6,}' or t ~ '(https?:|www\.)' then return; end if;
  if auth.uid() is not null and midi_privado.es_administrador() then return; end if;
  if not midi_privado.permitir_metrica() then return; end if;
  insert into midi_privado.busquedas (termino, cantidad, sin_resultados)
  values (t, 1, case when coalesce(p_resultados, 0) = 0 then 1 else 0 end)
  on conflict (dia, termino) do update set
    cantidad = busquedas.cantidad + 1,
    sin_resultados = busquedas.sin_resultados + case when coalesce(p_resultados, 0) = 0 then 1 else 0 end;
end;
$fn$;

-- Resumen para Gestión (con segundo factor).
create function public.metricas_resumen(p_dias integer default 30)
returns jsonb language plpgsql stable security definer set search_path = ''
as $fn$
declare
  dias integer := least(greatest(coalesce(p_dias, 30), 1), 365);
  desde date := current_date - (dias - 1);
begin
  if not midi_privado.puede_moderar() then
    raise exception using errcode = '42501', message = 'Ingresá a Gestión con segundo factor.';
  end if;
  return jsonb_build_object(
    'dias', dias,
    'por_dia', coalesce((
      select jsonb_agg(jsonb_build_object('dia', d.dia::date, 'visitas', coalesce(v.visitas, 0),
               'vistas', coalesce(v.vistas, 0), 'contactos', coalesce(v.contactos, 0)) order by d.dia)
      from generate_series(desde, current_date, interval '1 day') as d(dia)
      left join (
        select dia,
          sum(cantidad) filter (where evento = 'visita') as visitas,
          sum(cantidad) filter (where evento = 'ficha_vista') as vistas,
          sum(cantidad) filter (where evento = 'contacto') as contactos
        from midi_privado.metricas where dia >= desde group by dia
      ) v on v.dia = d.dia::date), '[]'::jsonb),
    'totales', jsonb_build_object(
      'visitas', (select coalesce(sum(cantidad), 0) from midi_privado.metricas where dia >= desde and evento = 'visita'),
      'vistas', (select coalesce(sum(cantidad), 0) from midi_privado.metricas where dia >= desde and evento = 'ficha_vista'),
      'contactos', (select coalesce(sum(cantidad), 0) from midi_privado.metricas where dia >= desde and evento = 'contacto'),
      'solicitudes', (select count(*) from midi_privado.actividad where evento = 'enviada' and fecha >= desde),
      'aprobadas', (select count(*) from midi_privado.actividad where evento = 'publicada' and fecha >= desde),
      'publicadas', (select count(*) from public.fichas_publicadas)),
    'fichas', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.ficha, 'nombre', p.nombre, 'vistas', x.vistas, 'contactos', x.contactos)
               order by x.vistas desc, x.contactos desc)
      from (
        select ficha,
          sum(cantidad) filter (where evento = 'ficha_vista') as vistas,
          coalesce(sum(cantidad) filter (where evento = 'contacto'), 0) as contactos
        from midi_privado.metricas where dia >= desde and ficha is not null
        group by ficha order by 2 desc nulls last limit 10
      ) x join public.fichas_publicadas p on p.id = x.ficha), '[]'::jsonb),
    'busquedas', coalesce((
      select jsonb_agg(jsonb_build_object('termino', termino, 'cantidad', cantidad, 'sin_resultados', sin_resultados)
               order by cantidad desc)
      from (select termino, sum(cantidad) as cantidad, sum(sin_resultados) as sin_resultados
            from midi_privado.busquedas where dia >= desde group by termino
            order by 2 desc limit 15) b), '[]'::jsonb),
    'sin_resultados', coalesce((
      select jsonb_agg(jsonb_build_object('termino', termino, 'cantidad', sin_resultados) order by sin_resultados desc)
      from (select termino, sum(sin_resultados) as sin_resultados
            from midi_privado.busquedas where dia >= desde group by termino
            having sum(sin_resultados) > 0 order by 2 desc limit 15) s), '[]'::jsonb)
  );
end;
$fn$;

-- Números de la propia ficha, para mostrarlos en Mi ficha.
create function public.mis_metricas()
returns jsonb language sql stable security definer set search_path = ''
as $fn$
  select jsonb_build_object(
    'vistas', coalesce(sum(m.cantidad) filter (where m.evento = 'ficha_vista'), 0),
    'contactos', coalesce(sum(m.cantidad) filter (where m.evento = 'contacto'), 0))
  from public.fichas f
  left join midi_privado.metricas m on m.ficha = f.id and m.dia >= current_date - 29
  where f.titular = auth.uid();
$fn$;

revoke all on function public.registrar_metrica(text, uuid), public.registrar_busqueda(text, integer),
  public.metricas_resumen(integer), public.mis_metricas() from public, anon, authenticated;
grant execute on function public.registrar_metrica(text, uuid), public.registrar_busqueda(text, integer) to anon, authenticated;
grant execute on function public.metricas_resumen(integer), public.mis_metricas() to authenticated;

commit;
