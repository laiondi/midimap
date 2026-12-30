# Plazo de 7 días para fichas básicas

## Qué cambia

- Una ficha básica recibe 7 días desde su creación para completar los campos obligatorios y **enviarla a revisión**.
- Las fichas básicas que ya existen reciben 7 días desde la ejecución de la nueva migración.
- Guardar, editar o iniciar sesión no renueva el plazo.
- Si se envió a revisión a tiempo, no se elimina mientras espera a MiDi. Una devolución con correcciones o una retirada del envío abre 7 días nuevos para reenviar.
- Al aprobar la ficha completa, se quita definitivamente este vencimiento.
- El vencimiento elimina la ficha y los datos asociados del mapa, Feed y Conecta. Conserva la cuenta de ingreso. Las fotos, galería y CV se limpian mediante Storage API con una cola y reintentos.
- Hay avisos en el registro, Cuenta, Mi ficha, el compositor del Feed y Mi perfil de Conecta. La política de privacidad pasa a versión 2.

La base decide los plazos. Cambiar el reloj del teléfono o modificar JavaScript no permite extenderlos.

## Aplicarlo al proyecto existente

### 1. Ejecutar la migración nueva

En Supabase → SQL Editor, ejecutar **solo**:

`supabase/migrations/20261223090000_vencimiento_fichas_basicas.sql`

La migración crea plazos y funciones. No elimina fichas al ejecutarse ni modifica las migraciones anteriores. Las fichas completas quedan fuera de este mecanismo.

### 2. Publicar la función de limpieza

Desde la raíz del repositorio:

```sh
npx supabase functions deploy limpiar-fichas-basicas --project-ref REFERENCIA_DEL_PROYECTO
```

También se puede crear desde el editor de Edge Functions: nombre de la función **limpiar-fichas-basicas**, archivo **index.ts**, contenido de `supabase/functions/limpiar-fichas-basicas/index.ts`.

Esta función usa `verify_jwt = false` y `withSupabase({ auth: "secret" })`: acepta únicamente la clave secreta del proyecto llamada **default**, enviada por el Cron en la cabecera `apikey`. La configuración ya está en `supabase/config.toml`. Si se publica desde el editor, desactivar la verificación JWT de la plataforma únicamente para esta función. La clave publicable y las sesiones de usuarios no autorizan la limpieza.

### 3. Configurar Vault y activar el Cron

En **Supabase → Vault**, crear estos dos secretos:

| Nombre exacto | Valor |
| --- | --- |
| `midi_supabase_url` | La URL HTTPS de este proyecto de Supabase. |
| `midi_cron_secret` | La Secret API key llamada **default**, de Settings → API Keys. Empieza con `sb_secret_`. |

Los valores se cargan directamente en Supabase. El repositorio solo contiene los nombres.

Luego ejecutar en SQL Editor:

`supabase/schedules/vencimiento_fichas_basicas.sql`

Ese script habilita `pg_cron` y `pg_net` y programa **midi-vencer-fichas-basicas** cada 5 minutos. Se puede volver a ejecutar para actualizar el mismo trabajo; no crea otro nombre de tarea.

El Cron retira de la base hasta 500 fichas vencidas por pasada. Protege las que están en revisión y bloquea cada fila para coordinarse con guardados y envíos simultáneos.

La limpieza de archivos empieza tras un margen de 10 minutos para que terminen las subidas en curso. Procesa hasta 20 carpetas por llamada. Si falla Storage, mantiene la cola y reintenta después. Si falta configurar Vault o publicar la función, las fichas se retiran igualmente y sus archivos quedan en la cola hasta completar la configuración.

### 4. Publicar la web

Subir los archivos modificados de `docs/` al repositorio y dejar que GitHub Pages publique. Los archivos cambiados llevan referencias nuevas para evitar la caché anterior; Conecta también actualiza su caché de la PWA.

## Comprobar la activación

En SQL Editor, estas consultas solo leen el estado:

```sql
select jobname, schedule, active
from cron.job
where jobname = 'midi-vencer-fichas-basicas';

select f.nombre, f.estado, p.vence
from midi_privado.plazos_fichas_basicas p
join public.fichas f on f.id = p.ficha
order by p.vence;

select count(*) as carpetas_pendientes,
       count(*) filter (where ultimo_error is not null) as con_error
from midi_privado.archivos_basicas_vencidas;
```

En el navegador, una cuenta con ficha básica debe ver su fecha límite al abrir **Cuenta** o **Mi ficha**. Después de enviar a revisión, el aviso cambia y explica que la espera está protegida.

## Validación local para programación

La web continúa sin necesitar compilación. Las dependencias de desarrollo son solo para probar las migraciones con PostgreSQL en memoria:

```sh
npm ci
npm test
```

Las pruebas aplican todas las migraciones sin reescribirlas y verifican el plazo, la gracia inicial, los permisos, la revisión, la aprobación, el borrado en cascada y los reintentos de archivos. No se conectan al Supabase publicado.

Con Deno instalado, la función se comprueba con:

```sh
deno check --node-modules-dir=none supabase/functions/limpiar-fichas-basicas/index.ts
deno test --node-modules-dir=none --allow-env tests/basic-profile-cleanup.test.ts
```

El despliegue en el proyecto real requiere los pasos anteriores; modificar GitHub por sí solo no activa el Cron de Supabase.
