-- Registro de consentimientos: qué versión de la política de privacidad aceptó cada cuenta y cuándo.
-- La web lo registra al guardar la ficha con la casilla de aceptación tildada.
-- Si la política cambia, se agrega la versión nueva a la lista de versiones válidas.

begin;

create table midi_privado.consentimientos (
  usuario uuid not null references auth.users(id) on delete cascade,
  documento text not null check (documento in ('privacidad')),
  version text not null check (char_length(version) between 1 and 20),
  aceptado timestamptz not null default now(),
  primary key (usuario, documento, version)
);

alter table midi_privado.consentimientos enable row level security;
revoke all on midi_privado.consentimientos from public, anon, authenticated;

create function public.registrar_consentimiento(p_documento text, p_version text)
returns boolean language plpgsql security definer set search_path = ''
as $fn$
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Ingresá para aceptar la política de privacidad.';
  end if;
  -- Versiones publicadas de cada documento.
  if not (p_documento = 'privacidad' and p_version in ('1')) then
    raise exception 'La versión de la política no es válida. Recargá la página.';
  end if;
  insert into midi_privado.consentimientos (usuario, documento, version)
    values (auth.uid(), p_documento, p_version)
    on conflict (usuario, documento, version) do nothing;
  return true;
end;
$fn$;

-- Consulta para Gestión: últimos consentimientos registrados (requiere segundo factor).
create function public.consentimientos_registrados(p_usuario uuid default null)
returns table (usuario uuid, documento text, version text, aceptado timestamptz)
language plpgsql security definer set search_path = ''
as $fn$
begin
  if not midi_privado.puede_moderar() then
    raise exception using errcode = '42501', message = 'Ingresá a Gestión con segundo factor.';
  end if;
  return query select c.usuario, c.documento, c.version, c.aceptado
    from midi_privado.consentimientos c
    where p_usuario is null or c.usuario = p_usuario
    order by c.aceptado desc limit 500;
end;
$fn$;

revoke all on function public.registrar_consentimiento(text, text), public.consentimientos_registrados(uuid)
  from public, anon, authenticated;
grant execute on function public.registrar_consentimiento(text, text), public.consentimientos_registrados(uuid)
  to authenticated;

commit;
