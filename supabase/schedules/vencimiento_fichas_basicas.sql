-- Ejecutar una vez después de la migración y del despliegue de limpiar-fichas-basicas.
-- El Cron retira las fichas incluso si falta configurar la limpieza de Storage.
-- Antes de la limpieza de archivos, cargar en Vault:
--   midi_supabase_url: URL HTTPS del proyecto
--   midi_cron_secret: clave SECRET del proyecto llamada default (sb_secret_...).
begin;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create or replace function midi_privado.mantener_fichas_basicas() returns void
language plpgsql security definer set search_path = '' as $fn$
declare
  proyecto text;
  clave text;
begin
  perform public.vencer_fichas_basicas();
  if not exists (select 1 from midi_privado.archivos_basicas_vencidas
      where disponible <= now() and (tomada_hasta is null or tomada_hasta <= now())) then
    return;
  end if;
  begin
    select decrypted_secret into proyecto from vault.decrypted_secrets where name = 'midi_supabase_url';
    select decrypted_secret into clave from vault.decrypted_secrets where name = 'midi_cron_secret';
    if proyecto is null or proyecto !~ '^https://[a-z0-9-]+\.supabase\.co/?$'
       or clave is null or clave !~ '^sb_secret_' then
      raise warning 'La ficha se retiró; configurar midi_supabase_url y midi_cron_secret en Vault para limpiar sus archivos.';
      return;
    end if;
    perform net.http_post(
      url := rtrim(proyecto, '/') || '/functions/v1/limpiar-fichas-basicas',
      headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', clave),
      body := '{}'::jsonb, timeout_milliseconds := 60000
    );
  exception when others then
    -- Una caída de Storage/Vault/pg_net no revierte el retiro de las fichas.
    raise warning 'No se pudo programar la limpieza de archivos. La cola se reintentará en la próxima pasada.';
  end;
end;
$fn$;
revoke all on function midi_privado.mantener_fichas_basicas() from public, anon, authenticated;

select cron.schedule('midi-vencer-fichas-basicas', '*/5 * * * *', 'select midi_privado.mantener_fichas_basicas();');
commit;
