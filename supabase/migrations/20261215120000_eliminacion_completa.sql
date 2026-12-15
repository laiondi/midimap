-- Eliminación completa de fichas: la función del servidor "eliminar-ficha" borra también
-- los archivos y, si la elimina el titular, su cuenta de ingreso.
-- Esta función le permite comprobar si quien llama es Gestión con segundo factor.

begin;

create function public.soy_moderador()
returns boolean language sql stable security definer set search_path = ''
as $fn$
  select midi_privado.puede_moderar();
$fn$;

revoke all on function public.soy_moderador() from public, anon, authenticated;
grant execute on function public.soy_moderador() to authenticated;

commit;
