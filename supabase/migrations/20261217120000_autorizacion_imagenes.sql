-- La autorización del análisis de imágenes se pide una sola vez por cuenta.
-- Se guarda junto con la aceptación de la política de privacidad. Si cambian las condiciones
-- del análisis, se publica una versión nueva y se vuelve a pedir una vez.

begin;

alter table midi_privado.consentimientos drop constraint consentimientos_documento_check;
alter table midi_privado.consentimientos add constraint consentimientos_documento_check
  check (documento in ('privacidad', 'imagenes'));

create or replace function public.registrar_consentimiento(p_documento text, p_version text)
returns boolean language plpgsql security definer set search_path = ''
as $fn$
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Ingresá para aceptar la política de privacidad.';
  end if;
  -- Versiones publicadas de cada documento.
  if not ((p_documento = 'privacidad' and p_version in ('1'))
       or (p_documento = 'imagenes' and p_version in ('2026-12-01'))) then
    raise exception 'La versión no es válida. Recargá la página.';
  end if;
  insert into midi_privado.consentimientos (usuario, documento, version)
    values (auth.uid(), p_documento, p_version)
    on conflict (usuario, documento, version) do nothing;
  return true;
end;
$fn$;

-- ¿La cuenta que pregunta ya aceptó esta versión?
create function public.mi_consentimiento(p_documento text, p_version text)
returns boolean language sql stable security definer set search_path = ''
as $fn$
  select exists (select 1 from midi_privado.consentimientos
    where usuario = auth.uid() and documento = p_documento and version = p_version);
$fn$;

revoke all on function public.mi_consentimiento(text, text) from public, anon, authenticated;
grant execute on function public.mi_consentimiento(text, text) to authenticated;

commit;
