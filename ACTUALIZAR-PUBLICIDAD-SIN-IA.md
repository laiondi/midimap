# Publicidad de Gestión sin análisis automático · 2.10.3

Este parche se aplica sobre los archivos actuales de Red Conecta / Empleo. No hace falta volver a subir todo el proyecto ni ejecutar migraciones anteriores.

## Qué cambia

- Las imágenes que sube Gestión a Publicidad quedan listas para usar, sin casilla de consentimiento de IA, sin consulta a OpenAI y sin pedir otra aprobación de la imagen.
- La base exige administrador con segundo factor. Un usuario común no puede saltarse el análisis enviando un encabezado que diga «publicidad».
- Se mantienen el tamaño máximo, los formatos permitidos, la comprobación y limpieza de píxeles, los límites de carga, el almacenamiento privado y el registro de quién habilitó el archivo. Los PNG conservan la transparencia.
- Las fotos de fichas, galerías y publicaciones de usuarios siguen pasando por OpenAI. Una respuesta incompleta o un error deja la imagen pendiente y privada; una imagen bloqueada sigue bloqueada.
- Si el servicio falla, Seguridad distingue clave inválida, falta de permisos, cuota insuficiente, límite de solicitudes, tiempo de espera, conexión o respuesta incompleta. No se muestran ni registran claves ni imágenes en esos diagnósticos.

## Aplicar el parche, en este orden

1. **Supabase → SQL Editor:** ejecutá una sola vez el archivo completo `supabase/migrations/20261230120000_publicidad_gestion_directa.sql`. No borra fichas, anuncios ni imágenes. Tampoco aprueba automáticamente anuncios antiguos pendientes.
2. **Supabase → Edge Functions → subir-foto → Code:** reemplazá el contenido de `index.ts` por `supabase/functions/subir-foto/index.ts` de este parche y volvé a desplegar **la función existente subir-foto**. El archivo sigue llamándose `index.ts`. No crees otra función. Este punto de entrada es un único archivo; no necesita archivos auxiliares nuevos.
3. **GitHub:** reemplazá los archivos de `docs/` incluidos en el parche, conservando sus rutas. Publicá también la migración y la función en sus carpetas del repo para conservar el historial. `docs/config.js` se mantiene tal como lo tenés.
4. Recargá el mapa después del despliegue de GitHub Pages. Los scripts modificados usan una versión nueva para renovar la caché.

Si usás la CLI, el paso 2 equivale a ejecutar desde la raíz del repo:

```sh
npx supabase functions deploy subir-foto --project-ref faqjeeyeestvbaxrmzwu
```

No cambia la clave de OpenAI ni la configuración SMTP. No hay una nueva función adicional que debas crear. No cambia la configuración de autenticación JWT de subir-foto.

## Comprobarlo

- Desde Gestión → Publicidad, creá un anuncio y subí un logo PNG con transparencia. No aparece una autorización de IA. Al terminar debe decir «Imagen cargada y lista para usar». Guardá el anuncio con Mostrar en el carrusel activado para verlo publicado.
- Si quedó un logo anterior pendiente por un fallo del análisis, entrá a Gestión → Seguridad y usá **Recuperar imagen de publicidad**. Se recupera el archivo, se valida y se habilita sin OpenAI. Después volvé al anuncio y guardalo. También podés cargar nuevamente el logo desde Publicidad.
- Desde una cuenta de usuario, subí una imagen normal a su ficha o publicación. Debe seguir requiriendo el consentimiento y pasar por el análisis. La publicidad no modifica ese recorrido.
- Si la prueba de usuario falla, abrí Gestión → Seguridad y revisá **Señales**: el nuevo mensaje permite distinguir el motivo. Las imágenes con análisis pendiente no se pueden publicar ni aprobar como si hubieran superado el análisis.

## Validación y alcance

Las pruebas de base de datos aplican las migraciones reales y comprueban administrador/segundo factor, publicación del anuncio y denegación de la excepción a fotos de usuarios. Las pruebas de la función ejecutan el manejador real con solicitudes simuladas a Auth, Storage y OpenAI: publicidad sin clave, PNG transparente, archivos falsos, autorización rechazada, fotos de usuarios sin alertas, bloqueo, errores del proveedor y recuperación de anuncios anteriores.

Estas pruebas comprueban el código y sus permisos. No certifican que la clave ni el proveedor de la instalación publicada estén funcionando: eso requiere una carga real o consultar los registros del proyecto. La clave privada nunca se incluye en este parche.

```sh
npm test
npm run test:edge
```

El segundo comando requiere Deno. La función usa el endpoint oficial de moderación y el modelo `omni-moderation-latest`: <https://developers.openai.com/api/docs/guides/moderation>.
