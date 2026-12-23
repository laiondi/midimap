"use strict";

const connectionMode = modoDelMapa();
const backend = connectionMode === "demo" ? backendDemo()
  : connectionMode === "conectado" && window.supabase ? backendSupabase() : null;

const accessDialog = byId("account-dialog");
const editorDialog = byId("editor-dialog");
const managementPanel = byId("management-panel");
const editorForm = byId("draft-form");
const ownerFields = [
  "tipo_perfil", "nombre", "categoria", "localidad", "servicios", "descripcion", "web", "correo_publico",
  "whatsapp", "telefono", "red_social", "procesos", "materiales", "escala_produccion",
  "direccion", "latitud", "longitud",
];
const statusNames = {
  borrador: "Borrador", en_revision: "En revisión", correcciones: "Con correcciones",
  publicada: "Publicada", pausada: "Pausada",
};

let sessionUser = null;
let canManage = false;
let accessIntent = "account";
let accessCodeEmail = "";
let ownerDraft = null;
let ownerPhoto = "";
let ownerGallery = [];
let ownerCv = "";
let ownerMediaRequest = 0;
let ownerPublic = false;
let ownerBasic = false;
let ownerBasicDeadline = null;
let pendingJoin = null;
let reviewQueue = [];
let reviewSelection = null;
let adminView = "resumen";
let mfaFactors = null;
let mfaFactorId = null;
let sessionVersion = 0;
let lastSessionApplied = 0;
let catalogVersion = 0;
const busyPanels = new Set();
let ownerEditorBaseline = null;

function ownerEditorSnapshot() {
  return JSON.stringify({
    fields: ownerFields.map((field) => editorForm.elements.namedItem(field).value),
    consent: byId("draft-consent").checked,
    tools: ownerTools,
    pendingTool: byId("draft-tool").value,
    photo: ownerPhoto,
    gallery: ownerGallery,
    cv: ownerCv,
  });
}

function hasUnsavedOwnerChanges() {
  return editorDialog.open && ownerEditorBaseline !== null
    && ownerEditorSnapshot() !== ownerEditorBaseline;
}

function canCloseOwnerEditor() {
  if (busyPanels.has(editorDialog)) {
    feedback("editor-message", "Esperá a que termine la operación antes de cerrar la ficha.");
    return false;
  }
  return !hasUnsavedOwnerChanges()
    || confirm("¿Cerrar la ficha y descartar los cambios sin guardar? Para seguir completándola, elegí Cancelar.");
}

select('form[method="dialog"]', editorDialog).addEventListener("submit", (event) => {
  if (!canCloseOwnerEditor()) event.preventDefault();
});
editorDialog.addEventListener("cancel", (event) => {
  if (!canCloseOwnerEditor()) event.preventDefault();
});
window.addEventListener("beforeunload", (event) => {
  if (!hasUnsavedOwnerChanges() && !(editorDialog.open && busyPanels.has(editorDialog))) return;
  event.preventDefault();
  event.returnValue = "";
});

function feedback(id, message = "", error = false) {
  const element = byId(id);
  element.textContent = message;
  element.classList.toggle("is-error", error);
  element.hidden = !message;
}

// Versión vigente de privacidad.html. Si la política cambia, subí este número y agregalo en la base.
const PRIVACY_POLICY_VERSION = "2";

async function refreshBasicDeadline() {
  const user = sessionUser?.id;
  const data = user && !canManage ? await backend.basicDeadline().catch(() => null) : null;
  if (user !== sessionUser?.id) return;
  ownerBasicDeadline = MidiBasicProfile.received(data);
  MidiBasicProfile.paint(byId("account-basic-deadline"), ownerBasicDeadline);
  MidiBasicProfile.paint(byId("editor-basic-deadline"), ownerBasicDeadline);
}

function readableError(error, fallback) {
  const messages = {
    otp_expired: "El código venció o es incorrecto. Pedí uno nuevo.",
    over_email_send_rate_limit: "Esperá un momento antes de solicitar otro código.",
    captcha_failed: "No se pudo completar la verificación anti-bots. Recargá la página y probá de nuevo.",
    validation_failed: "Revisá los datos ingresados.",
    "23514": "Revisá el formato y el largo de los datos.",
    "23503": "Seleccioná una localidad y un rubro de la lista.",
  };
  if (messages[error?.code]) return messages[error.code];
  if (["P0001", "42501"].includes(error?.code) && typeof error.message === "string"
    && error.message.length < 200 && !/permission denied/i.test(error.message)) return error.message;
  return error?.name === "Error" && error.message ? error.message : fallback;
}

function showPanel(dialog) {
  for (const opened of selectAll("dialog[open]")) {
    if (opened !== dialog) opened.close();
  }
  if (!dialog.open) {
    dialog.showModal();
    dialog.scrollTop = 0;
  }
}

async function runAction(dialog, messageId, task, fallback) {
  if (busyPanels.has(dialog)) return;
  busyPanels.add(dialog);
  dialog.setAttribute("aria-busy", "true");
  feedback(messageId);
  const submitButtons = selectAll('button[type="submit"]', dialog).filter((button) => button.form?.method !== "dialog");
  for (const button of submitButtons) button.disabled = true;
  if (dialog === editorDialog) byId("draft-fields").disabled = true;
  try {
    await task();
  } catch (error) {
    feedback(messageId, readableError(error, fallback), true);
  } finally {
    busyPanels.delete(dialog);
    dialog.removeAttribute("aria-busy");
    for (const button of submitButtons) button.disabled = false;
    if (dialog === editorDialog) editorStatus();
  }
}

async function refreshDirectory() {
  const request = ++catalogVersion;
  if (!backend) {
    setCatalog([], "Completá la conexión con Supabase en config.js.");
    return;
  }
  try {
    const results = await backend.publicList();
    if (request === catalogVersion) {
      setCatalog(results);
      openLinkedRating();
    }
  } catch {
    if (request === catalogVersion) setCatalog([], "Revisá la conexión y volvé a intentar.");
  }
}

function paintAccountNav() {
  const account = byId("account-button");
  const join = byId("join-button");
  const label = sessionUser ? "Cuenta" : "Ingresar";
  account.querySelector("span").textContent = label;
  account.setAttribute("aria-label", label);
  join.querySelector("span").textContent = sessionUser ? "Mi ficha" : "Sumá tu perfil";
  join.querySelector("use").setAttribute("href", sessionUser ? "#i-user" : "#i-plus");
  join.hidden = canManage;
  byId("account-profile-button").hidden = canManage;
  for (const button of selectAll('.header-nav [data-section]:not([data-section="management"])')) button.hidden = canManage;
  byId("management-nav").hidden = !canManage;
  byId("opportunities-nav").hidden = canManage || !communityContext?.ficha;
  byId("review-button").hidden = !canManage;
  // En Gestión no se muestran Conecta, la publicidad ni el pie de página.
  document.documentElement.classList.toggle("is-gestion", canManage);
  // Gestión no ve la intro del planeta: si está en pantalla se saltea, y en las próximas visitas no aparece.
  try { if (canManage) localStorage.setItem("midi.gestion", "1"); else if (sessionUser) localStorage.removeItem("midi.gestion"); } catch { /* sin almacenamiento */ }
  if (canManage) document.querySelector(".globe-intro-skip")?.click();
}

async function refreshSession() {
  const request = ++sessionVersion;
  if (!backend) return;
  const account = await backend.user();
  const context = account ? await backend.context().catch(() => null) : null;
  if (request < lastSessionApplied) return;
  lastSessionApplied = request;
  const previousUser = sessionUser?.id;
  if (previousUser !== account?.id) clearSafety(!previousUser && Boolean(account) && accessIntent === "report");
  const wasAdmin = canManage;
  if (sessionUser?.id && sessionUser.id !== account?.id) {
    ownerDraft = null;
    ownerPhoto = "";
    ownerGallery = [];
    ownerCv = "";
    ownerMediaRequest++;
    byId("owner-gallery-slots").replaceChildren();
    byId("owner-cv-slot").replaceChildren();
    ownerPublic = false; ownerBasic = false;
    ownerBasicDeadline = null;
    MidiBasicProfile.paint(byId("account-basic-deadline"), null);
    MidiBasicProfile.paint(byId("editor-basic-deadline"), null);
    reviewSelection = null;
    reviewQueue = [];
    fillOwnerForm();
    byId("owner-photo-slot").replaceChildren();
    byId("review-list").replaceChildren();
    byId("review-contents").replaceChildren();
    byId("sponsor-list").replaceChildren();
    clearSponsorEditor();
    clearManifestoEditor();
    clearCommunity();
    configureNotifications(false);
    adminView = "resumen";
    accessCodeEmail = "";
    if (editorDialog.open) editorDialog.close();
    if (state.section === "management") setSection("explore");
  }
  sessionUser = account;
  canManage = Boolean(account && context?.es_administrador);
  paintAccountNav();
  if (account && !canManage) void refreshCommunity();
  configureNotifications(Boolean(context?.puede_moderar));
  if (!sessionUser && state.section === "opportunities") setSection("explore");
  if (!canManage && state.section === "management") setSection("explore");
  if (canManage && (!wasAdmin || previousUser !== account?.id)) void showReview();
}

