begin;

-- Los clientes no pueden crear ni modificar estos registros de confianza.
create table midi_privado.imagenes_moderadas (
  id uuid primary key default gen_random_uuid(),
  titular uuid not null references auth.users(id) on delete cascade,
  ficha uuid references public.fichas(id) on delete set null,
  bucket text not null check (bucket in ('fotos-fichas','fotos-patrocinios')),
  ruta text not null,
  estado text not null default 'recibiendo' check (estado in
    ('recibiendo','sin_alertas','revision_prioritaria','bloqueada','pendiente_analisis','aprobada','rechazada','fallida')),
  version integer not null default 1,
  origen text not null default 'nueva' check (origen in ('nueva','anterior')),
  consentimiento text,
  sha256 text check (sha256 is null or sha256 ~ '^[a-f0-9]{64}$'),
  modelo text,
  motivos text[] not null default '{}',
  puntajes jsonb not null default '{}',
  nota text not null default '',
  apelacion text,
  revisada_por uuid references auth.users(id),
  creada timestamptz not null default now(),
  actualizada timestamptz not null default now(),
  unique(bucket,ruta)
);
create index imagenes_revision on midi_privado.imagenes_moderadas(estado,actualizada desc);
create index imagenes_titular on midi_privado.imagenes_moderadas(titular,creada desc);
create table midi_privado.actividad_imagenes (
  id bigint generated always as identity primary key,
  imagen uuid references midi_privado.imagenes_moderadas(id) on delete set null,
  actor uuid references auth.users(id) on delete set null,
  evento text not null, nota text not null default '', creada timestamptz not null default now()
);
create table midi_privado.limites_imagenes (
  clave text not null, ventana timestamptz not null, cantidad integer not null,
  primary key(clave,ventana)
);
create table midi_privado.restricciones_publicacion (
  usuario uuid primary key references auth.users(id) on delete cascade,
  activa boolean not null, motivo text not null,
  actor uuid not null references auth.users(id), actualizada timestamptz not null default now()
);
create table midi_privado.reportes_contenido (
  id uuid primary key default gen_random_uuid(),
  ficha uuid not null references public.fichas(id) on delete cascade,
  denunciante uuid not null references auth.users(id) on delete cascade,
  motivo text not null, revisado boolean not null default false,
  version integer not null default 1, creada timestamptz not null default now(),
  unique(ficha,denunciante)
);
alter table midi_privado.imagenes_moderadas enable row level security;
alter table midi_privado.actividad_imagenes enable row level security;
alter table midi_privado.limites_imagenes enable row level security;
alter table midi_privado.restricciones_publicacion enable row level security;
alter table midi_privado.reportes_contenido enable row level security;
revoke all on midi_privado.imagenes_moderadas,midi_privado.actividad_imagenes,
  midi_privado.limites_imagenes,midi_privado.restricciones_publicacion,midi_privado.reportes_contenido from public,anon,authenticated;

-- Se conserva la publicación existente. No se atribuye un análisis de IA a archivos anteriores.
insert into midi_privado.imagenes_moderadas(titular,ficha,bucket,ruta,estado,origen,nota)
select f.titular,f.id,o.bucket_id,o.name,
  case when exists(select 1 from public.fichas_publicadas p where p.id=f.id
    and (p.foto_ruta=o.name or p.galeria_rutas @> array[o.name])) then 'aprobada' else 'revision_prioritaria' end,
  'anterior','Archivo anterior a la moderación automática. Revisión humana requerida para nuevas publicaciones.'
from storage.objects o join public.fichas f on split_part(o.name,'/',1)=f.id::text
where o.bucket_id='fotos-fichas';
insert into midi_privado.imagenes_moderadas(titular,bucket,ruta,estado,origen,nota)
select split_part(o.name,'/',1)::uuid,o.bucket_id,o.name,
  case when exists(select 1 from public.patrocinios p where p.activo and p.imagen_ruta=o.name)
    then 'aprobada' else 'revision_prioritaria' end,
  'anterior','Archivo anterior a la moderación automática.'
from storage.objects o join auth.users u on split_part(o.name,'/',1)=u.id::text
where o.bucket_id='fotos-patrocinios';

