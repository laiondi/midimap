# Actualizar a Red Conecta · 2.10.1

Esta actualización parte del repo `laiondi/midimap`, commit `6ea45ae` del 23/12/2026. Conserva las cuentas, fichas, publicaciones, imágenes, «me gusta», ofertas laborales y publicidad existentes. No modifica `docs/config.js`.

**Si ya instalaste la versión 2.10.0:** este ajuste solo cambia archivos de la web. No vuelvas a ejecutar la migración. En el encabezado queda únicamente Ingresar (o Cuenta si ya hay sesión); el registro sigue dentro de Ingresar → Es mi primera vez.

## 1. Supabase: una migración nueva

La instalación debe tener aplicadas las migraciones anteriores, incluida `20261223090000_vencimiento_fichas_basicas.sql` y su Cron de vencimiento.

En **Supabase → SQL Editor**, abrí una consulta nueva, pegá el contenido completo de:

`supabase/migrations/20261230100000_red_conecta.sql`

Ejecutalo **una sola vez**. No vuelvas a ejecutar las migraciones antiguas. El nuevo archivo crea la tabla privada de seguimientos con RLS, agrega los RPC de Red Conecta, incorpora los bloqueos al feed y retira los permisos de las acciones del slider y del manifiesto. No borra fichas, publicaciones ni cuentas. Los datos históricos del slider y del manifiesto se conservan sin acceso desde la interfaz retirada.

**No hay que crear ni volver a desplegar una Edge Function para esta actualización.** Se reutilizan `novedades` y `subir-foto` para publicaciones e imágenes, con sus validaciones y moderación actuales. La función `limpiar-fichas-basicas` y su Cron siguen siendo necesarios para la limpieza de vencidos.

## 2. GitHub: reemplazar los archivos

El ZIP de cambios conserva las rutas del repositorio. Copiá el contenido de `docs/` dentro de la carpeta `docs/` que ya tenés, reemplazando archivos del mismo nombre. Subí también la migración, las pruebas, `package.json`, este instructivo y el README a sus rutas correspondientes.

- `docs/conecta/` contiene la nueva Red Conecta, tanto para PC como para celular.
- `docs/novedades/` conserva los enlaces viejos y los redirige a Red Conecta.
- No cambies `docs/config.js`: sigue usando tu proyecto y tu clave publicable.
- No hace falta subir ni modificar `mobile/`, usar Expo ni generar un APK.
- El ZIP contiene cambios sobre el repo existente, no un proyecto independiente para reemplazar toda la carpeta.

GitHub Pages sigue publicando desde `main / docs`. Primero aplicá el SQL y después publicá los archivos web, para que la interfaz encuentre los RPC nuevos. Al terminar el despliegue, recargá el mapa y cerrá/abrí la PWA si ya la tenías instalada. El service worker usa una versión nueva para renovar los archivos de la interfaz.

## Comportamiento esperado

1. Registrarse en el mapa crea la ficha básica y su perfil de Red Conecta automáticamente. No hay botón para activar Conecta.
2. Si la sesión del mapa sigue vigente, el botón **Red Conecta** abre la red sin pedir otro correo/código. En otro navegador/dispositivo o con una sesión vencida, hay que iniciar sesión.
3. Si la ficha básica vence sin completarse y enviarse a revisión dentro de 7 días, desaparecen la ficha y su perfil, publicaciones, «me gusta» recibidos y dados, y seguimientos. Sus archivos entran en la limpieza automática ya existente. La cuenta de ingreso se conserva. Una ficha esperando revisión de MiDi está protegida.
4. La campanita de Red Conecta muestra nuevos seguidores, un contador de pendientes y acceso al perfil de quien te sigue. Los avisos son privados, se marcan como leídos al abrirlos y se actualizan cada 30 segundos mientras la página está visible. Un mismo par no genera avisos repetidos por seguir y dejar de seguir.
5. Inicio muestra el compositor y el feed de Comunidad. Se pueden seguir otros perfiles y ver sus publicaciones en **Siguiendo**.
6. Mi perfil toma la información de la ficha y muestra publicaciones y seguidores. No ofrece seguirse a sí mismo.
7. Un perfil público muestra **Seguir / Siguiendo**. Bloquear retira los seguimientos en ambas direcciones y oculta ambos perfiles/publicaciones entre sí dentro de Red Conecta.
8. El correo de ingreso sigue privado. Solo se muestra el correo público cargado en la ficha.
9. Texto e imágenes conservan los controles de seguridad actuales. Las imágenes con alertas siguen pendientes de Gestión; no se publican por cambiar la interfaz.
10. El acceso a Mi ficha queda dentro de Cuenta, sin un botón duplicado en el encabezado del mapa. Administradores moderan publicaciones y reportes; no crean perfiles propios ni siguen a otras cuentas desde Gestión.
11. El mapa abre sin animación, no tiene manifiesto ni su editor, muestra **Oferta laboral**, mantiene el selector de filtros y retira leyendas y conteos superpuestos. Se elimina la marca opcional OpenFreeMap; los créditos obligatorios de OpenMapTiles/OpenStreetMap quedan en un control de información que se compacta tras la lectura inicial.

## Comprobación técnica

- `npm install` y `npm test`: ciclo de vencimiento, creación automática del perfil, permisos reales de roles PostgreSQL, seguimientos idempotentes, bloqueo, moderación y paginación.
- `npm run test:edge`: pruebas del worker existente (requiere Deno).
- La revisión visual se hizo con datos aislados, en 360, 390, 768 y 1440 px. No se crearon cuentas ni publicaciones de prueba en Supabase de producción.