async function showAccess(intent = "account", clearCode = true) {
  accessIntent = intent;
  if (clearCode) {
    accessCodeEmail = "";
    byId("verify-code-form").reset();
  }
  feedback("account-message");
  showPanel(accessDialog);
  const demo = backend?.mode === "demo";
  byId("demo-access").hidden = !demo || Boolean(sessionUser);
  for (const button of selectAll("[data-demo-login]", accessDialog)) {
    button.hidden = intent === "recommend" && button.dataset.demoLogin !== "titular";
  }
  byId("signed-in-access").hidden = !sessionUser;
  byId("delete-account-row").hidden = !sessionUser || canManage;
  byId("send-code-form").hidden = !backend || demo || Boolean(sessionUser) || Boolean(accessCodeEmail);
  byId("verify-code-form").hidden = !accessCodeEmail || Boolean(sessionUser) || demo;
  if (!byId("send-code-form").hidden && window.MidiCaptcha) void MidiCaptcha.render(byId("login-captcha"));
  const titles = { opportunities: "Ingresá a Oportunidades", profile: "Sumá tu perfil", recommend: "Ingresá para recomendar", review: "Ingresá para gestionar", report: "Ingresá para reportar", account: "Ingresá" };
  byId("account-title").textContent = sessionUser ? "Tu cuenta" : titles[intent];
  if (!backend) {
    byId("account-help").textContent = "La conexión con Supabase todavía requiere configuración.";
  } else if (sessionUser) {
    const userId = sessionUser.id;
    byId("account-help").textContent = sessionUser.email || "Sesión iniciada";
    try {
      const context = await backend.context();
      if (sessionUser?.id === userId) {
        canManage = Boolean(context.es_administrador);
        paintAccountNav();
        await refreshBasicDeadline();
      }
    } catch {
      feedback("account-message", "No se pudieron consultar los permisos de la cuenta.", true);
    }
  } else if (demo) {
    byId("account-help").textContent = intent === "recommend" ? "Usá la cuenta de titular de prueba. Para recomendar, su ficha tiene que estar aprobada."
      : "Probá el directorio con cuentas de ejemplo. Los cambios quedan en este navegador.";
  } else if (accessCodeEmail) {
    byId("account-help").textContent = "Te enviamos un código a " + accessCodeEmail + ".";
  } else {
    byId("account-help").textContent = "Ingresá con un código que enviamos a tu correo.";
  }
}

function isInputValid(model, sending) {
  for (const field of ownerFields) editorForm.elements.namedItem(field).removeAttribute("aria-invalid");
  const invalid = (field, message) => {
    const input = editorForm.elements.namedItem(field);
    input.setAttribute("aria-invalid", "true");
    input.focus();
    throw Error(message);
  };
  const limits = { nombre: 70, servicios: 160, descripcion: 1200, web: 300, red_social: 300,
    correo_publico: 160, procesos: 160, materiales: 160, escala_produccion: 90, direccion: 150 };
  for (const [field, limit] of Object.entries(limits)) {
    if (model[field].length > limit) invalid(field, "El campo supera el máximo de " + limit + " caracteres.");
  }
  if (model.categoria && !Object.hasOwn(categories, model.categoria)) invalid("categoria", "Elegí un rubro de la lista.");
  if (model.localidad && !Object.hasOwn(towns, model.localidad)) invalid("localidad", "Elegí una localidad de la lista.");
  for (const field of ["web", "red_social"]) {
    if (model[field] && !isPublicLink(model[field])) invalid(field, "Ingresá un enlace completo y válido que empiece con https://, sin credenciales ni espacios.");
  }
  if (model.correo_publico && !safeMailto(model.correo_publico)) invalid("correo_publico", "Ingresá un correo comercial válido, como contacto@ejemplo.com.");
  for (const field of ["telefono", "whatsapp"]) {
    if (model[field] && !publicPhone(model[field])) invalid(field, "Ingresá un número de 8 a 15 dígitos con código de país y de área, por ejemplo +54 9 376 4123456.");
  }
  if (model.latitud !== null || model.longitud !== null) {
    if (!Number.isFinite(model.latitud) || !Number.isFinite(model.longitud)
      || model.latitud < -28.4 || model.latitud > -25.3 || model.longitud < -56.3 || model.longitud > -53.3) {
      invalid("latitud", "Ingresá las dos coordenadas dentro de la zona de Misiones.");
    }
  }
  if (!sending) return;
  if (model.nombre.length < 2) invalid("nombre", "El nombre es obligatorio y debe tener al menos 2 caracteres.");
  if (!model.categoria) invalid("categoria", "Elegí la rama o rubro de tu ficha.");
  if (!model.localidad) invalid("localidad", "Elegí la localidad de tu ficha.");
  if (model.servicios.length < 5) invalid("servicios", "Describí tus servicios o qué fabricás con al menos 5 caracteres.");
  if (model.descripcion.length < 20) invalid("descripcion", "La descripción es obligatoria y debe tener al menos 20 caracteres.");
  if (![model.web, model.red_social, model.telefono, model.whatsapp, model.correo_publico].some(Boolean)) {
    invalid("correo_publico", "Agregá al menos un contacto: correo, teléfono, WhatsApp, sitio web o red social.");
  }
  if (!model.acepta_publicar) {
    byId("draft-consent").focus();
    throw Error("La autorización para publicar es obligatoria para enviar la ficha a revisión.");
  }
}

function ownerModel() {
  const model = {};
  for (const field of ownerFields) model[field] = editorForm.elements.namedItem(field).value.trim();
  for (const field of ["telefono", "whatsapp"]) model[field] = normalizePhone(model[field]);
  model.correo_publico = model.correo_publico.replace(/^mailto:/i, "");
  if (categories[model.categoria]?.group !== "produccion") {
    model.procesos = model.materiales = model.escala_produccion = "";
  }
  commitToolInput();
  model.herramientas = MidiProfileFields.tools(ownerTools);
  model.latitud = model.latitud ? Number(model.latitud) : null;
  model.longitud = model.longitud ? Number(model.longitud) : null;
  model.acepta_publicar = byId("draft-consent").checked;
  model.foto_ruta = ownerPhoto || null;
  model.galeria_rutas = [...ownerGallery];
  model.cv_ruta = model.tipo_perfil === "profesional" ? ownerCv || null : null;
  return model;
}

function editorStatus() {
  const reviewing = ownerDraft?.estado === "en_revision";
  const busy = busyPanels.has(editorDialog);
  byId("draft-fields").disabled = reviewing || busy;
  byId("draft-save").hidden = reviewing;
  byId("draft-submit").hidden = reviewing;
  byId("draft-submit").disabled = busy;
  byId("draft-save").disabled = busy;
  byId("draft-photo").disabled = reviewing || busy;
  byId("draft-withdraw").hidden = !reviewing;
  byId("draft-pause").hidden = !ownerPublic;
  byId("draft-delete").hidden = !ownerDraft?.id;
  MidiBasicProfile.paint(byId("editor-basic-deadline"), ownerBasicDeadline);
  byId("remove-photo").hidden = !ownerPhoto;
  updateMediaControls();
  const status = byId("editor-status");
  status.replaceChildren();
  const current = document.createElement("span");
  current.textContent = statusNames[ownerDraft?.estado] || "Borrador";
  status.append(current);
  if (ownerBasic) {
    current.textContent = ownerDraft?.estado === "publicada" ? "Ficha básica en el mapa" : current.textContent;
    const basic = document.createElement("span");
    basic.className = "is-public";
    basic.textContent = "En el mapa se ven solo tu nombre, localidad y rubro. Completá la ficha y enviala a revisión para mostrar todo.";
    status.append(basic);
  } else if (ownerPublic && ownerDraft?.estado !== "publicada") {
    const published = document.createElement("span");
    published.className = "is-public";
    published.textContent = "Hay una versión visible en el mapa";
    status.append(published);
  }
  const note = byId("review-note");
  note.hidden = !ownerDraft?.nota_revision;
  note.textContent = ownerDraft?.nota_revision || "";
  byId("photo-help").textContent = ownerDraft?.id ? "Una imagen JPG, PNG o WebP."
    : "Una imagen JPG, PNG o WebP. Al subirla se guarda un borrador de tu ficha.";
}

function updateProductionFields() {
  const production = categories[byId("draft-category").value]?.group === "produccion";
  byId("production-fields").hidden = !production;
  byId("draft-services-label").textContent = production ? "Qué fabricás" : "Servicios que ofrecés";
  byId("draft-services").placeholder = production ? "Ej. Exhibidores y mobiliario comercial" : "Ej. Diseño de mobiliario a medida";
}

