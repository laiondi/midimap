-- Cierra tres funciones que ya no usa la web ni las funciones del servidor
-- (señaladas por el Security Advisor de Supabase):
--   calificaciones_visibles     → promedios de las estrellas anteriores (reemplazadas por recomendaciones)
--   reservar_foto               → carga de fotos anterior a la moderación (hoy: reservar_imagen_moderada)
--   reservar_imagen_patrocinio  → carga de publicidad anterior a la moderación (hoy: reservar_imagen_moderada)
-- No se borran: solo se les quita el permiso de ejecución. Para volver atrás alcanza con un "grant".

begin;

do $do$
declare
  funcion text;
begin
  foreach funcion in array array[
    'public.calificaciones_visibles(uuid[])',
    'public.reservar_foto()',
    'public.reservar_imagen_patrocinio()'
  ] loop
    if to_regprocedure(funcion) is not null then
      execute format('revoke execute on function %s from public, anon, authenticated', funcion);
    end if;
  end loop;
end;
$do$;

commit;
