-- Límite diario de reportes en MiDi Conecta: hasta 5 por cuenta por día,
-- igual que los reportes de fichas del mapa. Evita que alguien mande cientos de reportes.
-- Solo reemplaza funciones; no cambia ni borra reportes existentes.

begin;

create or replace function public.reportar_ficha(p_destino uuid, p_motivo text)
returns void language plpgsql security definer set search_path = ''
as $fn$
declare
  f uuid := midi_privado.ficha_activa();
begin
  if f is null or f = p_destino or not exists (select 1 from public.fichas_publicadas where id = p_destino) then
    raise exception using errcode = '42501', message = 'El perfil no está disponible para reportar.';
  end if;
  if char_length(btrim(coalesce(p_motivo, ''))) not between 5 and 1000 then
    raise exception 'Explicá el motivo en 5 a 1000 caracteres.';
  end if;
  begin
    perform midi_privado.consumir_limite_imagen('reportes-conecta:' || auth.uid()::text, date_trunc('day', now()), 5);
  exception when raise_exception then
    raise exception 'Alcanzaste el límite de 5 reportes por día. Si es urgente, escribí a MiDi.';
  end;
  insert into public.matching_reportes (ficha, denunciante, motivo)
    values (p_destino, auth.uid(), btrim(p_motivo))
    on conflict (ficha, denunciante) do update set motivo = excluded.motivo, revisado = false, creada = now();
end;
$fn$;

-- El reporte de fichas del mapa ya tenía este límite, pero avisaba "límite de cargas".
-- Mismo funcionamiento, con un mensaje que se entiende.
create or replace function public.reportar_contenido(p_ficha uuid, p_motivo text)
returns boolean language plpgsql security definer set search_path = ''
as $fn$
begin
  if auth.uid() is null then raise exception using errcode = '42501', message = 'Ingresá para reportar contenido.'; end if;
  if char_length(btrim(coalesce(p_motivo, ''))) not between 5 and 1000 then raise exception 'Explicá el motivo en 5 a 1000 caracteres.'; end if;
  if not exists (select 1 from public.fichas_publicadas p join public.fichas f on f.id = p.id where p.id = p_ficha and f.titular <> auth.uid()) then
    raise exception 'La ficha no está disponible para reportar.';
  end if;
  begin
    perform midi_privado.consumir_limite_imagen('reportes:' || auth.uid()::text, date_trunc('day', now()), 5);
  exception when raise_exception then
    raise exception 'Alcanzaste el límite de 5 reportes por día. Si es urgente, escribí a MiDi.';
  end;
  insert into midi_privado.reportes_contenido (ficha, denunciante, motivo) values (p_ficha, auth.uid(), btrim(p_motivo))
    on conflict (ficha, denunciante) do update set motivo = excluded.motivo, revisado = false,
      version = reportes_contenido.version + 1, creada = now();
  return true;
end;
$fn$;

revoke all on function public.reportar_contenido(uuid, text) from public, anon, authenticated;
grant execute on function public.reportar_contenido(uuid, text) to authenticated;
revoke all on function public.reportar_ficha(uuid, text) from public, anon, authenticated;
grant execute on function public.reportar_ficha(uuid, text) to authenticated;

commit;