function fillOwnerForm() {
  editorForm.reset();
  for (const field of ownerFields) editorForm.elements.namedItem(field).value = ownerDraft?.[field] ?? (field === "tipo_perfil" ? "profesional" : "");
  byId("draft-consent").checked = Boolean(ownerDraft?.acepta_publicar);
  setOwnerTools(ownerDraft?.herramientas || []);
  fillOwnerLocation();
  select(".location-details", editorForm).open = Boolean(ownerDraft?.direccion || ownerDraft?.latitud);
  updateProductionFields();
  updateMediaControls();
  ownerEditorBaseline = ownerEditorSnapshot();
}

async function paintOwnerPhoto() {
  const slot = byId("owner-photo-slot");
  const path = ownerPhoto;
  slot.replaceChildren();
  if (!path) return;
  try {
    const src = await backend.photoUrl(path);
    if (ownerPhoto !== path || !src) return;
    const img = new Image();
    img.src = src;
    img.alt = "Foto de portada de tu ficha";
    slot.replaceChildren(img);
  } catch {
    if (ownerPhoto === path) feedback("editor-message", "No se pudo cargar la vista previa de la foto.", true);
  }
}

// Cuántas personas abrieron y contactaron la ficha en los últimos 30 días.
async function paintOwnerStats(visible) {
  const box = byId("owner-stats");
  box.hidden = true;
  if (!visible || !backend?.myMetrics) return;
  try {
    const stats = await backend.myMetrics();
    const vistas = Number(stats?.vistas || 0), contactos = Number(stats?.contactos || 0);
    byId("owner-stats-views").textContent = vistas.toLocaleString("es-AR");
    byId("owner-stats-contacts").textContent = contactos.toLocaleString("es-AR");
    box.hidden = false;
  } catch { /* Si no se pueden leer, no se muestran. */ }
}

async function showEditor() {
  if (canManage) return showReview();
  if (!sessionUser) {
    await showAccess("profile");
    return;
  }
  ownerEditorBaseline = ownerEditorSnapshot();
  showPanel(editorDialog);
  const ownerId = sessionUser.id;
  await runAction(editorDialog, "editor-message", async () => {
    const draft = await backend.ownerDraft(ownerId);
    const visible = draft?.id ? await backend.publicVisible(draft.id) : false;
    if (sessionUser?.id !== ownerId) return;
    ownerDraft = draft;
    ownerPhoto = draft?.foto_ruta || "";
    ownerGallery = [...(draft?.galeria_rutas || [])];
    ownerCv = draft?.cv_ruta || "";
    ownerPublic = visible;
    ownerBasic = visible ? await backend.publicBasic(draft.id).catch(() => false) : false;
    await refreshBasicDeadline();
    byId("image-moderation-consent").checked = false;
    void refreshImageConsent();
    void loadOwnImageSafety();
    fillOwnerForm();
    void paintOwnerStats(visible);
    await Promise.all([paintOwnerPhoto(), paintOwnerMedia()]);
  }, "No se pudo cargar tu ficha. Volvé a abrirla.");
}

function updateMediaControls() {
  const reviewing = ownerDraft?.estado === "en_revision";
  const locked = reviewing || busyPanels.has(editorDialog);
  const professional = byId("draft-type").value === "profesional";
  byId("draft-gallery").disabled = locked || ownerGallery.length >= 4;
  byId("gallery-status").textContent = ownerGallery.length + " de 4 imágenes.";
  byId("cv-section").hidden = !professional;
  byId("draft-cv").disabled = locked || !professional;
  byId("remove-cv").hidden = !ownerCv;
  byId("cv-status").textContent = ownerCv ? "CV cargado. Guardá el borrador para conservar los cambios." : "Todavía no agregaste un CV.";
}

async function paintOwnerMedia() {
  const request = ++ownerMediaRequest;
  const user = sessionUser?.id;
  const paths = [...ownerGallery];
  const cv = ownerCv;
  const slot = byId("owner-gallery-slots");
  slot.replaceChildren();
  byId("owner-cv-slot").replaceChildren();
  updateMediaControls();
  const [images, document] = await Promise.all([
    Promise.all(paths.map(path => backend.photoUrl(path).catch(() => ""))),
    cv && byId("draft-type").value === "profesional" ? backend.cvUrl(cv).catch(() => "") : "",
  ]);
  if (request !== ownerMediaRequest || sessionUser?.id !== user) return;
  paths.forEach((path, index) => {
    const figure = documentCreate("figure");
    const src = MidiProfileMedia.imageUrl(images[index], backend.mode === "demo");
    if (src) {
      const image = new Image(); image.src = src; image.alt = "Imagen " + (index + 1) + " de tu galería";
      figure.append(image);
    } else {
      const text = documentCreate("p"); text.textContent = "No se pudo cargar la imagen " + (index + 1); figure.append(text);
    }
    const controls = documentCreate("figcaption");
    const label = documentCreate("label"); label.className = "gallery-replace"; label.textContent = "Reemplazar imagen " + (index + 1);
    const input = documentCreate("input"); input.type = "file"; input.accept = "image/jpeg,image/png,image/webp"; input.dataset.galleryReplace = index;
    label.append(input);
    const remove = documentCreate("button"); remove.type = "button"; remove.className = "text-button danger-link";
    remove.dataset.galleryRemove = index; remove.textContent = "Quitar imagen " + (index + 1);
    controls.append(label, remove); figure.append(controls); slot.append(figure);
  });
  byId("owner-cv-slot").innerHTML = MidiProfileMedia.cvMarkup(document, true, backend.mode === "demo");
  updateMediaControls();
}
const documentCreate = tag => document.createElement(tag);

async function paintReviewMedia(entry) {
  const user = sessionUser?.id;
  const slot = byId("review-media");
  try {
    const media = await backend.profileMedia(entry);
    if (reviewSelection !== entry || sessionUser?.id !== user || !slot?.isConnected) return;
    slot.innerHTML = MidiProfileMedia.galleryMarkup(media.galleryUrls, entry.nombre, backend.mode === "demo") +
      MidiProfileMedia.cvMarkup(media.cvUrl, entry.tipo_perfil === "profesional", backend.mode === "demo");
    if (media.incomplete) {
      const text = documentCreate("p"); text.className = "field-help"; text.textContent = "No se pudieron cargar todos los archivos. Volvé a abrir la solicitud antes de resolverla."; slot.append(text);
    }
  } catch { if (reviewSelection === entry && sessionUser?.id === user && slot?.isConnected) slot.textContent = "No se pudieron cargar los archivos. Volvé a abrir la solicitud."; }
}

async function uploadGallery(files, replacement = null) {
  if (!files.length || !sessionUser || busyPanels.has(editorDialog)) return;
  const ownerId = sessionUser?.id;
  let draftId = ownerDraft?.id;
  if (replacement === null && files.length + ownerGallery.length > 4) { feedback("editor-message", "La galería admite hasta 4 imágenes. Quitá alguna o elegí menos archivos.", true); return; }
  await runAction(editorDialog, "editor-message", async () => {
    if (!await ensureOwnerDraft()) return;
    draftId = ownerDraft.id;
    try {
      for (const file of files) {
        const image = await convertirFoto(file);
        if (sessionUser?.id !== ownerId || ownerDraft?.id !== draftId) return;
        const path = await backend.upload(image, "ficha", await imagesAuthorized("image-moderation-consent"));
        if (sessionUser?.id !== ownerId || ownerDraft?.id !== draftId) return;
        if (replacement === null) ownerGallery.push(path); else ownerGallery[replacement] = path;
      }
      feedback("editor-message", "Guardá el borrador para conservar las imágenes de la galería.");
    } finally { if (sessionUser?.id === ownerId && ownerDraft?.id === draftId) { await paintOwnerMedia(); await loadOwnImageSafety(); } }
  }, "No se pudo subir la imagen de la galería.");
}

