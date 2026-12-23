-- Las fichas básicas tienen 7 días para completar y enviar su ficha a revisión.
-- La espera de Gestión no consume ese plazo. Una devolución/retirada abre 7 días
-- nuevos; guardar, iniciar sesión o editar datos no lo renueva.
begin;

create table midi_privado.plazos_fichas_basicas (
  ficha uuid primary key references public.fichas(id) on delete cascade,
  vence timestamptz not null default (now() + interval '7 days')
);
create index plazos_basicas_por_vencimiento on midi_privado.plazos_fichas_basicas (vence);
alter table midi_privado.plazos_fichas_basicas enable row level security;
revoke all on midi_privado.plazos_fichas_basicas from public, anon, authenticated;

-- La cola sobrevive al borrado de la ficha. Sus archivos se retiran con Storage API,
-- nunca borrando directamente filas de storage.objects. Diez minutos de margen
-- dejan terminar subidas que ya estuvieran en curso cuando venció la ficha.
create table midi_privado.archivos_basicas_vencidas (
  ficha uuid primary key,
  disponible timestamptz not null default (now() + interval '10 minutes'),
  reclamo uuid,
  tomada_hasta timestamptz,
  intentos integer not null default 0,
  ultimo_error text
);
alter table midi_privado.archivos_basicas_vencidas enable row level security;
revoke all on midi_privado.archivos_basicas_vencidas from public, anon, authenticated;

create function midi_privado.registrar_plazo_basico() returns trigger
language plpgsql security definer set search_path = '' as $fn$
begin
  if new.basica then
    insert into midi_privado.plazos_fichas_basicas (ficha) values (new.id)
      on conflict (ficha) do nothing;
  else
    delete from midi_privado.plazos_fichas_basicas where ficha = new.id;
  end if;
  return null;
end;
$fn$;
revoke all on function midi_privado.registrar_plazo_basico() from public, anon, authenticated;
create trigger plazo_ficha_basica after insert or update of basica on public.fichas_publicadas
  for each row execute function midi_privado.registrar_plazo_basico();

-- Las fichas que ya estaban en el mapa reciben el plazo completo desde hoy.
insert into midi_privado.plazos_fichas_basicas (ficha)
  select id from public.fichas_publicadas where basica;

create function midi_privado.renovar_plazo_tras_revision() returns trigger
language plpgsql security definer set search_path = '' as $fn$
begin
  update midi_privado.plazos_fichas_basicas set vence = now() + interval '7 days'
    where ficha = new.id;
  return null;
end;
$fn$;
revoke all on function midi_privado.renovar_plazo_tras_revision() from public, anon, authenticated;
create trigger plazo_basico_devuelto after update of estado on public.fichas
  for each row when (old.estado = 'en_revision' and new.estado in ('correcciones', 'borrador', 'pausada'))
  execute function midi_privado.renovar_plazo_tras_revision();

-- El servidor comprueba el límite también al enviar: la pasada del Cron puede
-- ocurrir unos minutos después y no debe permitir esquivar un plazo ya vencido.
create function midi_privado.comprobar_plazo_basico() returns trigger
language plpgsql security definer set search_path = '' as $fn$
begin
  if old.estado <> 'en_revision' and new.estado = 'en_revision' and exists (
    select 1 from midi_privado.plazos_fichas_basicas where ficha = new.id and vence <= now()
  ) then
    raise exception 'Venció el plazo de tu ficha básica. Se retirará en la próxima limpieza; tu cuenta sigue activa.';
  end if;
  return new;
end;
$fn$;
revoke all on function midi_privado.comprobar_plazo_basico() from public, anon, authenticated;
create trigger comprobar_plazo_basico before update of estado on public.fichas
  for each row execute function midi_privado.comprobar_plazo_basico();

-- Solo el titular consulta su plazo. Las fichas completas no tienen vencimiento.
create function public.plazo_ficha_basica() returns jsonb
language sql stable security definer set search_path = '' as $fn$
  select jsonb_build_object(
    'ficha', f.id, 'vence', p.vence, 'en_revision', f.estado = 'en_revision',
    'ahora', now(),
    'eliminada', f.id is null and coalesce((
      select a.evento = 'basica_vencida' from midi_privado.actividad a
      where a.actor = auth.uid() order by a.fecha desc, a.id desc limit 1
    ), false)
  )
  from (select 1) dummy
  left join public.fichas f on f.titular = auth.uid()
  left join midi_privado.plazos_fichas_basicas p on p.ficha = f.id;
