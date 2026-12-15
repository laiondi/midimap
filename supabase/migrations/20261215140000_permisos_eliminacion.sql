-- Permisos que necesita la función "eliminar-ficha" (se puede correr más de una vez).
-- 1. Consultar si una cuenta es de Gestión (por si la migración anterior no se corrió).
-- 2. Leer de quién es cada ficha: el servidor no tenía permiso de lectura sobre la tabla,
--    por eso no podía reconocer la ficha de la cuenta y no la borraba.

begin;

create or replace function public.es_administrador(p_usuario uuid)
returns boolean language sql stable security definer set search_path = ''
as $fn$
  select exists (select 1 from midi_privado.administradores where usuario = p_usuario);
$fn$;

revoke all on function public.es_administrador(uuid) from public, anon, authenticated;
grant execute on function public.es_administrador(uuid) to service_role;

grant select on public.fichas to service_role;

commit;
