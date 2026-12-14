-- Recomendaciones entre fichas publicadas. Reemplazan la calificación con estrellas.
--
-- Solo puede recomendar una cuenta que tiene su propia ficha aprobada y publicada en el mapa,
-- y la recomendación se muestra con el nombre de esa ficha. Así cada recomendación pasa por
-- la aprobación de Gestión y queda firmada: crear correos nuevos no sirve para inflar un perfil.
--
-- Las calificaciones con estrellas anteriores quedan guardadas en midi_privado.resenas,
-- pero ya no se pueden cargar nuevas.

begin;

create table midi_privado.recomendaciones (
  ficha uuid not null references public.fichas(id) on delete cascade,
  recomendante uuid not null references public.fichas(id) on delete cascade,
  creada timestamptz not null default now(),
  primary key (ficha, recomendante),
  constraint recomendaciones_no_propia check (ficha <> recomendante)
);

create index recomendaciones_por_recomendante on midi_privado.recomendaciones (recomendante);

revoke all on midi_privado.recomendaciones from public, anon, authenticated;

-- Ficha publicada de la cuenta que inició sesión (cada cuenta tiene una sola ficha).
create function midi_privado.mi_ficha_publicada()
returns uuid language sql stable security definer set search_path = ''
as $fn$
  select f.id
  from public.fichas f
  join public.fichas_publicadas p on p.id = f.id
  where f.titular = auth.uid();
$fn$;

create function public.recomendar_ficha(p_ficha uuid)
returns void language plpgsql security definer set search_path = ''
as $fn$
declare
  mi_ficha uuid;
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Ingresá para recomendar.';
  end if;
  mi_ficha := midi_privado.mi_ficha_publicada();
  if mi_ficha is null then
    raise exception using errcode = '42501',
      message = 'Para recomendar necesitás tener tu ficha aprobada y publicada en el mapa.';
  end if;
  if mi_ficha = p_ficha then
    raise exception 'No podés recomendar tu propia ficha.';
  end if;
  if not exists (select 1 from public.fichas_publicadas where id = p_ficha) then
    raise exception 'Esta ficha no está publicada.';
  end if;

  insert into midi_privado.recomendaciones (ficha, recomendante)
    values (p_ficha, mi_ficha)
    on conflict (ficha, recomendante) do nothing;
  if not found then
    raise exception 'Ya recomendaste esta ficha.';
  end if;
end;
$fn$;

-- Retira la recomendación propia. Funciona aunque la ficha propia esté pausada.
create function public.retirar_recomendacion(p_ficha uuid)
returns void language plpgsql security definer set search_path = ''
as $fn$
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Ingresá para administrar tus recomendaciones.';
  end if;
  delete from midi_privado.recomendaciones r
    using public.fichas f
    where f.id = r.recomendante and f.titular = auth.uid() and r.ficha = p_ficha;
end;
$fn$;

-- Gestión puede quitar una recomendación puntual (requiere segundo factor).
create function public.eliminar_recomendacion(p_ficha uuid, p_recomendante uuid)
returns void language plpgsql security definer set search_path = ''
as $fn$
begin
  if not midi_privado.puede_moderar() then
    raise exception using errcode = '42501',
      message = 'Quitar recomendaciones requiere un administrador con segundo factor.';
  end if;
  delete from midi_privado.recomendaciones
    where ficha = p_ficha and recomendante = p_recomendante;
end;
$fn$;

-- Recomendaciones visibles: solo entre fichas publicadas, de la más reciente a la más antigua.
create function public.recomendaciones_visibles(p_fichas uuid[])
returns table (ficha uuid, cantidad integer, recomendantes jsonb)
language sql stable security definer set search_path = ''
as $fn$
  select r.ficha,
    count(*)::integer,
    jsonb_agg(jsonb_build_object('id', q.id, 'nombre', q.nombre) order by r.creada desc, q.id)
  from midi_privado.recomendaciones r
  join public.fichas_publicadas f on f.id = r.ficha
  join public.fichas_publicadas q on q.id = r.recomendante
  where r.ficha = any(p_fichas)
  group by r.ficha;
$fn$;

-- Estado de la cuenta: su ficha publicada (si tiene) y las fichas que ya recomendó.
create function public.mis_recomendaciones()
returns jsonb language sql stable security definer set search_path = ''
as $fn$
  select jsonb_build_object(
    'mi_ficha', midi_privado.mi_ficha_publicada(),
    'recomendadas', coalesce((
      select jsonb_agg(r.ficha)
      from midi_privado.recomendaciones r
      join public.fichas f on f.id = r.recomendante
      where f.titular = auth.uid()
    ), '[]'::jsonb)
  );
$fn$;

revoke all on function midi_privado.mi_ficha_publicada(), public.recomendar_ficha(uuid),
  public.retirar_recomendacion(uuid), public.eliminar_recomendacion(uuid, uuid),
  public.recomendaciones_visibles(uuid[]), public.mis_recomendaciones()
  from public, anon, authenticated;

grant execute on function public.recomendar_ficha(uuid), public.retirar_recomendacion(uuid),
  public.eliminar_recomendacion(uuid, uuid), public.mis_recomendaciones() to authenticated;
grant execute on function public.recomendaciones_visibles(uuid[]) to anon, authenticated;

-- No se cargan más calificaciones con estrellas. Los datos anteriores se conservan.
do $do$
begin
  if to_regprocedure('public.calificar_ficha(uuid, integer, boolean)') is not null then
    revoke execute on function public.calificar_ficha(uuid, integer, boolean) from public, anon, authenticated;
  end if;
end;
$do$;

commit;