$fn$;
revoke all on function public.plazo_ficha_basica() from public, anon, authenticated;
grant execute on function public.plazo_ficha_basica() to authenticated;

-- La eliminación y el envío a revisión bloquean la misma ficha. Si alguien está
-- guardando/enviando, se salta esa fila y se vuelve a evaluar en la próxima pasada.
create function public.vencer_fichas_basicas() returns integer
language plpgsql security definer set search_path = '' as $fn$
declare
  fila record;
  cantidad integer := 0;
begin
  for fila in
    select f.id, f.titular from public.fichas f
    join midi_privado.plazos_fichas_basicas p on p.ficha = f.id
    where p.vence <= now() and f.estado <> 'en_revision'
      and not exists (select 1 from midi_privado.administradores a where a.usuario = f.titular)
    order by p.vence, f.id limit 500 for update of f skip locked
  loop
    delete from public.fichas where id = fila.id;
    insert into midi_privado.archivos_basicas_vencidas (ficha) values (fila.id)
      on conflict (ficha) do nothing;
    insert into midi_privado.actividad (ficha, actor, evento)
      values (fila.id, fila.titular, 'basica_vencida');
    cantidad := cantidad + 1;
  end loop;
  return cantidad;
end;
$fn$;
revoke all on function public.vencer_fichas_basicas() from public, anon, authenticated;
grant execute on function public.vencer_fichas_basicas() to service_role;

-- Reclamos con vencimiento para tolerar fallos y ejecuciones simultáneas del worker.
create function public.reclamar_archivos_basicas_vencidas()
returns table (ficha uuid, reclamo uuid)
language sql security definer set search_path = '' as $fn$
  with pendientes as (
    select q.ficha from midi_privado.archivos_basicas_vencidas q
    where q.disponible <= now() and (q.tomada_hasta is null or q.tomada_hasta <= now())
      and not exists (select 1 from public.fichas f where f.id = q.ficha)
    order by q.disponible, q.ficha limit 20 for update of q skip locked
  )
  update midi_privado.archivos_basicas_vencidas q
    set reclamo = gen_random_uuid(), tomada_hasta = now() + interval '10 minutes', intentos = intentos + 1
    from pendientes p where p.ficha = q.ficha
    returning q.ficha, q.reclamo;
$fn$;
revoke all on function public.reclamar_archivos_basicas_vencidas() from public, anon, authenticated;
grant execute on function public.reclamar_archivos_basicas_vencidas() to service_role;

create function public.finalizar_archivos_basica_vencida(p_ficha uuid, p_reclamo uuid, p_error text default null)
returns boolean language plpgsql security definer set search_path = '' as $fn$
begin
  -- El token impide que una ejecución vieja confirme un reclamo que ya tomó otra.
  perform 1 from midi_privado.archivos_basicas_vencidas
    where ficha = p_ficha and reclamo = p_reclamo for update;
  if not found then return false; end if;
  if p_error is not null then
    update midi_privado.archivos_basicas_vencidas
      set reclamo = null, tomada_hasta = null, disponible = now() + interval '15 minutes',
          ultimo_error = left(p_error, 300)
      where ficha = p_ficha;
    return true;
  end if;
  delete from midi_privado.imagenes_moderadas
    where bucket = 'fotos-fichas' and split_part(ruta, '/', 1) = p_ficha::text;
  delete from midi_privado.archivos_basicas_vencidas where ficha = p_ficha;
  return true;
end;
$fn$;
revoke all on function public.finalizar_archivos_basica_vencida(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.finalizar_archivos_basica_vencida(uuid, uuid, text) to service_role;

-- La versión nueva de privacidad informa el plazo; conserva consentimientos previos.
create or replace function public.registrar_consentimiento(p_documento text, p_version text)
returns boolean language plpgsql security definer set search_path = '' as $fn$
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Ingresá para aceptar la política de privacidad.';
  end if;
  if not ((p_documento = 'privacidad' and p_version in ('1', '2'))
       or (p_documento = 'imagenes' and p_version in ('2026-12-01'))) then
    raise exception 'La versión no es válida. Recargá la página.';
  end if;
  insert into midi_privado.consentimientos (usuario, documento, version)
    values (auth.uid(), p_documento, p_version) on conflict (usuario, documento, version) do nothing;
  return true;
end;
$fn$;

notify pgrst, 'reload schema';
commit;
