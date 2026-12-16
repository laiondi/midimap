-- Estadísticas: solicitudes y aprobaciones cuentan fichas distintas que todavía existen.
-- Antes contaban cada envío y cada aprobación, incluidas las fichas de prueba ya eliminadas
-- y las ediciones que se vuelven a revisar.

begin;

create or replace function public.metricas_resumen(p_dias integer default 30)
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
      'solicitudes', (select count(distinct a.ficha) from midi_privado.actividad a
        join public.fichas f on f.id = a.ficha where a.evento = 'enviada' and a.fecha >= desde),
      'aprobadas', (select count(distinct a.ficha) from midi_privado.actividad a
        join public.fichas f on f.id = a.ficha where a.evento = 'publicada' and a.fecha >= desde),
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

revoke all on function public.metricas_resumen(integer) from public, anon, authenticated;
grant execute on function public.metricas_resumen(integer) to authenticated;

commit;
