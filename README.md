# Mapa Creativo de Misiones · MiDi

Directorio público de profesionales del diseño, talleres de producción, alquiler de equipos y espacios creativos de Misiones, impulsado por **MiDi · Misiones Diseña**. Incluye **Red Conecta**, una red de publicaciones y perfiles que se puede instalar como PWA.

**Actualización 2.10.0:** [cómo publicar Red Conecta sobre la instalación existente](ACTUALIZAR-RED-CONECTA.md).

- **Web publicada:** GitHub Pages, desde la carpeta [`docs/`](docs) de la rama `main`.
- **Datos, cuentas y archivos:** [Supabase](https://supabase.com) (base PostgreSQL, ingreso por código, almacenamiento privado y funciones del servidor).

---

## Qué incluye

**Mapa y directorio (público)**
- Mapa de la provincia con los puntos de cada ficha, filtros por rubro, localidad y herramienta, y un directorio en lista.
- **Buscador** que entiende sinónimos del rubro, plurales y errores de tipeo, y ordena por relevancia.
- Fichas con foto, galería, CV (profesionales), contactos y **recomendaciones** de otras fichas del mapa.
- Guardados y carrusel de publicidad. Créditos cartográficos en un control compacto.

**Cuentas (ingreso con código por correo)**
- Cada cuenta de la comunidad tiene una ficha. Al registrarse, se publica una ficha básica con nombre, localidad y rubro; tiene 7 días para completarse y enviarse a revisión. En ese momento ya existe su perfil en Red Conecta, sin otro registro ni activación. La espera de revisión está protegida.
- Con ficha aprobada se puede recomendar otras fichas, publicar **ofertas laborales** (empleo, proyectos, prácticas, colaboraciones) y postularse.
- Reportar fichas con contenido inadecuado (hasta 5 por día).

**Gestión (administradores, con segundo factor obligatorio)**
- Aprobar o pedir cambios en fichas y ofertas laborales, administrar la publicidad y moderar Red Conecta.
- Seguridad: imágenes moderadas automáticamente (sin alertas / revisión / bloqueadas), reportes, quitar recomendaciones y suspender cuentas.
- Ficha básica: al ingresar por primera vez, la persona aparece en el mapa con nombre, localidad y rubro (el nombre pasa una revisión automática). Tiene **7 días para completar y enviar la ficha a revisión**; la espera de MiDi está protegida. Si vence sin enviarla, se elimina la ficha y se conserva la cuenta. [Activación y pruebas](ACTUALIZAR-FICHAS-BASICAS.md). Enlace para sumarse directo: `…/midimap/?sumate` (el del QR).
- Estadísticas anónimas: visitas, fichas más vistas, contactos, lo más buscado y lo buscado que no está en el mapa.

**Red Conecta** ([`docs/conecta/`](docs/conecta))
- Inicio con foto, nombre, rubro, localidad y correo público de la ficha; cuadro para publicar texto, foto o enlace de video de YouTube, Vimeo o Instagram.
- Feed de Comunidad y Siguiendo; «me gusta», reportes y eliminación de publicaciones propias. Conserva las publicaciones anteriores.
- Mi perfil y perfil público con cuadrícula de publicaciones, cantidad de seguidores y botón Seguir en perfiles ajenos.
- Campanita con avisos privados de nuevos seguidores, contador de pendientes y acceso a sus perfiles.
- Comparte la sesión del mapa (`midi.auth.v2`): no vuelve a pedir correo ni código si la sesión sigue vigente en el mismo navegador. No se activa una participación aparte.
- El perfil proviene de la ficha: no hay otra copia para mantener. Si la ficha básica vence, se retiran también el perfil, sus publicaciones y seguimientos; los archivos se limpian con el worker existente. La cuenta de acceso se conserva.
- Se retira el slider. Los antiguos matches no se convierten en seguimientos; permanecen archivados sin exposición pública.
- `docs/novedades/` redirige a Red Conecta conservando enlaces a perfiles.

---

## Cómo está organizado

```
docs/                     La web (HTML, CSS y JavaScript, sin compilación)
  index.html              Página principal y política de seguridad (CSP)
  config.js               Conexión con Supabase (URL y clave publicable)
  app.js                  Mapa, directorio, filtros y fichas
  search.js               Buscador: diccionario de sinónimos y relevancia
  backend.js              Comunicación con Supabase y modo demostración
  account.js, profile-*   Cuenta, editor de ficha, fotos, galería y CV
  ratings.js              Recomendaciones entre fichas
  opportunities.js        Oferta laboral y postulaciones
  security.js, notifications.js, sponsors.js
  frame-guard.js          Impide que otra web muestre el mapa incrustado
  map-experience.css      Estilos principales (styles.css, media.css y security.css completan)
  data.js, assets/        Rubros, localidades, perfiles de ejemplo, logos, fuentes y librerías
  conecta/                Red Conecta (PWA): inicio, perfiles, publicaciones y seguimiento
supabase/
  migrations/             Estructura de la base, en orden de fecha
  functions/subir-foto/   Recibe, limpia y modera imágenes (fichas y publicidad)
  functions/subir-cv/     Recibe y limpia los CV en PDF
  functions/eliminar-ficha/  Borra una ficha con sus archivos, o la cuenta completa de una persona
  functions/crear-ficha-basica/  Revisa el nombre y publica la ficha básica al ingresar por primera vez
  functions/novedades/       Revisa el texto y publica en el muro de Novedades; borra publicaciones
  functions/limpiar-fichas-basicas/  Retira archivos de fichas vencidas, con autenticación de servicio
  schedules/                Activación del Cron de vencimiento y limpieza
  config.toml
```

**Librerías incluidas** (en `docs/assets/vendor/`, sin servicios externos): Leaflet (mapa), MapLibre GL 5 (mapa base vectorial) y supabase-js. El mapa base usa los datos abiertos de OpenFreeMap / OpenStreetMap.

---

## Probarlo en la computadora

La web no necesita compilación. Para verla con datos de ejemplo y cuentas de prueba:

1. En `docs/config.js` dejá `supabaseUrl` y `supabasePublishableKey` vacíos y poné `demoMode: true`. **No subas ese cambio.**
2. Desde la carpeta del proyecto:

   ```bash
   python -m http.server 8000 --directory docs
   ```

3. Abrí `http://localhost:8000`. En **Ingresar** aparecen cuentas de prueba (titular, cliente, organización y administrador). Los datos se guardan solo en ese navegador.

---

## Instalar desde cero

Estos pasos reconstruyen el proyecto completo en un Supabase nuevo.

1. **Base de datos.** En **SQL Editor**, ejecutá cada archivo de [`supabase/migrations/`](supabase/migrations) **en orden de nombre** (el número es la fecha). Cada uno se ejecuta una sola vez.

2. **Ingreso por código.** En **Authentication**:
   - Activá el proveedor **Email** y configurá un **SMTP** propio para enviar correos al público.
   - En la plantilla **Magic Link** (y en **Confirm signup**, si se usa) poné un código de un solo uso:

     ```html
     <p>Tu código para ingresar al Mapa creativo de Misiones es <strong>{{ .Token }}</strong>.</p>
     ```
   - En **URL Configuration**, poné como **Site URL** la dirección definitiva de la web.

3. **Funciones del servidor.** Con Node.js 20 o posterior, desde la carpeta del proyecto (la referencia es la parte anterior a `.supabase.co` en la URL):

   ```bash
   npx supabase login
   npx supabase functions deploy subir-foto --project-ref REFERENCIA
   npx supabase functions deploy subir-cv --project-ref REFERENCIA
   npx supabase functions deploy eliminar-ficha --project-ref REFERENCIA
   npx supabase functions deploy crear-ficha-basica --project-ref REFERENCIA
   npx supabase functions deploy novedades --project-ref REFERENCIA
   npx supabase functions deploy limpiar-fichas-basicas --project-ref REFERENCIA
   ```

4. **Secreto de moderación.** En **Edge Functions → Secrets**, cargá `OPENAI_API_KEY` (ver [Secretos](#secretos-y-claves)). Sin ella las fotos se suben igual, pero quedan *pendientes de análisis* para revisión manual.

5. **Conectar la web.** En [`docs/config.js`](docs/config.js) poné la URL `https://REFERENCIA.supabase.co` y la clave publicable `sb_publishable_…`. Actualizá también esa dirección en la política de seguridad de `docs/index.html` (`img-src` y `connect-src`).

6. **Cuenta administradora.** Ingresá una vez con esa cuenta desde la web, copiá su ID en **Authentication → Users** y ejecutá:

   ```sql
   insert into midi_privado.administradores (usuario)
   values ('UUID_DE_LA_CUENTA'::uuid)
   on conflict (usuario) do nothing;
   ```

   Desde **Cuenta → Gestión**, esa persona configura su autenticador (TOTP). Sin segundo factor, la base no permite moderar.

7. **Publicar.** En GitHub, **Settings → Pages → Deploy from a branch**, rama `main`, carpeta **`/docs`**.

8. **Vencimiento de fichas básicas.** Configurá Vault y el Cron como indica [la guía de activación](ACTUALIZAR-FICHAS-BASICAS.md). Este paso retira fichas básicas vencidas y limpia sus archivos automáticamente.

---

## Secretos y claves

Los valores **nunca** van en el repo. Se guardan en un gestor de contraseñas de MiDi.

| Nombre | Dónde se carga | Para qué |
|---|---|---|
| `OPENAI_API_KEY` | Supabase → Edge Functions → Secrets | Moderación automática de imágenes en `subir-foto` |
| `SUPABASE_URL`, claves publicable y secreta | Las pone Supabase solo | Las usan las funciones del servidor |
| Clave publicable `sb_publishable_…` | `docs/config.js` (es pública por diseño) | Conexión de la web con Supabase |
| Contraseña de la base | Supabase → Project Settings → Database | Solo para respaldos con la herramienta de Supabase |
| SMTP (usuario y contraseña) | Supabase → Authentication → SMTP | Envío de los códigos de ingreso |

Si una clave se filtra, se crea una nueva en el servicio correspondiente y se reemplaza.

---

## Publicar cambios

1. Modificá los archivos en `docs/` (o agregá una migración nueva en `supabase/migrations/` con fecha posterior a la última).
2. Si cambiaste un `.js` o `.css`, subí su número de versión en `docs/index.html` (por ejemplo `app.js?v=2.9.24` → `?v=2.9.25`), así los navegadores no usan la copia vieja.
3. Las migraciones nuevas se ejecutan **una vez** en el SQL Editor de Supabase.
4. Commit y push a `main`. GitHub Pages publica en uno o dos minutos.

---

## Personalizar

- **Sinónimos del buscador:** al principio de [`docs/search.js`](docs/search.js). Cada línea es un grupo de palabras equivalentes; con `~` adelante, la palabra funciona en un solo sentido (para palabras muy comunes).
- **Incrustar el mapa en un sitio propio:** agregá su origen (por ejemplo `https://midi.ar`) a `PERMITIDOS` en [`docs/frame-guard.js`](docs/frame-guard.js).
- **Colores y textos del globo:** en [`docs/globe-intro.js`](docs/globe-intro.js) y la sección *Intro del globo* de `docs/map-experience.css`.

---

## Seguridad

**Ya aplicado**
- Permisos controlados en la base: tablas privadas con RLS, funciones con permisos explícitos y validación de cada dato en el servidor.
- Segundo factor obligatorio para Gestión. Límites de uso en fotos, CV, oportunidades y reportes.
- Imágenes y CV limpiados en el servidor (se guarda una copia nueva, nunca el original) y almacenamiento privado con enlaces temporales.
- Política de seguridad de contenido (CSP) con lista cerrada de sitios, y protección contra el encuadre en otras webs.
- Recomendaciones firmadas por fichas aprobadas (no se pueden inflar con cuentas falsas).
- CAPTCHA (Cloudflare Turnstile) al pedir el código de ingreso. La clave del sitio está en `docs/captcha.js`; la secreta, en Supabase → Authentication → Attack Protection.
- Eliminación completa: al borrar su ficha, el titular borra también sus archivos y su cuenta. Política de privacidad en `docs/privacidad.html`, con registro de qué versión aceptó cada cuenta.

**Pendiente**
- Doble factor en los correos asociados a GitHub y Supabase.
- Cuentas a nombre de MiDi (organizaciones de GitHub y Supabase con miembros).
- Respaldos: revisar el plan de Supabase y hacer copias periódicas.
- Completar los datos marcados en la política de privacidad y que la revise alguien con conocimiento legal.
- Con dominio propio: limitar el origen permitido (`Access-Control-Allow-Origin`) en `subir-foto` y `subir-cv`.

---

## Migración a Hostinger

La web es estática: se puede publicar en el hosting de Hostinger sin cambios, y **Supabase sigue igual**.

1. Publicar el contenido de `docs/` (Hostinger permite conectar el repo de GitHub desde hPanel → Git).
2. Agregar un `.htaccess` con HTTPS obligatorio y cabeceras de seguridad (`Content-Security-Policy` con `frame-ancestors`, `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`).
3. En Supabase, cambiar la **Site URL** y las URL de redirección al dominio nuevo.
4. En `subir-foto` y `subir-cv`, reemplazar `Access-Control-Allow-Origin: *` por el dominio nuevo y volver a publicarlas.
5. Activar doble factor en Hostinger y en el registro del dominio.

---

Powered by [Laion](https://laiondi.github.io/laiondesignstudio/).