create function midi_privado.publicacion_habilitada(p_usuario uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select not exists(select 1 from midi_privado.restricciones_publicacion where usuario=p_usuario and activa);
$$;
revoke all on function midi_privado.publicacion_habilitada(uuid) from public,anon,authenticated;

create function midi_privado.consumir_limite_imagen(p_clave text,p_ventana timestamptz,p_max integer) returns void
language plpgsql security definer set search_path='' as $$
begin
  insert into midi_privado.limites_imagenes values(p_clave,p_ventana,1)
  on conflict(clave,ventana) do update set cantidad=limites_imagenes.cantidad+1 where limites_imagenes.cantidad<p_max;
  if not found then raise exception using errcode='P0001',message='Alcanzaste el límite de cargas. Probá más tarde.'; end if;
end;$$;
revoke all on function midi_privado.consumir_limite_imagen(text,timestamptz,integer) from public,anon,authenticated;

create function public.reservar_imagen_moderada(p_destino text,p_tipo text,p_consentimiento text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid();f uuid;r midi_privado.imagenes_moderadas;b text;ext text;
begin
  if u is null or not midi_privado.publicacion_habilitada(u) then
    raise exception using errcode='42501',message='Esta cuenta no tiene habilitada la carga de imágenes.';end if;
  if p_consentimiento is distinct from 'imagenes-2026-12-01' then
    raise exception 'Aceptá el análisis de imágenes antes de subir archivos.';end if;
  if p_destino='patrocinio' and midi_privado.puede_moderar() then b:='fotos-patrocinios';
  elsif p_destino='ficha' and not midi_privado.es_administrador() then
    select id into f from public.fichas where titular=u and estado<>'en_revision';b:='fotos-fichas';
    if f is null then raise exception 'Guardá un borrador editable antes de subir una foto.';end if;
  else raise exception using errcode='42501',message='Esta cuenta no puede cargar imágenes en ese destino.';end if;
  if p_tipo='image/jpeg' then ext:='.jpg';
  elsif p_tipo='image/png' and p_destino='patrocinio' then ext:='.png';
  else raise exception 'Formato de imagen no permitido.';end if;
  -- Cuotas atómicas: incluyen archivos inválidos y errores del proveedor. Antes del procesamiento costoso.
  perform midi_privado.consumir_limite_imagen('usuario-hora:'||u::text,date_trunc('hour',now()),12);
  perform midi_privado.consumir_limite_imagen('usuario-dia:'||u::text,date_trunc('day',now()),60);
  perform midi_privado.consumir_limite_imagen('global-hora',date_trunc('hour',now()),500);
  if (select count(*) from midi_privado.imagenes_moderadas where titular=u and estado='recibiendo' and creada>now()-interval '2 minutes')>=3 then
    raise exception 'Esperá a que terminen las cargas anteriores.';end if;
  insert into midi_privado.imagenes_moderadas(titular,ficha,bucket,ruta,consentimiento)
    values(u,f,b,coalesce(f,u)::text||'/'||gen_random_uuid()::text||ext,p_consentimiento) returning * into r;
  return jsonb_build_object('id',r.id,'ruta',r.ruta,'bucket',r.bucket,'version',r.version);
end;$$;
revoke all on function public.reservar_imagen_moderada(text,text,text) from public,anon,authenticated;
grant execute on function public.reservar_imagen_moderada(text,text,text) to authenticated;

-- Solamente la función del servidor puede registrar el resultado del proveedor.
create function public.registrar_analisis_imagen(p_id uuid,p_version integer,p_estado text,p_sha256 text,
  p_modelo text,p_motivos text[],p_puntajes jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r midi_privado.imagenes_moderadas;
begin
  if p_estado not in ('sin_alertas','revision_prioritaria','bloqueada','pendiente_analisis','fallida')
    or char_length(coalesce(p_modelo,''))>100 or cardinality(p_motivos)>10 or pg_column_size(p_puntajes)>4000 then raise exception 'Resultado inválido.';end if;
  select * into r from midi_privado.imagenes_moderadas where id=p_id for update;
  if not found or r.version<>p_version or r.estado<>'recibiendo' then raise exception 'La imagen cambió. Actualizá la revisión.';end if;
  if p_estado<>'fallida' and (p_sha256 is null or not exists(select 1 from storage.objects where bucket_id=r.bucket and name=r.ruta)) then
    raise exception 'No se pudo verificar el archivo privado.';end if;
  update midi_privado.imagenes_moderadas set estado=p_estado,sha256=p_sha256,modelo=p_modelo,
    motivos=coalesce(p_motivos,'{}'),puntajes=coalesce(p_puntajes,'{}'),version=version+1,actualizada=now() where id=r.id returning * into r;
  insert into midi_privado.actividad_imagenes(imagen,evento) values(r.id,'analisis:'||r.estado);
  return jsonb_build_object('id',r.id,'estado',r.estado,'version',r.version,'ruta',r.ruta);
end;$$;
revoke all on function public.registrar_analisis_imagen(uuid,integer,text,text,text,text[],jsonb) from public,anon,authenticated;
grant execute on function public.registrar_analisis_imagen(uuid,integer,text,text,text,text[],jsonb) to service_role;

create function public.mis_imagenes_moderadas() returns table(id uuid,ruta text,estado text,version integer,motivos text[],nota text,origen text,apelacion text)
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Ingresá para consultar tus imágenes.';end if;
  return query select i.id,i.ruta,i.estado,i.version,i.motivos,i.nota,i.origen,i.apelacion
    from midi_privado.imagenes_moderadas i where i.titular=auth.uid() and i.bucket='fotos-fichas'
    and i.estado<>'fallida' and (i.estado<>'recibiendo' or i.actualizada<now()-interval '2 minutes') order by i.creada desc limit 60;
end;$$;
create function public.solicitar_revision_imagen(p_id uuid,p_version integer,p_motivo text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if char_length(btrim(coalesce(p_motivo,''))) not between 5 and 500 then raise exception 'Explicá el pedido en 5 a 500 caracteres.';end if;
  update midi_privado.imagenes_moderadas set estado='revision_prioritaria',apelacion=btrim(p_motivo),version=version+1,actualizada=now()
    where id=p_id and titular=auth.uid() and version=p_version and estado='bloqueada' and apelacion is null
      and midi_privado.publicacion_habilitada(auth.uid());
  if not found then raise exception 'La imagen cambió o el pedido ya fue enviado.';end if;
  insert into midi_privado.actividad_imagenes(imagen,actor,evento) values(p_id,auth.uid(),'apelacion');return true;
end;$$;
revoke all on function public.mis_imagenes_moderadas(),public.solicitar_revision_imagen(uuid,integer,text) from public,anon,authenticated;
grant execute on function public.mis_imagenes_moderadas(),public.solicitar_revision_imagen(uuid,integer,text) to authenticated;

create function public.imagenes_para_moderar(p_estado text default 'pendientes')
returns table(id uuid,titular uuid,ficha uuid,bucket text,ruta text,estado text,version integer,origen text,
  consentimiento text,sha256 text,modelo text,motivos text[],puntajes jsonb,nota text,apelacion text,
  revisada_por uuid,creada timestamptz,actualizada timestamptz)
language plpgsql security definer set search_path='' as $$
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  return query select i.* from midi_privado.imagenes_moderadas i where
    (p_estado='todas' or (p_estado='pendientes' and (i.estado in ('revision_prioritaria','bloqueada','pendiente_analisis') or (i.estado='recibiendo' and i.actualizada<now()-interval '2 minutes'))) or i.estado=p_estado)
    and i.estado<>'fallida' and (i.estado<>'recibiendo' or i.actualizada<now()-interval '2 minutes') order by i.actualizada desc,i.id limit 200;
end;$$;
create function public.preparar_reanalisis_imagen(p_id uuid,p_version integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r midi_privado.imagenes_moderadas;
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  select * into r from midi_privado.imagenes_moderadas where id=p_id for update;
  if not found or r.version<>p_version or not (r.estado in ('pendiente_analisis','revision_prioritaria','bloqueada') or (r.estado='recibiendo' and r.actualizada<now()-interval '2 minutes'))
    or r.consentimiento is distinct from 'imagenes-2026-12-01' then raise exception 'La imagen no está disponible para reanalizar.';end if;
  perform midi_privado.consumir_limite_imagen('reanalisis:'||auth.uid()::text,date_trunc('hour',now()),30);
  perform midi_privado.consumir_limite_imagen('global-hora',date_trunc('hour',now()),500);
  update midi_privado.imagenes_moderadas set estado='recibiendo',version=version+1,actualizada=now() where id=r.id returning * into r;
  return jsonb_build_object('id',r.id,'ruta',r.ruta,'bucket',r.bucket,'version',r.version);
end;$$;
create function public.resolver_imagen_moderada(p_id uuid,p_version integer,p_accion text,p_nota text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r midi_privado.imagenes_moderadas;
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  if char_length(btrim(coalesce(p_nota,''))) not between 5 and 500 then raise exception 'Escribí el motivo en 5 a 500 caracteres.';end if;
  select * into r from midi_privado.imagenes_moderadas where id=p_id for update;
  if not found or r.version<>p_version then raise exception 'La imagen cambió. Actualizá la lista.';end if;
  if p_accion='aprobar' then
    if r.estado not in ('sin_alertas','revision_prioritaria') or not midi_privado.publicacion_habilitada(r.titular)
      or not exists(select 1 from storage.objects where bucket_id=r.bucket and name=r.ruta) then
      raise exception 'Esta imagen no se puede aprobar. Completá el análisis o revisá la cuenta.';end if;
  elsif p_accion<>'rechazar' then raise exception 'Acción no permitida.';end if;
  update midi_privado.imagenes_moderadas set estado=case when p_accion='aprobar' then 'aprobada' else 'rechazada' end,
    nota=btrim(p_nota),revisada_por=auth.uid(),version=version+1,actualizada=now() where id=r.id returning * into r;
  if p_accion='rechazar' then
    -- Una retirada no vuelve a copiar al público los datos de un borrador todavía no aprobado.
    with retiradas as (delete from public.fichas_publicadas where foto_ruta=r.ruta or galeria_rutas @> array[r.ruta] returning id)
      update public.fichas set estado='pausada',version=version+1,actualizada=now(),nota_revision='Se retiró una imagen publicada. Reemplazala y enviá la ficha a revisión.' where id in(select id from retiradas);
    update public.patrocinios set activo=false,version=version+1 where imagen_ruta=r.ruta;
  end if;
  insert into midi_privado.actividad_imagenes(imagen,actor,evento,nota) values(r.id,auth.uid(),p_accion,p_nota);
  return jsonb_build_object('id',r.id,'ruta',r.ruta,'bucket',r.bucket,'estado',r.estado,'version',r.version);
end;$$;
revoke all on function public.imagenes_para_moderar(text),public.preparar_reanalisis_imagen(uuid,integer),public.resolver_imagen_moderada(uuid,integer,text,text) from public,anon,authenticated;
grant execute on function public.imagenes_para_moderar(text),public.preparar_reanalisis_imagen(uuid,integer),public.resolver_imagen_moderada(uuid,integer,text,text) to authenticated;

create function midi_privado.verificar_imagen_publicable(p_bucket text,p_ruta text) returns void
language plpgsql security definer set search_path='' as $$
declare r midi_privado.imagenes_moderadas;
begin
  if p_ruta is null then return;end if;
  select * into r from midi_privado.imagenes_moderadas where bucket=p_bucket and ruta=p_ruta for update;
  if not found or not midi_privado.publicacion_habilitada(r.titular) or r.estado not in ('aprobada','sin_alertas') then
    raise exception 'Hay imágenes pendientes o bloqueadas. Revisalas en Gestión > Seguridad antes de publicar.';end if;
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='La publicación requiere revisión de MiDi.';end if;
  if r.estado='sin_alertas' then
    update midi_privado.imagenes_moderadas set estado='aprobada',revisada_por=auth.uid(),version=version+1,actualizada=now() where id=r.id;
    insert into midi_privado.actividad_imagenes(imagen,actor,evento) values(r.id,auth.uid(),'aprobacion_con_publicacion');
  end if;
end;$$;
revoke all on function midi_privado.verificar_imagen_publicable(text,text) from public,anon,authenticated;
create function midi_privado.controlar_publicacion_imagenes() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_ruta text;
begin
  if tg_table_name='patrocinios' then
    if new.activo then perform midi_privado.verificar_imagen_publicable('fotos-patrocinios',new.imagen_ruta);end if;
  else
    if not midi_privado.publicacion_habilitada((select titular from public.fichas where id=new.id)) then raise exception 'Las publicaciones de esta cuenta están suspendidas.';end if;
    -- Un orden único reduce bloqueos cruzados al revisar varias imágenes.
    for v_ruta in select distinct x from unnest(array[new.foto_ruta]||new.galeria_rutas) x where x is not null order by x loop
      perform midi_privado.verificar_imagen_publicable('fotos-fichas',v_ruta);
    end loop;
  end if;return new;
end;$$;
revoke all on function midi_privado.controlar_publicacion_imagenes() from public,anon,authenticated;
create trigger zz_controlar_imagenes before insert or update on public.fichas_publicadas for each row execute function midi_privado.controlar_publicacion_imagenes();
create trigger zz_controlar_imagenes before insert or update on public.patrocinios for each row execute function midi_privado.controlar_publicacion_imagenes();

create function midi_privado.controlar_cuenta_y_borrador() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_ruta text;
begin
  if not midi_privado.puede_moderar() and not midi_privado.publicacion_habilitada(auth.uid()) then
    raise exception using errcode='42501',message='Las publicaciones de esta cuenta están suspendidas.';end if;
  if tg_table_name='fichas' then
    for v_ruta in select distinct x from unnest(array[new.foto_ruta]||new.galeria_rutas) x where x is not null loop
      if not exists(select 1 from midi_privado.imagenes_moderadas i where i.bucket='fotos-fichas' and i.ruta=v_ruta
        and i.titular=new.titular and i.estado in ('aprobada','sin_alertas','revision_prioritaria','pendiente_analisis')) then
        -- Permite al titular quitar un archivo rechazado; no permite adjuntarlo ni publicarlo.
        if tg_op='UPDATE' and (old.foto_ruta=v_ruta or old.galeria_rutas @> array[v_ruta]) then continue;end if;
        raise exception 'Esta imagen no completó los controles de carga. Subila de nuevo desde el formulario.';
      end if;
    end loop;
  end if;return new;
end;$$;
revoke all on function midi_privado.controlar_cuenta_y_borrador() from public,anon,authenticated;
create trigger zz_cuenta_borrador before insert or update on public.fichas for each row execute function midi_privado.controlar_cuenta_y_borrador();
create trigger zz_cuenta_oportunidad before insert or update on public.oportunidades for each row execute function midi_privado.controlar_cuenta_y_borrador();
create trigger zz_cuenta_cv before insert or update on midi_privado.cuotas_de_cv for each row execute function midi_privado.controlar_cuenta_y_borrador();

create or replace function midi_privado.puede_leer_foto(ruta text) returns boolean
language sql stable security definer set search_path='' as $$
  select midi_privado.puede_moderar() or exists(select 1 from midi_privado.imagenes_moderadas i where i.bucket='fotos-fichas' and i.ruta=$1
    and ((i.titular=auth.uid() and i.estado in ('aprobada','sin_alertas','revision_prioritaria','pendiente_analisis'))
      or (i.estado='aprobada' and exists(select 1 from public.fichas_publicadas p where p.foto_ruta=$1 or p.galeria_rutas @> array[$1]))));
$$;
create or replace function midi_privado.puede_leer_patrocinio(ruta text) returns boolean
language sql stable security definer set search_path='' as $$
  select midi_privado.puede_moderar() or exists(select 1 from midi_privado.imagenes_moderadas i where i.bucket='fotos-patrocinios' and i.ruta=$1
    and i.estado='aprobada' and exists(select 1 from public.patrocinios p where p.activo and p.imagen_ruta=$1));
$$;

-- Las políticas restrictivas se combinan con AND: una política permisiva genérica no abre las cargas ni la cuarentena.
update storage.buckets set public=false,file_size_limit=1500000,allowed_mime_types=array['image/jpeg'] where id='fotos-fichas';
update storage.buckets set public=false,file_size_limit=1500000,allowed_mime_types=array['image/jpeg','image/png'] where id='fotos-patrocinios';
create policy imagenes_lectura_controlada on storage.objects as restrictive for select to anon,authenticated using (
  (bucket_id not in ('fotos-fichas','fotos-patrocinios'))
  or (bucket_id='fotos-fichas' and midi_privado.puede_leer_foto(name))
  or (bucket_id='fotos-patrocinios' and midi_privado.puede_leer_patrocinio(name)));
create policy imagenes_carga_solo_servidor on storage.objects as restrictive for insert to anon,authenticated
  with check(bucket_id not in ('fotos-fichas','fotos-patrocinios'));
create policy imagenes_cambio_solo_servidor on storage.objects as restrictive for update to anon,authenticated
  using(bucket_id not in ('fotos-fichas','fotos-patrocinios')) with check(bucket_id not in ('fotos-fichas','fotos-patrocinios'));
create policy imagenes_borrado_solo_servidor on storage.objects as restrictive for delete to anon,authenticated
  using(bucket_id not in ('fotos-fichas','fotos-patrocinios'));

create function public.restringir_publicaciones(p_usuario uuid,p_activa boolean,p_motivo text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  if p_activa is null or p_usuario is null or exists(select 1 from midi_privado.administradores where usuario=p_usuario)
    or char_length(btrim(coalesce(p_motivo,''))) not between 5 and 500 then raise exception 'Revisá la cuenta y el motivo de la restricción.';end if;
  insert into midi_privado.restricciones_publicacion values(p_usuario,p_activa,btrim(p_motivo),auth.uid(),now())
    on conflict(usuario) do update set activa=excluded.activa,motivo=excluded.motivo,actor=excluded.actor,actualizada=now();
  if p_activa then
    delete from public.fichas_publicadas where id in(select id from public.fichas where titular=p_usuario);
    update public.fichas set estado='pausada',version=version+1,nota_revision='Publicaciones suspendidas por MiDi.',actualizada=now() where titular=p_usuario;
    update public.oportunidades set estado='cerrada',version=version+1,actualizada=now() where titular=p_usuario and estado<>'eliminada';
    update public.matching_preferencias set activa=false where ficha in(select id from public.fichas where titular=p_usuario);
  end if;
  insert into midi_privado.actividad_imagenes(actor,evento,nota) values(auth.uid(),case when p_activa then 'restriccion:' else 'habilitacion:' end||p_usuario::text,p_motivo);
  return true;
end;$$;
create function public.restricciones_de_publicacion() returns table(usuario uuid,activa boolean,motivo text,actor uuid,actualizada timestamptz)
language plpgsql security definer set search_path='' as $$
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  return query select r.usuario,r.activa,r.motivo,r.actor,r.actualizada from midi_privado.restricciones_publicacion r where r.activa order by r.actualizada desc limit 200;
end;$$;
revoke all on function public.restringir_publicaciones(uuid,boolean,text),public.restricciones_de_publicacion() from public,anon,authenticated;
grant execute on function public.restringir_publicaciones(uuid,boolean,text),public.restricciones_de_publicacion() to authenticated;

create function public.reportar_contenido(p_ficha uuid,p_motivo text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Ingresá para reportar contenido.';end if;
  if char_length(btrim(coalesce(p_motivo,''))) not between 5 and 1000 then raise exception 'Explicá el motivo en 5 a 1000 caracteres.';end if;
  if not exists(select 1 from public.fichas_publicadas p join public.fichas f on f.id=p.id where p.id=p_ficha and f.titular<>auth.uid()) then raise exception 'La ficha no está disponible para reportar.';end if;
  perform midi_privado.consumir_limite_imagen('reportes:'||auth.uid()::text,date_trunc('day',now()),5);
  insert into midi_privado.reportes_contenido(ficha,denunciante,motivo) values(p_ficha,auth.uid(),btrim(p_motivo))
    on conflict(ficha,denunciante) do update set motivo=excluded.motivo,revisado=false,version=reportes_contenido.version+1,creada=now();return true;
end;$$;
create function public.reportes_de_contenido() returns table(id uuid,ficha uuid,nombre text,motivo text,version integer)
language plpgsql security definer set search_path='' as $$
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  return query select r.id,r.ficha,f.nombre,r.motivo,r.version from midi_privado.reportes_contenido r join public.fichas f on f.id=r.ficha where not r.revisado order by r.creada limit 200;
end;$$;
create function public.revisar_reporte_contenido(p_id uuid,p_version integer) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  update midi_privado.reportes_contenido set revisado=true where id=p_id and version=p_version;
  return found;
end;$$;
create function public.notificaciones_seguridad() returns table(ficha uuid,version integer,nombre text,actualizada timestamptz,tipo text,leida boolean)
language plpgsql security definer set search_path='' as $$
begin
  if not midi_privado.puede_moderar() then raise exception using errcode='42501',message='Ingresá a Gestión con segundo factor.';end if;
  return query select i.id,i.version,coalesce(f.nombre,'Imagen de patrocinio'),i.actualizada,'imagen'::text,false
    from midi_privado.imagenes_moderadas i left join public.fichas f on f.id=i.ficha where i.estado in ('revision_prioritaria','bloqueada','pendiente_analisis') or (i.estado='recibiendo' and i.actualizada<now()-interval '2 minutes')
  union all select r.id,r.version,f.nombre,r.creada,'reporte'::text,false from midi_privado.reportes_contenido r join public.fichas f on f.id=r.ficha where not r.revisado;
end;$$;
revoke all on function public.reportar_contenido(uuid,text),public.reportes_de_contenido(),public.revisar_reporte_contenido(uuid,integer),public.notificaciones_seguridad() from public,anon,authenticated;
grant execute on function public.reportar_contenido(uuid,text),public.reportes_de_contenido(),public.revisar_reporte_contenido(uuid,integer),public.notificaciones_seguridad() to authenticated;

comment on table midi_privado.imagenes_moderadas is 'Moderación de contenido; puntuaciones no equivalen a probabilidades. Una clasificación sin alertas no publica automáticamente.';
commit;