byId("draft-gallery").addEventListener("change", event => {
  const files = Array.from(event.target.files || []); event.target.value = ""; void uploadGallery(files);
});
byId("owner-gallery-slots").addEventListener("change", event => {
  const index = Number(event.target.dataset.galleryReplace), file = event.target.files?.[0]; event.target.value = "";
  if (file && Number.isInteger(index) && index >= 0 && index < ownerGallery.length) void uploadGallery([file], index);
});
byId("owner-gallery-slots").addEventListener("click", event => {
  const button = event.target.closest("[data-gallery-remove]");
  if (!button || busyPanels.has(editorDialog) || ownerDraft?.estado === "en_revision") return;
  const index = Number(button.dataset.galleryRemove);
  if (!Number.isInteger(index) || index < 0 || index >= ownerGallery.length) return;
  ownerGallery.splice(index, 1); void paintOwnerMedia(); feedback("editor-message", "Guardá el borrador para conservar el cambio.");
});
byId("draft-cv").addEventListener("change", event => {
  const file = event.target.files?.[0]; event.target.value = "";
  if (!file || !sessionUser || busyPanels.has(editorDialog)) return;
  const ownerId = sessionUser?.id;
  let draftId = ownerDraft?.id;
  void runAction(editorDialog, "editor-message", async () => {
    if (file.size > 5_000_000 || (file.type && file.type !== "application/pdf")) throw Error("Elegí un PDF de hasta 5 MB.");
    const prefix = new TextDecoder().decode(await file.slice(0, 8).arrayBuffer());
    if (!/^%PDF-(1\.[0-7]|2\.0)/.test(prefix)) throw Error("El archivo no es un PDF válido.");
    if (!await ensureOwnerDraft(true)) return;
    draftId = ownerDraft.id;
    if (sessionUser?.id !== ownerId || ownerDraft?.id !== draftId) return;
    const path = await backend.uploadCv(new Blob([file], {type: "application/pdf"}));
    if (sessionUser?.id !== ownerId || ownerDraft?.id !== draftId) return;
    ownerCv = path; await paintOwnerMedia(); feedback("editor-message", "CV cargado. Guardá el borrador para conservarlo.");
  }, "No se pudo subir el CV.");
});
byId("remove-cv").addEventListener("click", () => {
  if (busyPanels.has(editorDialog) || ownerDraft?.estado === "en_revision") return;
  ownerCv = ""; void paintOwnerMedia(); feedback("editor-message", "Guardá el borrador para quitar el CV de la próxima versión.");
});

async function convertirFoto(file, preserveTransparency = false) {
  if (file.size > 12_000_000 || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw Error("Elegí una foto JPG, PNG o WebP de hasta 12 MB.");
  }
  let original;
  try {
    original = await createImageBitmap(file);
  } catch {
    throw Error("El archivo no se pudo leer como imagen.");
  }
  try {
    const scale = Math.min(1, 1200 / Math.max(original.width, original.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(original.width * scale));
    canvas.height = Math.max(1, Math.round(original.height * scale));
    const transparent = preserveTransparency && file.type !== "image/jpeg";
    const context = canvas.getContext("2d", { alpha: transparent });
    if (!context) throw Error("No se pudo preparar la imagen.");
    if (!transparent) {
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.drawImage(original, 0, 0, canvas.width, canvas.height);
    const result = await new Promise((resolve) => canvas.toBlob(resolve, transparent ? "image/png" : "image/jpeg", .83));
    if (!result || result.size > 1_500_000) throw Error("Elegí una imagen más liviana: una vez optimizada debe pesar hasta 1,5 MB.");
    return result;
  } finally {
    original.close();
  }
}

function clearMfa() {
  mfaFactors = null;
  mfaFactorId = null;
  byId("mfa-form").reset();
  byId("mfa-form").hidden = true;
  byId("mfa-qr").hidden = true;
  byId("mfa-qr").removeAttribute("src");
  byId("mfa-manual").hidden = true;
  byId("mfa-secret").textContent = "";
  byId("mfa-start").hidden = true;
}

async function renderQueue() {
  byId("review-contents").hidden = true;
  byId("review-prompt").hidden = false;
  reviewSelection = null;
  reviewQueue = await backend.queue(byId("review-filter").value);
  const list = byId("review-list");
  list.replaceChildren();
  if (!reviewQueue.length) {
    const message = document.createElement("p");
    message.textContent = adminView === "solicitudes" ? "No hay solicitudes pendientes." : "No hay fichas con este filtro.";
    list.append(message);
  }
  for (const entry of reviewQueue) {
    const row = document.createElement("div");
    row.className = "admin-profile-row";
    const button = document.createElement("button");
    button.className = "review-list-button";
    button.type = "button";
    button.dataset.review = entry.id;
    button.setAttribute("aria-pressed", "false");
    const title = document.createElement("strong");
    title.textContent = entry.nombre || "Ficha sin nombre";
    const location = document.createElement("span");
    location.textContent = [statusNames[entry.estado], communityLabels[entry.tipo_perfil] || "Profesional independiente", categories[entry.categoria]?.label, towns[entry.localidad]?.label].filter(Boolean).join(" · ");
    button.append(title, location);
    const requestLabel = document.createElement("span");
    requestLabel.className = "request-read-label";
    requestLabel.hidden = true;
    button.append(requestLabel);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button admin-delete-button";
    remove.dataset.reviewDelete = entry.id;
    remove.setAttribute("aria-label", "Eliminar ficha de " + (entry.nombre || "emprendimiento sin nombre"));
    remove.innerHTML = icon("trash") + "<span>Eliminar</span>";
    row.append(button, remove);
    list.append(row);
  }
  paintRequestNotifications();
}

// ===== Resumen (Gestión) =====
// Junta lo que ya existe: avisos pendientes, la cola de solicitudes y las estadísticas.
function paintDashboardCounts() {
  if (typeof adminNotifications === "undefined" || byId("admin-resumen").hidden) return;
  const count = (types) => adminNotifications.filter((row) => types.includes(row.tipo)).length;
  const requests = count(["alta", "modificacion"]), images = count(["imagen"]), reports = count(["reporte"]), opportunities = count(["oportunidad"]);
  byId("dash-requests").textContent = String(requests);
  byId("dash-images").textContent = String(images);
  byId("dash-reports").textContent = String(reports);
  const total = requests + images + reports + opportunities;
  byId("dash-title").textContent = total ? `Hay ${total} ${total === 1 ? "cosa" : "cosas"} para revisar.` : "No hay nada pendiente.";
  const alerts = [];
  if (images) alerts.push(["image", `${images} ${images === 1 ? "imagen para revisar" : "imágenes para revisar"}`, "El análisis automático no pudo decidir.", "alert"]);
  if (reports) alerts.push(["flag", `${reports} ${reports === 1 ? "reporte de contenido" : "reportes de contenido"}`, "Revisalos en Seguridad.", "warn"]);
  if (opportunities) alerts.push(["briefcase", `${opportunities} ${opportunities === 1 ? "oportunidad para aprobar" : "oportunidades para aprobar"}`, "Están en Oportunidades.", "info"]);
  const icons = {
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>',
    briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  };
  byId("dash-alerts").innerHTML = alerts.length
    ? alerts.map(([icon, title, text, tone]) => '<div class="dash-alert"><span class="dash-alert-icon dash-alert-icon--' + tone + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + icons[icon] + "</svg></span><div><strong>" + escapeHtml(title) + "</strong><span>" + escapeHtml(text) + "</span></div></div>").join("")
    : '<p class="dash-empty">Sin alertas pendientes.</p>';
}

async function loadDashboard() {
  byId("dash-date").textContent = new Date().toLocaleDateString("es-AR", { weekday: "long", day: "numeric", month: "long" });
  paintDashboardCounts();
  const [queue, stats] = await Promise.all([
    backend.queue("en_revision").catch(() => null),
    backend.metricsSummary(56).catch(() => null),
  ]);
  if (byId("admin-resumen").hidden) return;
  paintDashboardCounts();
  // Solicitudes pendientes
  const box = byId("dash-requests-table");
  if (!queue) box.innerHTML = '<p class="dash-empty">No se pudieron cargar las solicitudes.</p>';
  else if (!queue.length) box.innerHTML = '<p class="dash-empty">No hay solicitudes pendientes.</p>';
  else {
    const kinds = new Map((typeof adminNotifications === "undefined" ? [] : adminNotifications).map((row) => [row.ficha, row.tipo]));
    const ago = (iso) => {
      const hours = Math.max(0, (Date.now() - new Date(iso).getTime()) / 36e5);
      if (hours < 1) return "hace un rato";
      if (hours < 24) return `hace ${Math.round(hours)} h`;
      const days = Math.round(hours / 24);
      return days === 1 ? "ayer" : `hace ${days} días`;
    };
    // La evaluación automática (cuando exista) llega en entry.evaluacion = {resultado, motivo}.
    const tones = { cumple: "good", revisar: "warn", no_cumple: "alert" };
    const chip = (entry) => {
      const evaluation = entry.evaluacion;
      if (evaluation?.resultado) return '<span class="dash-chip dash-chip--' + (tones[evaluation.resultado] || "info") + '">' + escapeHtml(evaluation.etiqueta || evaluation.resultado) + "</span>";
      const edit = kinds.get(entry.id) === "modificacion";
      return '<span class="dash-chip dash-chip--' + (edit ? "info" : "new") + '">' + (edit ? "Edición" : "Nueva") + "</span>";
    };
    box.innerHTML = '<table class="dash-table"><thead><tr><th scope="col" style="width:30%">Ficha</th><th scope="col" style="width:24%">Rubro</th><th scope="col" style="width:16%">Localidad</th><th scope="col" style="width:14%">Enviada</th><th scope="col" style="width:16%">Estado</th></tr></thead><tbody>' +
      queue.slice(0, 6).map((entry) => '<tr><th scope="row"><button type="button" class="dash-link" data-dash-review="' + escapeHtml(entry.id) + '">' + escapeHtml(entry.nombre || "Ficha sin nombre") + "</button><small>" + escapeHtml(communityLabels[entry.tipo_perfil] || "Profesional independiente") + "</small></th><td>" +
        escapeHtml(categories[entry.categoria]?.label || "–") + "</td><td>" + escapeHtml(towns[entry.localidad]?.label || "–") + "</td><td>" + escapeHtml(entry.actualizada ? ago(entry.actualizada) : "–") + "</td><td>" + chip(entry) + "</td></tr>").join("") +
      "</tbody></table>" + (queue.length > 6 ? '<p class="dash-note">Y ' + (queue.length - 6) + " más.</p>" : "");
  }
  // Estadísticas
  const t = stats?.totales || {};
  byId("dash-published").textContent = stats ? Number(t.publicadas || 0).toLocaleString("es-AR") : "–";
  const days = stats?.por_dia || [];
  const last7 = days.slice(-7);
  const sum = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
  byId("dash-visits").textContent = stats ? sum(last7, "visitas").toLocaleString("es-AR") : "–";
  byId("dash-contacts").textContent = stats ? `Visitas · ${sum(last7, "contactos").toLocaleString("es-AR")} contactos` : "Visitas";
  const weeks = [];
  for (let end = days.length; end > 0 && weeks.length < 8; end -= 7) weeks.unshift(sum(days.slice(Math.max(0, end - 7), end), "visitas"));
  const max = Math.max(1, ...weeks);
  byId("dash-weeks").innerHTML = stats
    ? '<div class="dash-bars" role="img" aria-label="Visitas por semana: ' + weeks.join(", ") + '">' + weeks.map((value, i) => '<div class="dash-bar' + (i === weeks.length - 1 ? " is-current" : "") + '"><span>' + value.toLocaleString("es-AR") + '</span><i style="height:' + Math.max(2, Math.round(value / max * 100)) + '%"></i></div>').join("") +
      '</div><div class="dash-axis"><span>Hace ' + weeks.length + ' semanas</span><span>Esta semana</span></div>'
    : '<p class="dash-empty">No se pudieron cargar las estadísticas.</p>';
  // Buscado y no encontrado (últimos 30 días)
  const missingTotals = new Map();
  if (stats) {
    const recent = await backend.metricsSummary(30).catch(() => null);
    for (const row of recent?.sin_resultados || []) missingTotals.set(row.termino, Number(row.cantidad || 0));
  }
  const missing = [...missingTotals].slice(0, 5);
  const top = Math.max(1, ...missing.map(([, n]) => n));
  byId("dash-missing").innerHTML = missing.length
    ? missing.map(([term, n]) => '<div class="dash-missing-row"><span>' + escapeHtml(term) + '</span><i><b style="width:' + Math.round(n / top * 100) + '%"></b></i><em>' + n + "</em></div>").join("")
    : '<p class="dash-empty">' + (stats ? "No hubo búsquedas sin resultados." : "No se pudieron cargar las búsquedas.") + "</p>";
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-dash-review]");
  if (!button || busyPanels.has(managementPanel)) return;
  void runAction(managementPanel, "review-message", async () => {
    await renderAdmin("solicitudes");
    await chooseReview(button.dataset.dashReview);
  }, "No se pudo abrir la solicitud.");
});

