-- Publicidad elegida por Gestión: conserva autenticación, segundo factor,
-- validación de archivos, almacenamiento privado y auditoría; no requiere IA.
-- Fotos de fichas y publicaciones conservan consentimiento y análisis obligatorio.
begin;

create or replace function public.reservar_imagen_moderada(p_destino text, p_tipo text, p_consentimiento text)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare
  u uuid := auth.uid(); f uuid; r midi_privado.imagenes_moderadas; b text; ext text; consentimiento text;
begin
  if u is null or not midi_privado.publicacion_habilitada(u) then
    raise exception using errcode = '42501', message = 'Esta cuenta no tiene habilitada la carga de imágenes.';
  end if;
  if p_destino = 'patrocinio' then
    if not midi_privado.puede_moderar() then
      raise exception using errcode = '42501', message = 'La publicidad requiere Gestión con segundo factor.';
    end if;
    b := 'fotos-patrocinios'; consentimiento := 'gestion-directa-2026-12-30';
  else
    if p_consentimiento is distinct from 'imagenes-2026-12-01' then
      raise exception 'Aceptá el análisis de imágenes antes de subir archivos.';
    end if;
    consentimiento := p_consentimiento;
    if p_destino = 'ficha' and not midi_privado.es_administrador() then
      select id into f from public.fichas where titular = u and estado <> 'en_revision';
      if f is null then raise exception 'Guardá un borrador editable antes de subir una foto.'; end if;
    elsif p_destino = 'muro' and not midi_privado.es_administrador() then
      select fi.id into f from public.fichas fi join public.fichas_publicadas p on p.id = fi.id where fi.titular = u;
      if f is null then raise exception using errcode = '42501', message = 'Para publicar necesitás aparecer en el mapa.'; end if;
    else
      raise exception using errcode = '42501', message = 'Esta cuenta no puede cargar imágenes en ese destino.';
    end if;
    b := 'fotos-fichas';
  end if;
  if p_tipo = 'image/jpeg' then ext := '.jpg';
  elsif p_tipo = 'image/png' and b = 'fotos-patrocinios' then ext := '.png';
  else raise exception 'Formato de imagen no permitido.'; end if;
  perform midi_privado.consumir_limite_imagen('usuario-hora:' || u::text, date_trunc('hour', now()), 12);
  perform midi_privado.consumir_limite_imagen('usuario-dia:' || u::text, date_trunc('day', now()), 60);
  perform midi_privado.consumir_limite_imagen('global-hora', date_trunc('hour', now()), 500);
  if (select count(*) from midi_privado.imagenes_moderadas where titular = u and estado = 'recibiendo' and creada > now() - interval '2 minutes') >= 3 then
    raise exception 'Esperá a que terminen las cargas anteriores.';
  end if;
  insert into midi_privado.imagenes_moderadas(titular, ficha, bucket, ruta, consentimiento)
    values(u, f, b, coalesce(f, u)::text || '/' || gen_random_uuid()::text || ext, consentimiento) returning * into r;
  return jsonb_build_object('id', r.id, 'ruta', r.ruta, 'bucket', r.bucket, 'version', r.version);
end;
$fn$;

-- Solo se llama después de que subir-foto descodifica, limpia y almacena la imagen.
-- Los clientes no pueden escribir objetos de estos buckets directamente.
create function public.registrar_publicidad_verificada(p_id uuid, p_version integer, p_sha256 text)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare r midi_privado.imagenes_moderadas;
begin
  if not midi_privado.puede_moderar() then
    raise exception using errcode = '42501', message = 'La publicidad requiere Gestión con segundo factor.';
  end if;
  select * into r from midi_privado.imagenes_moderadas where id = p_id for update;
  if not found or r.bucket <> 'fotos-patrocinios' or r.ficha is not null then
    raise exception using errcode = '42501', message = 'Esta acción solo admite imágenes de publicidad.';
  end if;
  if r.version <> p_version or r.estado <> 'recibiendo' then raise exception 'La imagen cambió. Actualizá la lista.'; end if;
  if not midi_privado.publicacion_habilitada(r.titular) or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$'
      or not exists(select 1 from storage.objects where bucket_id = r.bucket and name = r.ruta) then
    raise exception 'No se pudo verificar el archivo privado.';
  end if;
  update midi_privado.imagenes_moderadas set estado = 'aprobada', sha256 = p_sha256,
    modelo = null, motivos = '{}', puntajes = '{}', consentimiento = 'gestion-directa-2026-12-30',
    nota = 'Imagen de publicidad cargada por Gestión. Sin análisis automático.', revisada_por = auth.uid(),
    version = version + 1, actualizada = now() where id = r.id returning * into r;
  insert into midi_privado.actividad_imagenes(imagen, actor, evento, nota)
    values(r.id, auth.uid(), 'publicidad_gestion_directa', r.nota);
  return jsonb_build_object('id', r.id, 'ruta', r.ruta, 'bucket', r.bucket, 'estado', r.estado, 'version', r.version);
end;
$fn$;
revoke all on function public.registrar_publicidad_verificada(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.registrar_publicidad_verificada(uuid, integer, text) to authenticated;

-- Permite recuperar anuncios anteriores cuyo análisis falló. En fotos de usuarios
-- sigue exigiendo el consentimiento original y posteriormente vuelve a ejecutar IA.
create or replace function public.preparar_reanalisis_imagen(p_id uuid, p_version integer)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare r midi_privado.imagenes_moderadas;
begin
  if not midi_privado.puede_moderar() then raise exception using errcode = '42501', message = 'Ingresá a Gestión con segundo factor.'; end if;
  select * into r from midi_privado.imagenes_moderadas where id = p_id for update;
  if not found or r.version <> p_version or not (r.estado in ('pendiente_analisis','revision_prioritaria','bloqueada')
      or (r.estado = 'recibiendo' and r.actualizada < now() - interval '2 minutes'))
      or (r.bucket <> 'fotos-patrocinios' and r.consentimiento is distinct from 'imagenes-2026-12-01') then
    raise exception 'La imagen no está disponible para revisar.';
  end if;
  perform midi_privado.consumir_limite_imagen('reanalisis:' || auth.uid()::text, date_trunc('hour', now()), 30);
  perform midi_privado.consumir_limite_imagen('global-hora', date_trunc('hour', now()), 500);
  update midi_privado.imagenes_moderadas set estado = 'recibiendo', version = version + 1, actualizada = now()
    where id = r.id returning * into r;
  return jsonb_build_object('id', r.id, 'ruta', r.ruta, 'bucket', r.bucket, 'version', r.version);
end;
$fn$;

notify pgrst, 'reload schema';
commit;
