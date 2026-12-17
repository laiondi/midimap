-- Ficha básica: al ingresar por primera vez, la persona puede aparecer en el mapa al instante
-- con nombre, localidad y rubro. Esa ficha básica no pasa por la revisión de MiDi (el nombre lo
-- revisa antes la función "crear-ficha-basica"). Cuando completa la ficha y MiDi la aprueba,
-- deja de ser básica. Mientras sea básica no participa en Conecta, no recomienda y no publica
-- ni responde oportunidades.

begin;

alter table public.fichas_publicadas add column basica boolean not null default false;

-- Al aprobarse la ficha completa (en revisión → publicada) deja de ser básica.
create function midi_privado.completar_ficha_basica()
returns trigger language plpgsql security definer set search_path = ''
as $fn$
begin
  update public.fichas_publicadas set basica = false where id = new.id and basica;
  return null;
end;
$fn$;
create trigger ficha_basica_completada after update of estado on public.fichas
  for each row when (old.estado = 'en_revision' and new.estado = 'publicada')
  execute function midi_privado.completar_ficha_basica();

-- La ficha básica no cuenta como ficha aprobada para Conecta, oportunidades ni recomendaciones.
create or replace function midi_privado.ficha_activa() returns uuid
language sql stable security definer set search_path = '' as $fn$
  select f.id from public.fichas f join public.fichas_publicadas p on p.id = f.id
  where f.titular = auth.uid() and not p.basica and not midi_privado.es_administrador();
$fn$;

create or replace function midi_privado.mi_ficha_publicada()
returns uuid language sql stable security definer set search_path = ''
as $fn$
  select f.id
  from public.fichas f
  join public.fichas_publicadas p on p.id = f.id
  where f.titular = auth.uid() and not p.basica;
$fn$;

-- La llama solo la función del servidor, después de revisar el nombre.
create function public.crear_ficha_basica(p_usuario uuid, p_nombre text, p_localidad text, p_categoria text)
returns jsonb language plpgsql security definer set search_path = ''
as $fn$
declare
  nombre text := regexp_replace(btrim(coalesce(p_nombre, '')), '\s+', ' ', 'g');
  lugar midi_privado.localidades;
  existente uuid;
  nueva uuid;
begin
  if p_usuario is null or not exists (select 1 from auth.users where id = p_usuario) then
    raise exception using errcode = '42501', message = 'Ingresá para aparecer en el mapa.';
  end if;
  if exists (select 1 from midi_privado.administradores where usuario = p_usuario) then
    raise exception using errcode = '42501', message = 'La cuenta de Gestión no tiene ficha en el mapa.';
  end if;
  select id into existente from public.fichas where titular = p_usuario;
  if existente is not null then
    return jsonb_build_object('ficha', existente, 'creada', false);
  end if;
  if exists (select 1 from midi_privado.restricciones_publicacion where usuario = p_usuario and activa) then
    raise exception using errcode = '42501', message = 'Tu cuenta no puede publicar en el mapa. Escribí a MiDi.';
  end if;
  if char_length(nombre) < 2 or char_length(nombre) > 70 then
    raise exception 'Escribí un nombre de entre 2 y 70 caracteres.';
  end if;
  if nombre ~ '@' or nombre ~* '(https?:|www\.)' or nombre ~ '[0-9]{6,}' then
    raise exception 'El nombre no puede tener correos, enlaces ni teléfonos.';
  end if;
  select * into lugar from midi_privado.localidades where id = p_localidad;
  if not found then
    raise exception 'Elegí una localidad de Misiones.';
  end if;
  if not exists (select 1 from midi_privado.rubros where id = p_categoria) then
    raise exception 'Elegí un rubro.';
  end if;

  insert into public.fichas (titular, nombre, categoria, localidad, acepta_publicar, estado, version)
    values (p_usuario, nombre, p_categoria, p_localidad, true, 'publicada', 1)
    returning id into nueva;
  insert into public.fichas_publicadas (id, nombre, categoria, localidad, servicios, descripcion, latitud, longitud, basica)
    values (nueva, nombre, p_categoria, p_localidad, '', '', lugar.latitud, lugar.longitud, true);
  insert into midi_privado.actividad (ficha, actor, evento) values (nueva, p_usuario, 'basica');
  return jsonb_build_object('ficha', nueva, 'creada', true);
end;
$fn$;

revoke all on function public.crear_ficha_basica(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.crear_ficha_basica(uuid, text, text, text) to service_role;
revoke all on function midi_privado.completar_ficha_basica() from public, anon, authenticated;

commit;