// ===== Estadísticas (Gestión) =====
async function loadStats() {
  const days = Number(byId("stats-days").value) || 30;
  const body = byId("stats-body");
  body.innerHTML = '<p class="field-help">Cargando…</p>';
  const data = await backend.metricsSummary(days);
  const n = (value) => Number(value || 0).toLocaleString("es-AR");
  const t = data.totales || {};
  const tiles = [["Visitas al mapa", t.visitas], ["Fichas abiertas", t.vistas], ["Contactos", t.contactos, "Clics en correo, teléfono, WhatsApp, web o redes"],
    ["Fichas que pidieron revisión", t.solicitudes, "Cada ficha cuenta una vez, aunque la hayan enviado varias veces. No cuentan las fichas eliminadas."], ["Fichas aprobadas", t.aprobadas, "Cada ficha cuenta una vez, aunque se haya vuelto a aprobar tras una edición. No cuentan las fichas eliminadas."], ["En el mapa ahora", t.publicadas, "Fichas publicadas en este momento"]];
  const series = data.por_dia || [];
  const max = Math.max(1, ...series.map((d) => d.visitas));
  const bars = series.map((d) => {
    const label = new Date(d.dia + "T12:00:00").toLocaleDateString("es-AR", { day: "numeric", month: "short" });
    return '<div class="stats-bar" title="' + escapeHtml(label + ": " + n(d.visitas) + " visitas") + '"><span style="--h:' + Math.round(d.visitas / max * 100) + '%"></span></div>';
  }).join("");
  const first = series[0] ? new Date(series[0].dia + "T12:00:00").toLocaleDateString("es-AR", { day: "numeric", month: "short" }) : "";
  const list = (rows, columns, empty) => rows?.length
    ? '<table class="stats-table"><thead><tr>' + columns.map(([label]) => "<th>" + label + "</th>").join("") + "</tr></thead><tbody>" +
      rows.map((row) => "<tr>" + columns.map(([, key, numeric]) => "<td" + (numeric ? ' class="num"' : "") + ">" + (numeric ? n(row[key]) : escapeHtml(String(row[key] ?? ""))) + "</td>").join("") + "</tr>").join("") + "</tbody></table>"
    : '<p class="field-help">' + empty + "</p>";
  body.innerHTML =
    '<div class="stats-tiles">' + tiles.map(([label, value, help]) => '<div class="stats-tile"' + (help ? ' title="' + escapeHtml(help) + '"' : "") + "><strong>" + n(value) + "</strong><span>" + label + "</span></div>").join("") + "</div>" +
    '<section class="stats-block"><h3>Visitas por día</h3><div class="stats-chart" role="img" aria-label="Visitas por día en el período elegido">' + bars + '</div><div class="stats-axis"><span>' + escapeHtml(first) + "</span><span>Hoy</span></div></section>" +
    '<div class="stats-columns">' +
      '<section class="stats-block"><h3>Fichas más vistas</h3>' + list(data.fichas, [["Ficha", "nombre"], ["Vistas", "vistas", true], ["Contactos", "contactos", true]], "Todavía no hay visitas a fichas en este período.") + "</section>" +
      '<section class="stats-block"><h3>Lo más buscado</h3>' + list(data.busquedas, [["Búsqueda", "termino"], ["Veces", "cantidad", true]], "Todavía no hay búsquedas en este período.") + "</section>" +
      '<section class="stats-block stats-block--alert"><h3>Buscado y no encontrado</h3><p class="field-help">Servicios que la gente busca y no están en el mapa: pistas para convocatorias y capacitaciones.</p>' + list(data.sin_resultados, [["Búsqueda", "termino"], ["Veces", "cantidad", true]], "No hubo búsquedas sin resultados.") + "</section>" +
    "</div>" +
    '<div id="stats-community"><p class="field-help">Cargando Conecta y Feed…</p></div>';
  await paintCommunityStats(days);
}

