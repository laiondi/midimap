begin;

-- Agrega el rubro sin cambiar las fichas existentes.
insert into midi_privado.rubros (id, familia)
values ('impresion-3d', 'produccion') on conflict (id) do nothing;

create function midi_privado.url_publica_valida(valor text)
returns boolean language sql immutable set search_path = ''
as $fn$
  select valor is null or (
    char_length(valor) between 1 and 300
    and valor !~ $re$[[:space:][:cntrl:]<>"'\\]$re$
    and valor !~* '%(0[0-9a-f]|1[0-9a-f]|7f)'
    and valor ~* $re$^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{2,59})(:[0-9]{1,5})?([/?#][^[:space:]<>"'\\]*)?$$re$
    and lower(split_part(split_part(split_part(substring(valor from 9), '/', 1), '?', 1), '#', 1))
      !~ '\.(local|localhost|internal|invalid|test)(:[0-9]+)?$'
    and coalesce(substring(lower(valor) from '^https://[^/:?#]+:([0-9]{1,5})')::integer between 1 and 65535, true)
  );
$fn$;

create function midi_privado.correo_publico_valido(valor text)
returns boolean language sql immutable set search_path = ''
as $fn$
  select valor is null or (
    char_length(valor) between 3 and 160
    and char_length(split_part(valor, '@', 1)) <= 64
    and split_part(valor, '@', 1) !~ '(^\.|\.$|\.\.)'
    and valor ~* '^[a-z0-9_+%.-]+@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
  );
$fn$;

-- Se comprueban las escrituras aunque se omita el formulario del navegador.
create function midi_privado.controlar_contactos()
returns trigger language plpgsql security definer set search_path = ''
as $fn$
begin
  if tg_table_name = 'patrocinios' then
    if not midi_privado.url_publica_valida(new.enlace) then
      raise exception 'Ingresá un enlace HTTPS válido para el anuncio, sin credenciales ni espacios.';
    end if;
  else
    if not midi_privado.url_publica_valida(new.web) or not midi_privado.url_publica_valida(new.red_social) then
      raise exception 'Ingresá enlaces HTTPS válidos, sin credenciales ni espacios.';
    end if;
    if not midi_privado.correo_publico_valido(new.correo_publico) then
      raise exception 'Revisá el correo comercial.';
    end if;
    if (new.telefono is not null and new.telefono !~ '^[1-9][0-9]{7,14}$')
      or (new.whatsapp is not null and new.whatsapp !~ '^[1-9][0-9]{7,14}$') then
      raise exception 'Ingresá teléfono y WhatsApp con 8 a 15 dígitos y código de país y de área.';
    end if;
  end if;
  return new;
end;
$fn$;
revoke all on function midi_privado.url_publica_valida(text),
  midi_privado.correo_publico_valido(text), midi_privado.controlar_contactos()
  from public, anon, authenticated;

create trigger validar_contactos_ficha before insert or update on public.fichas
for each row execute function midi_privado.controlar_contactos();
create trigger validar_contactos_publicados before insert or update on public.fichas_publicadas
for each row execute function midi_privado.controlar_contactos();
create trigger validar_enlace_patrocinio before insert or update on public.patrocinios
for each row execute function midi_privado.controlar_contactos();

-- El bucket sigue privado y la escritura sigue pasando por subir-foto.
alter table public.patrocinios drop constraint patrocinios_imagen_ruta_check;
alter table public.patrocinios add constraint patrocinios_imagen_ruta_check
  check (imagen_ruta ~ '^[a-f0-9-]{36}/[a-f0-9-]{36}\.(jpg|png)$');
update storage.buckets set allowed_mime_types = array['image/jpeg', 'image/png']
where id = 'fotos-patrocinios';

commit;
