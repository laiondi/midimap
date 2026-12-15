-- La función "eliminar-ficha" nunca borra la cuenta de una persona de Gestión
-- (perdería el acceso a la administración). Esta función le permite consultarlo.

begin;

create function public.es_administrador(p_usuario uuid)
returns boolean language sql stable security definer set search_path = ''
as $fn$
  select exists (select 1 from midi_privado.administradores where usuario = p_usuario);
$fn$;

revoke all on function public.es_administrador(uuid) from public, anon, authenticated;
grant execute on function public.es_administrador(uuid) to service_role;

commit;