async function paintCommunityStats(days) {
  const box = byId("stats-community");
  let data;
  try { data = await backend.communityStats(days); } catch { box.innerHTML = '<p class="field-help">No se pudieron cargar las estadísticas de Conecta y del Feed. Revisá que esté corrida la migración de estadísticas de comunidad.</p>'; return; }
  const n = (value) => Number(value || 0).toLocaleString("es-AR");
  const c = data.conecta || {}, f = data.feed || {}, weeks = data.semanas || [];
  const tile = (value, label, help = "") => '<div class="stats-tile"' + (help ? ' title="' + escapeHtml(help) + '"' : "") + "><strong>" + n(value) + "</strong><span>" + label + "</span></div>";
  const chart = (key, alt, label) => {
    const max = Math.max(1, ...weeks.map((w) => Math.max(Number(w[key] || 0), alt ? Number(w[alt] || 0) : 0)));
    const bar = (w) => {
      const date = new Date(w.semana + "T12:00:00").toLocaleDateString("es-AR", { day: "numeric", month: "short" });
      const main = '<span style="--h:' + Math.round(Number(w[key] || 0) / max * 100) + '%"></span>';
      const second = alt ? '<span class="alt" style="--h:' + Math.round(Number(w[alt] || 0) / max * 100) + '%"></span>' : "";
      return '<div class="stats-bar' + (alt ? " is-pair" : "") + '" title="' + escapeHtml("Semana del " + date + ": " + n(w[key]) + (alt ? " · " + n(w[alt]) : "")) + '">' + main + second + "</div>";
    };
    return '<div class="stats-chart" role="img" aria-label="' + escapeHtml(label) + '">' + weeks.map(bar).join("") + '</div><div class="stats-axis"><span>Hace ' + weeks.length + " semanas</span><span>Esta semana</span></div>";
  };
  const interestRate = c.decisiones ? Math.round(c.interes / c.decisiones * 100) : 0;
  box.innerHTML =
    '<section class="stats-group" aria-labelledby="stats-conecta"><h3 id="stats-conecta">Conecta</h3><p class="field-help">Participación y conexiones en la app.</p>' +
      '<div class="stats-tiles">' + tile(c.activos, "Perfiles con la participación activa", "Total actual") + tile(c.decisiones, "Perfiles recorridos", interestRate + "% marcados con interés") + tile(c.conexiones, "Conexiones nuevas") + tile((c.reportes || 0), "Reportes", n(c.bloqueos) + " bloqueos en total") + "</div>" +
      '<section class="stats-block"><h3>Conexiones por semana</h3>' + chart("conexiones", null, "Conexiones nuevas por semana") + "</section>" +
    "</section>" +
    '<section class="stats-group" aria-labelledby="stats-feed"><h3 id="stats-feed">Feed</h3><p class="field-help">Publicaciones, «me gusta» y visitas al Feed.</p>' +
      '<div class="stats-tiles">' + tile(f.publicaciones, "Publicaciones", n(f.con_imagen) + " con imagen") + tile(f.autores, "Fichas que publicaron") + tile(f.megusta, "«Me gusta»") + tile(f.visitas, "Visitas al Feed") + tile(f.clics_ficha, "Clics hacia fichas", "Desde una publicación a la ficha de quien publicó") + tile((f.reportes || 0) + (f.borradas || 0), "Reportes y borradas", n(f.reportes) + " reportes · " + n(f.borradas) + " borradas por Gestión") + "</div>" +
      '<div class="stats-columns">' +
        '<section class="stats-block"><h3>Publicaciones por semana</h3>' + chart("publicaciones", null, "Publicaciones por semana") + "</section>" +
        '<section class="stats-block"><h3>Con más «me gusta»</h3>' + ((f.destacadas || []).length
          ? (f.destacadas || []).map((p) => '<p class="stats-quote">«' + escapeHtml(p.texto) + "»<small>" + escapeHtml(p.nombre) + " · " + n(p.megusta) + " «me gusta»</small></p>").join("")
          : '<p class="field-help">Todavía no hay publicaciones con «me gusta» en este período.</p>') + "</section>" +
      "</div>" +
    "</section>";
}
byId("stats-days").addEventListener("change", () => {
  void runAction(managementPanel, "review-message", loadStats, "No se pudieron cargar las estadísticas.");
});

async function renderAdmin(view) {
  if (!["resumen", "fichas", "solicitudes", "publicidad", "manifesto", "oportunidades", "app", "seguridad", "estadisticas"].includes(view)) return;
  adminView = view;
  byId("review-verification").hidden = true;
  clearMfa();
  byId("admin-content").hidden = false;
  byId("admin-fichas").hidden = !["fichas", "solicitudes"].includes(view);
  byId("admin-publicidad").hidden = view !== "publicidad";
  byId("admin-manifesto").hidden = view !== "manifesto";
  byId("admin-oportunidades").hidden = view !== "oportunidades";
  byId("admin-app").hidden = view !== "app";
  byId("admin-seguridad").hidden = view !== "seguridad";
  byId("admin-estadisticas").hidden = view !== "estadisticas";
  byId("admin-resumen").hidden = view !== "resumen";
  // En el Resumen la barra de avisos sobra: el propio resumen muestra lo pendiente.
  select(".notifications-summary", managementPanel).hidden = view === "resumen";
  byId("review-filter-control").hidden = view === "solicitudes";
  byId("review-filter").value = view === "solicitudes" ? "en_revision" : "";
  for (const name of ["resumen", "fichas", "solicitudes", "publicidad", "manifesto", "oportunidades", "app", "seguridad", "estadisticas"]) {
    select('[data-admin-view="' + name + '"]', managementPanel).setAttribute("aria-pressed", name === view);
  }
  await refreshAdminNotifications(false);
  if (view === "seguridad") { await loadSafetyAdmin(); }
  else if (view === "estadisticas") { await loadStats(); }
  else if (view === "resumen") { await loadDashboard(); }
  else if (view === "oportunidades") { await renderOpportunityAdmin(); }
  else if (view === "app") { await loadAppAdmin(); }
  else if (view === "publicidad") {
    clearSponsorEditor();
    await loadSponsorAdmin();
  } else if (view === "manifesto") await loadManifestoEditor();
  else await renderQueue();
}

async function showReview() {
  if (!sessionUser) return showAccess("review");
  if (busyPanels.has(managementPanel)) return;
  for (const opened of selectAll("dialog[open]")) opened.close();
  activateSection("management");
  clearMfa();
  byId("review-list").replaceChildren();
  byId("review-contents").hidden = true;
  byId("review-verification").hidden = true;
  byId("admin-content").hidden = true;
  byId("admin-demo-note").hidden = backend?.mode !== "demo";
  await runAction(managementPanel, "review-message", async () => {
    const context = await backend.context();
    canManage = Boolean(context.es_administrador);
    paintAccountNav();
    configureNotifications(Boolean(context.puede_moderar));
    if (!canManage) throw Error("Esta cuenta no tiene acceso a la gestión.");
    if (context.puede_moderar) {
      await renderAdmin(adminView);
      return;
    }
    byId("review-verification").hidden = false;
    mfaFactors = await backend.mfaFactors();
    mfaFactorId = mfaFactors.totp[0]?.id || null;
    byId("mfa-help").textContent = mfaFactorId
      ? "Ingresá el código de tu aplicación de autenticación."
      : "Configurá un segundo factor para ingresar a Gestión.";
    byId("mfa-form").hidden = !mfaFactorId;
    byId("mfa-start").hidden = Boolean(mfaFactorId);
  }, "No se pudo abrir Gestión.");
  if (state.section === "management") managementPanel.focus({ preventScroll: true });
}

async function chooseReview(id) {
  const entry = reviewQueue.find((row) => row.id === id);
  if (!entry) return;
  reviewSelection = entry;
  for (const button of selectAll("[data-review]", managementPanel)) button.setAttribute("aria-pressed", button.dataset.review === id);
  const detail = byId("review-contents");
  detail.className = "review-detail";
  const category = categories[entry.categoria]?.label || "";
  const town = towns[entry.localidad]?.label || "";
  const contact = [entry.web, entry.red_social, entry.correo_publico, entry.telefono, entry.whatsapp].filter(Boolean).join(" · ");
  const coordinates = Number.isFinite(entry.latitud) && Number.isFinite(entry.longitud)
    ? [entry.latitud, entry.longitud].join(", ") : "Pin por localidad";
  const pending = entry.estado === "en_revision";
  detail.innerHTML =
    "<h3>" + escapeHtml(entry.nombre || "Ficha sin nombre") + "</h3>" +
    '<p class="detail-row">' + escapeHtml([statusNames[entry.estado], category, town, entry.direccion].filter(Boolean).join(" · ")) + "</p>" +
    '<p class="detail-row">' + escapeHtml(coordinates) + "</p>" +
    '<p class="detail-row"><strong>' + escapeHtml(entry.servicios) + "</strong></p>" +
    '<p class="detail-row">' + escapeHtml(entry.descripcion) + "</p>" +
    productionMarkup({ processes: entry.procesos, materials: entry.materiales, scale: entry.escala_produccion }) +
    equipmentMarkup(entry.herramientas || [], false) +
    '<p class="detail-row">' + escapeHtml(contact) + "</p>" +
    '<details class="review-image-details"><summary>Mostrar imágenes y CV para revisar</summary><p class="field-help">Puede contener material sensible. Si hay alertas, revisá primero la sección Seguridad.</p><div id="review-thumbnail" class="review-thumbnail" hidden></div><div id="review-media"></div></details>' +
    '<button type="button" class="text-button" data-admin-view="seguridad">Revisar alertas de imágenes en Seguridad</button>' +
    (pending ? '<label for="review-comment">Indicación para el titular si pedís cambios</label>' +
      '<textarea id="review-comment" maxlength="500" rows="2"></textarea>' : "") +
    '<div class="dialog-actions">' +
    (pending ? '<button type="button" class="button primary" data-account="approve">Aprobar y publicar</button>' +
      '<button type="button" class="button secondary" data-account="corrections">Pedir correcciones</button>' : "") +
    '<button type="button" class="button secondary" data-account="admin-pause" id="admin-pause" hidden>Pausar ficha</button>' +
    '<button type="button" class="text-button danger-link" data-account="admin-delete">Eliminar ficha</button></div>';
  detail.hidden = false;
  byId("review-prompt").hidden = true;
  detail.scrollIntoView({ block: "nearest" });
  feedback("review-message");
  void markRequestRead(entry);
  void paintReviewMedia(entry);
  try {
    const [visible, src] = await Promise.all([
      backend.publicVisible(entry.id),
      backend.photoUrl(entry.foto_ruta).catch(() => { if (reviewSelection === entry) feedback("review-message", "No se pudo abrir la foto.", true); }),
    ]);
    if (reviewSelection !== entry) return;
    byId("admin-pause").hidden = !visible;
    if (!src) return;
    const image = new Image();
    image.alt = "Foto propuesta para la publicación";
    image.src = src;
    const slot = byId("review-thumbnail");
    slot.replaceChildren(image);
    slot.hidden = false;
  } catch {
    if (reviewSelection === entry) feedback("review-message", "No se pudo abrir la foto de esta ficha.", true);
  }
}

async function transitionOwner(action, success, refresh = false) {
  await runAction(editorDialog, "editor-message", async () => {
    ownerDraft = await backend[action](ownerDraft);
    await refreshBasicDeadline();
    if (refresh) {
      ownerPublic = false; ownerBasic = false;
      await refreshDirectory();
    }
    feedback("editor-message", success);
  }, "No se pudo actualizar tu ficha.");
}

function deleteOwner() {
  if (!ownerDraft || busyPanels.has(editorDialog) || !confirm("¿Eliminar tu ficha?\n\nSe borran tu ficha, fotos, galería, CV, recomendaciones, postulaciones, oportunidades y tu participación en Conecta. Tu cuenta sigue activa: si querés borrarla también, usá «Eliminar mi cuenta» en Cuenta. Esta acción es definitiva.")) return;
  return runAction(editorDialog, "editor-message", async () => {
    const result = await backend.remove(ownerDraft) || {};
    if (result.error) throw Error(result.error);
    ownerDraft = null;
    ownerPhoto = "";
    ownerPublic = false; ownerBasic = false;
    await refreshBasicDeadline();
    fillOwnerForm();
    await Promise.all([paintOwnerPhoto(), refreshDirectory()]);
    feedback("editor-message", "Tu ficha y sus archivos se eliminaron. Tu cuenta sigue activa.");
  }, "No se pudo eliminar tu ficha.");
}

function moderateProfile(action, entry = reviewSelection) {
  if (!entry || busyPanels.has(managementPanel)) return;
  if (action === "remove" && !confirm('¿Eliminar la ficha de "' + (entry.nombre || "emprendimiento sin nombre") + '"?\n\nSe borran la ficha, sus fotos, galería, CV, recomendaciones y postulaciones. La cuenta de la persona se conserva. Esta acción es definitiva.')) return;
  return runAction(managementPanel, "review-message", async () => {
    const result = await backend[action](entry);
    if (result?.error) throw Error(result.error);
    await Promise.all([renderQueue(), refreshDirectory(), refreshAdminNotifications(false)]);
    feedback("review-message", action === "remove" ? "Ficha eliminada." : "Ficha pausada y retirada del mapa.");
  }, "No se pudo actualizar la ficha.");
}

async function resolveReview(approved) {
  await runAction(managementPanel, "review-message", async () => {
    const note = byId("review-comment")?.value.trim() || "";
    if (!reviewSelection) throw Error("Elegí una ficha para revisar.");
    if (!approved && !note) throw Error("Escribí qué tiene que corregir el titular.");
    await backend.resolve(reviewSelection, approved, note);
    await refreshAdminNotifications(false);
    await renderQueue();
    await refreshDirectory();
    feedback("review-message", approved ? "Ficha publicada en el mapa." : "Correcciones enviadas al titular.");
  }, "No se pudo resolver la revisión. Volvé a abrir la lista.");
}

// Datos para la ficha básica: se guardan hasta que la persona ingresa el código.
function setJoinMode(mode) {
  const isNew = mode === "new";
  for (const button of selectAll("[data-join-mode]")) button.setAttribute("aria-pressed", String(button.dataset.joinMode === mode));
  select(".join-fields").hidden = !isNew;
  byId("join-name").required = isNew;
}
for (const button of selectAll("[data-join-mode]")) button.addEventListener("click", () => {
  setJoinMode(button.dataset.joinMode);
  (button.dataset.joinMode === "new" ? byId("join-name") : byId("login-email")).focus();
});

function readJoinFields() {
  if (select(".join-fields").hidden) return null;
  const nombre = byId("join-name").value.replace(/\s+/g, " ").trim();
  if (!nombre) throw Error("Escribí tu nombre o el de tu emprendimiento, o elegí «Ya tengo cuenta».");
  const localidad = byId("join-town").value, categoria = byId("join-category").value;
  if (nombre.length < 2) throw Error("Escribí un nombre de al menos 2 letras, o dejalo vacío si ya tenés cuenta.");
  if (!localidad || !categoria) throw Error("Para aparecer en el mapa elegí tu localidad y tu rubro.");
  if (!byId("join-consent").checked) throw Error("Para aparecer en el mapa marcá que aceptás la política de privacidad.");
  return { nombre, localidad, categoria };
}

async function createPendingBasic() {
  let pending = pendingJoin;
  try {
    pending ||= JSON.parse(sessionStorage.getItem("midi.ingreso.basica") || "null");
    sessionStorage.removeItem("midi.ingreso.basica");
  } catch { /* sin almacenamiento */ }
  pendingJoin = null;
  if (!pending || !sessionUser || canManage) return null;
  try {
    const result = await backend.createBasic(pending);
    if (!result?.creada) return null;
    await refreshBasicDeadline();
    await backend.acceptPolicy("privacidad", PRIVACY_POLICY_VERSION).catch(() => {});
    void refreshDirectory();
    for (const id of ["join-name", "join-town", "join-category"]) byId(id).value = "";
    byId("join-consent").checked = false;
    return { text: `¡Listo! Ya aparecés en el mapa como «${pending.nombre}». Tenés 7 días para completar tu ficha y enviarla a revisión desde Mi ficha. Si no la enviás, se eliminará la ficha básica; tu cuenta se conserva.` };
  } catch (error) {
    return { text: readableError(error, "No pudimos crear tu ficha básica. Podés completarla desde Mi ficha."), error: true };
  }
}

byId("send-code-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const email = byId("login-email").value.trim();
  void runAction(accessDialog, "account-message", async () => {
    pendingJoin = readJoinFields();
    try {
      if (pendingJoin) sessionStorage.setItem("midi.ingreso.basica", JSON.stringify(pendingJoin));
      else sessionStorage.removeItem("midi.ingreso.basica");
    } catch { /* sin almacenamiento */ }
    const captcha = byId("login-captcha");
    try {
      await backend.sendCode(email, window.MidiCaptcha ? await MidiCaptcha.token(captcha) : undefined);
    } finally {
      window.MidiCaptcha?.reset(captcha);
    }
    accessCodeEmail = email;
    await showAccess(accessIntent, false);
    byId("login-code").focus();
  }, "No se pudo enviar el código. Probá de nuevo en un momento.");
});

byId("verify-code-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const code = byId("login-code").value;
  void runAction(accessDialog, "account-message", async () => {
    await backend.checkCode(accessCodeEmail, code);
    await refreshSession();
    accessCodeEmail = "";
    const joined = await createPendingBasic();
    await continueAccess();
    if (joined) {
      if (accessDialog.open) feedback("account-message", joined.text, joined.error);
      else showToast(joined.text);
    }
  }, "Revisá el código de ingreso y volvé a intentar.");
});

function continueAccess() {
  if (canManage) return showReview();
  if (accessIntent === "opportunities") { accessDialog.close(); return showOpportunities(); }
  if (accessIntent === "profile") return showEditor();
  if (accessIntent === "recommend") return resumeRecommendation();
  if (accessIntent === "report") { accessDialog.close(); return showPanel(byId("content-report-dialog")); }
  if (accessIntent === "review") return showReview();
  return showAccess();
}

byId("draft-category").addEventListener("change", updateProductionFields);
byId("draft-type").addEventListener("change", () => { updateMediaControls(); void paintOwnerMedia(); });

// Para subir fotos, galería o CV hace falta que la ficha exista: si todavía no se guardó,
// se guarda sola como borrador (con lo que se haya completado) antes de subir el archivo.
async function ensureOwnerDraft(forCv = false) {
  if (ownerDraft?.id && (!forCv || ownerDraft.tipo_perfil === "profesional")) return true;
  const ownerId = sessionUser?.id;
  const model = ownerModel();
  isInputValid(model, false);
  const saved = await backend.save(ownerDraft?.version ?? 0, model);
  if (sessionUser?.id !== ownerId) return false;
  if (model.acepta_publicar) await backend.acceptPolicy("privacidad", PRIVACY_POLICY_VERSION).catch(() => {});
  ownerDraft = saved;
  await refreshBasicDeadline();
  ownerGallery = [...(saved.galeria_rutas || [])];
  ownerCv = saved.cv_ruta || "";
  ownerEditorBaseline = ownerEditorSnapshot();
  editorStatus();
  void refreshCommunity();
  return true;
}

editorForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const sending = event.submitter?.value === "submit";
  let model;
  try {
    model = ownerModel();
    isInputValid(model, sending);
  } catch (error) {
    feedback("editor-message", readableError(error, "Revisá los campos indicados."), true);
    return;
  }
  void runAction(editorDialog, "editor-message", async () => {
    const ownerId = sessionUser?.id;
    const saved = await backend.save(ownerDraft?.version ?? 0, model);
    if (sessionUser?.id !== ownerId) return;
    // Registra qué versión de la política de privacidad aceptó (ver privacidad.html).
    if (model.acepta_publicar) {
      try { await backend.acceptPolicy("privacidad", PRIVACY_POLICY_VERSION); }
      catch (error) { if (sending) throw error; }
    }
    ownerDraft = saved;
    ownerGallery = [...(saved.galeria_rutas || [])];
    ownerCv = saved.cv_ruta || "";
    ownerEditorBaseline = ownerEditorSnapshot();
    if (sending) ownerDraft = await backend.submit(ownerDraft);
    if (sessionUser?.id !== ownerId) return;
    await refreshBasicDeadline();
    await paintOwnerMedia();
    void refreshCommunity();
    feedback("editor-message", sending ? "La ficha se envió a revisión." : "Borrador guardado.");
  }, "No se pudo guardar tu ficha.");
});

editorForm.addEventListener("input", (event) => event.target.removeAttribute("aria-invalid"));

byId("draft-photo").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file || !sessionUser) return;
  void runAction(editorDialog, "editor-message", async () => {
    const owner = sessionUser?.id;
    if (!await ensureOwnerDraft()) return;
    const draft = ownerDraft?.id;
    try {
      const image = await convertirFoto(file);
      if (sessionUser?.id !== owner || ownerDraft?.id !== draft) return;
      const path = await backend.upload(image, "ficha", await imagesAuthorized("image-moderation-consent"));
      if (sessionUser?.id !== owner || ownerDraft?.id !== draft) return;
      ownerPhoto = path; await paintOwnerPhoto();
      feedback("editor-message", "Imagen cargada. Revisá su estado y guardá el borrador para conservarla.");
    } finally { if (sessionUser?.id === owner) await loadOwnImageSafety(); }
  }, "No se pudo subir la foto.");
});

byId("mfa-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const code = byId("mfa-code").value;
  void runAction(managementPanel, "review-message", async () => {
    await backend.mfaVerify(mfaFactorId, code);
    await refreshSession();
    await renderAdmin(adminView);
  }, "Revisá el código del autenticador y volvé a intentar.");
});

byId("review-filter").addEventListener("change", () => {
  void runAction(managementPanel, "review-message", renderQueue, "No se pudo cargar la lista de fichas.");
});

const accountActions = {
  account: () => showAccess("account"),
  profile: () => showEditor(),
  review: () => showReview(),
  "reload-catalog": () => refreshDirectory(),
  "change-email": async () => {
    await showAccess(accessIntent);
    byId("login-email").focus();
  },
  logout: () => runAction(accessDialog, "account-message", async () => {
    await backend.logout();
    await refreshSession();
    accessDialog.close();
    void refreshDirectory();
  }, "No se pudo cerrar la sesión."),
  withdraw: () => transitionOwner("withdraw", "La ficha volvió a borrador."),
  pause: () => transitionOwner("pause", "Ficha pausada y retirada del mapa.", true),
  "delete-profile": deleteOwner,
  "delete-account": () => {
    if (busyPanels.has(accessDialog) || !confirm("¿Eliminar tu cuenta?\n\nSe borran tu cuenta de ingreso y, si tenés, tu ficha con sus fotos, galería, CV, recomendaciones, postulaciones, oportunidades y tu participación en Conecta. Esta acción es definitiva.")) return;
    return runAction(accessDialog, "account-message", async () => {
      await backend.deleteAccount();
      await backend.logout().catch(() => {});
      await refreshSession();
      accessDialog.close();
      void refreshDirectory();
      showToast("Tu cuenta y todos tus datos se eliminaron.");
    }, "No se pudo eliminar la cuenta.");
  },
  "cleanup-files": () => runAction(managementPanel, "cleanup-message", async () => {
    if (!confirm("¿Borrar los archivos (fotos y CV) que quedaron de fichas ya eliminadas?")) return;
    const { archivos } = await backend.cleanupFiles();
    feedback("cleanup-message", archivos ? `Se borraron ${archivos} archivos de fichas eliminadas.` : "No había archivos de fichas eliminadas.");
  }, "No se pudo limpiar los archivos."),
  "admin-pause": () => moderateProfile("pause"),
  "admin-delete": () => moderateProfile("remove"),
  "remove-photo": () => {
    if (busyPanels.has(editorDialog)) return;
    ownerPhoto = "";
    editorStatus();
    void paintOwnerPhoto();
    feedback("editor-message", "Guardá el borrador para conservar el cambio.");
  },
  "mfa-start": () => runAction(managementPanel, "review-message", async () => {
    const factor = await backend.mfaStart(mfaFactors);
    mfaFactorId = factor.id;
    byId("mfa-qr").src = factor.totp.qr_code;
    byId("mfa-qr").hidden = false;
    byId("mfa-secret").textContent = factor.totp.secret;
    byId("mfa-manual").hidden = false;
    byId("mfa-form").hidden = false;
    byId("mfa-start").hidden = true;
    byId("mfa-help").textContent = "Escaneá el QR con tu aplicación de autenticación e ingresá el código.";
  }, "No se pudo configurar el autenticador."),
  approve: () => resolveReview(true),
  corrections: () => resolveReview(false),
};

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const { account, demoLogin, review, reviewDelete, adminView: view } = button.dataset;
  if (account && Object.hasOwn(accountActions, account)) void accountActions[account](button);
  if (demoLogin && backend?.mode === "demo") {
    void runAction(accessDialog, "account-message", async () => {
      await backend.loginDemo(demoLogin);
      await refreshSession();
      if (demoLogin === "admin" && accessIntent !== "recommend") await showReview();
      else await continueAccess();
    }, "No se pudo iniciar la demostración.");
  }
  if (review && !busyPanels.has(managementPanel)) void chooseReview(review);
  if (reviewDelete) {
    const entry = reviewQueue.find((row) => row.id === reviewDelete);
    if (entry) void moderateProfile("remove", entry);
  }
  if (view && view !== adminView) {
    void runAction(managementPanel, "review-message", () => renderAdmin(view), "No se pudo cargar la sección.");
  }
});

byId("connection-note").textContent = backend?.mode === "demo"
  ? "Modo demo · Los cambios quedan en este navegador."
  : backend ? "Directorio público" : "Configuración de Supabase pendiente.";
if (backend) {
  backend.watch(() => { void refreshSession().catch(() => {}); });
  void refreshSession().catch(() => {});
}
void refreshDirectory();
void refreshSponsors();

// Enlace del QR de presentaciones (…/midimap/?sumate): abre directo la ventana para sumarse.
document.addEventListener("DOMContentLoaded", () => {
  const wantsLogin = /[?&]ingresar\b/.test(location.search);
  if (!/[?&]sumate\b/.test(location.search) && !wantsLogin) return;
  try { history.replaceState(null, "", location.pathname + location.hash); } catch { /* sin historial */ }
  setTimeout(() => {
    setJoinMode(wantsLogin ? "login" : "new");
    void Promise.resolve(showAccess()).then(() => { if (!sessionUser) byId(wantsLogin ? "login-email" : "join-name")?.focus(); });
  }, 300);
});


// La autorización del análisis de imágenes se pide una sola vez por cuenta.
let imageConsent = { user: null, ok: false };

async function refreshImageConsent() {
  const user = sessionUser?.id;
  if (!user) { imageConsent = { user: null, ok: false }; paintImageConsent(); return; }
  if (imageConsent.user === user && imageConsent.ok) { paintImageConsent(); return; }
  let ok = false;
  try { ok = Boolean(await backend.imageConsent()); } catch { ok = false; }
  if (sessionUser?.id !== user) return;
  imageConsent = { user, ok };
  paintImageConsent();
}

function paintImageConsent() {
  const ok = Boolean(sessionUser?.id) && imageConsent.user === sessionUser?.id && imageConsent.ok;
  for (const id of ["image-moderation-consent", "ad-image-consent"]) {
    const label = byId(id)?.closest("label");
    if (label) label.hidden = ok;
  }
}

async function imagesAuthorized(checkboxId) {
  const user = sessionUser?.id;
  if (user && imageConsent.user === user && imageConsent.ok) return true;
  if (!byId(checkboxId)?.checked) return false;
  await backend.acceptImages();
  if (sessionUser?.id === user) { imageConsent = { user, ok: true }; paintImageConsent(); }
  return true;
}
