"use strict";

const byId = (id) => document.getElementById(id);
const select = (selector, root = document) => root.querySelector(selector);
const selectAll = (selector, root = document) => [...root.querySelectorAll(selector)];
const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
const chars = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => chars[c]);
const normalize = (value) => value.toLocaleLowerCase("es-AR").normalize("NFD").replace(/\p{Diacritic}/gu, "");
const pointOf = (profile) => profile.point || towns[profile.town].point;
const animate = () => !matchMedia("(prefers-reduced-motion: reduce)").matches;
const countText = (count) => `${count} ${count === 1 ? "perfil" : "perfiles"}`;

const searchInput = byId("search");
const townSelect = byId("town");
const categorySelect = byId("category-detail");
const resultList = byId("result-list");
const mapPanel = byId("map-panel");
const profileDialog = byId("profile-dialog");
const profileBody = byId("profile-body");

const storageKeys = { saved: "midi.saved.1" };
function loadList(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function saveList(key, values) {
  try {
    localStorage.setItem(key, JSON.stringify(values));
    return true;
  } catch {
    return false;
  }
}

let catalog = [];
let catalogLoading = true;
let catalogProblem = "";
const saved = new Set(loadList(storageKeys.saved).filter((id) => typeof id === "string"));
const state = { section: "explore", view: "map", group: "all", category: "", town: "", query: "", tool: "", directoryOpen: false };
let selectedMapProfileId = null;
let displayed = [];
let activeProfile = null;
let highlightedProfiles = [];
let toastTimer;

// true cuando ninguna ficha tiene todo lo buscado y se muestran las más parecidas.
let searchLoose = false;

function visibleProfiles() {
  const terms = normalize(state.query.trim()).split(/\s+/).filter(Boolean);
  const filtered = catalog.filter((profile) => {
    if (state.section === "saved" && !saved.has(profile.id)) return false;
    const category = categories[profile.category];
    if (state.group !== "all" && state.group !== category.group && state.group !== profile.category) return false;
    if (state.category && state.category !== profile.category) return false;
    if (state.town && state.town !== profile.town) return false;
    if (state.tool && (!MidiProfileFields.toolKey(state.tool) || !(profile.tools || []).some(tool => MidiProfileFields.toolKey(tool).includes(MidiProfileFields.toolKey(state.tool))))) return false;
    return true;
  });
  searchLoose = false;
  if (!terms.length || !filtered.length) return filtered;
  // Buscador con sinónimos, plurales, errores de tipeo y orden por relevancia (search.js).
  const { results, loose } = MidiSearch.search(filtered, state.query, (profile) => ({
    town: towns[profile.town]?.label || "", category: categories[profile.category]?.label || "",
  }));
  searchLoose = loose;
  return results;
}

function hasFilters() {
  return Boolean(state.group !== "all" || state.category || state.town || state.query.trim() || state.tool);
}

function categoryStyle(category) {
  return `--category-color:${category.color};--category-light:${category.light};--category-text:${category.text};--pin-ink:${category.ink}`;
}

function saveLabel(profile, isSaved) {
  return `${isSaved ? "Quitar de guardados" : "Guardar"}: ${profile.name}`;
}

function saveButton(profile, extraClass = "") {
  const isSaved = saved.has(profile.id);
  const label = escapeHtml(saveLabel(profile, isSaved));
  return `<button type="button" class="icon-button save-button ${extraClass}" data-save="${profile.id}" aria-label="${label}" title="${label}" aria-pressed="${isSaved}">${icon("bookmark")}</button>`;
}

function coverImage(profile, className, forCard = false) {
  if (profile.photoUrl) {
    const photo = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(profile.photoUrl)
      ? profile.photoUrl : safeWebUrl(profile.photoUrl);
    if (photo) return '<img class="' + className + '" src="' + escapeHtml(photo) + '" alt="" loading="lazy" decoding="async">';
  }
  if (profile.image === "midi") {
    const asset = forCard ? "midi-simbolo" : "midi-marca";
    return `<img class="${className} ${forCard ? "card-image--brand" : "cover--brand"}" src="assets/${asset}.webp" alt="">`;
  }
  if (profile.image) {
    const alt = forCard ? "" : escapeHtml(profile.imageAlt || "Imagen ilustrativa del rubro");
    return `<img class="${className}" src="assets/photos/${profile.image}${forCard ? "-thumb" : ""}.webp" alt="${alt}" ${forCard ? 'loading="lazy" decoding="async"' : ""}>`;
  }
  if (forCard) return `<span class="${className} card-image--graphic">${icon(categories[profile.category].icon)}</span>`;
  return icon(categories[profile.category].icon);
}

function locationLabel(profile) {
  return '<span class="card-place">' + icon("pin") + escapeHtml(towns[profile.town].label) + '</span>';
}

function cardMarkup(profile) {
  const category = categories[profile.category];
  return `<article class="result-card" data-card="${profile.id}" style="${categoryStyle(category)}">
    <button type="button" class="card-main" data-profile="${profile.id}" aria-label="Ver ficha de ${escapeHtml(profile.name)}">
      ${coverImage(profile, "card-image", true)}
      <span class="card-meta">
        <span class="card-category"><i class="category-dot"></i>${category.label}</span>
        <span class="card-title">${escapeHtml(profile.name)}</span>
        <span class="card-service">${profile.basic ? "Perfil en construcción" : escapeHtml(profile.services)}</span>
        <span class="card-facts">${locationLabel(profile)}${recommendationBadge(profile)}</span>
      </span>
    </button>
    ${saveButton(profile, "card-save")}
  </article>`;
}

function emptyMarkup() {
  if (catalogLoading) return '<div class="empty"><p>Cargando fichas…</p></div>';
  if (catalogProblem) {
    return '<div class="empty"><h3>El directorio no está disponible</h3><p>' + escapeHtml(catalogProblem) +
      '</p><button type="button" class="button secondary" data-account="reload-catalog">Volver a intentar</button></div>';
  }
  if (!catalog.length && !hasFilters() && state.section === "explore") {
    return '<div class="empty"><h3>Todavía no hay fichas publicadas</h3>' +
      '<button type="button" class="button primary" data-account="profile">Sumá tu perfil</button></div>';
  }
  const filtered = hasFilters();
  const title = filtered ? "No encontramos coincidencias" : "Todavía no guardaste perfiles";
  const copy = filtered ? "Probá con otro servicio, rubro o localidad." : "Usá el ícono de guardado en las fichas que quieras volver a consultar.";
  const button = filtered ? 'data-reset>Limpiar filtros' : 'data-section="explore">Explorar el directorio';
  return `<div class="empty">
    <span class="empty-mark">${icon(filtered ? "search" : "bookmark")}</span>
    <h3>${title}</h3><p>${copy}</p><button type="button" class="button secondary" ${button}</button>
  </div>`;
}

function updateSavedCount() {
  const element = byId("saved-count");
  const count = catalog.filter((profile) => saved.has(profile.id)).length;
  element.textContent = count;
  element.hidden = !count;
  select('.header-nav [data-section="saved"]').setAttribute("aria-label", count ? `Guardados (${count})` : "Guardados");
}

// Registro anónimo de búsquedas: se guarda lo que la persona escribió cuando deja de tipear.
let searchLogTimer, lastLoggedSearch = "";
function scheduleSearchLog() {
  clearTimeout(searchLogTimer);
  const term = state.query.trim();
  if (term.length < 3 || typeof backend === "undefined" || !backend?.logSearch) return;
  searchLogTimer = setTimeout(() => {
    const normalized = normalize(state.query.trim());
    if (normalized.length < 3 || normalized === lastLoggedSearch) return;
    lastLoggedSearch = normalized;
    backend.logSearch(state.query.trim(), searchLoose ? 0 : displayed.length);
  }, 2000);
}

function trackEvent(evento, ficha = null) {
  if (typeof backend !== "undefined" && backend?.track) backend.track(evento, ficha);
}

function renderResults() {
  displayed = visibleProfiles();
  byId("result-title").textContent = state.section === "saved" ? "Perfiles guardados" : "Directorio";
  byId("result-count").textContent = countText(displayed.length) + (searchLoose ? " · parecidos a tu búsqueda" : "");
  byId("directory-count").textContent = displayed.length;
  byId("map-profile-count").textContent = catalogProblem ? "No se pudieron cargar los perfiles · abrí el directorio para reintentar" : catalogLoading ? "Cargando perfiles…" : countText(displayed.length) + (searchLoose ? (displayed.length === 1 ? " parecido" : " parecidos") + " a tu búsqueda" : hasFilters() ? (displayed.length === 1 ? " encontrado" : " encontrados") : " para conectar");
  byId("map-scope").textContent = state.town ? towns[state.town].label : "Toda Misiones";
  for (const button of selectAll("[data-clear-filters]")) button.hidden = !hasFilters();
  scheduleSearchLog();
  byId("search-clear").hidden = !state.query;
  resultList.innerHTML = displayed.length ? displayed.map(cardMarkup).join("") : emptyMarkup();
  resultList.scrollTop = 0;
  for (const button of selectAll("[data-category]")) {
    button.setAttribute("aria-pressed", button.dataset.category === state.group);
  }
  renderPins();
  renderMapPreview();
  applyHighlight();
}

function setDirectoryOpen(open, focus = false) {
  state.directoryOpen = Boolean(open);
  byId("directory-panel").hidden = !state.directoryOpen;
  byId("explorar").dataset.directoryOpen = String(state.directoryOpen);
  byId("directory-launch-label").textContent = state.directoryOpen ? "Cerrar directorio" : "Ver directorio";
  for (const button of selectAll("[data-directory-toggle]")) {
    button.setAttribute("aria-expanded", String(state.directoryOpen));
    button.setAttribute("aria-label", state.directoryOpen ? "Cerrar directorio" : "Abrir directorio");
  }
  if (focus) (state.directoryOpen ? byId("directory-close") : byId("directory-launch")).focus({ preventScroll: true });
}

function setMapFilters(open, focus = false) {
  byId("advanced-map-filters").hidden = !open;
  byId("map-filters-toggle").setAttribute("aria-expanded", String(open));
  if (focus) (open ? townSelect : byId("map-filters-toggle")).focus({ preventScroll: true });
}

function selectMapProfile(profile) {
  selectedMapProfileId = profile?.id || null;
  renderMapPreview();
  applyHighlight();
}

function renderMapPreview() {
  const slot = byId("map-profile-preview");
  const profile = displayed.find(item => item.id === selectedMapProfileId);
  slot.hidden = !profile;
  if (!profile) { selectedMapProfileId = null; slot.replaceChildren(); return; }
  slot.innerHTML = `<button type="button" class="map-preview-close" data-close-map-preview aria-label="Cerrar vista previa">${icon("close")}</button>
    <button type="button" class="map-preview-main" data-profile="${escapeHtml(profile.id)}" aria-label="Ver ficha de ${escapeHtml(profile.name)}">
      ${coverImage(profile, "map-preview-image", true)}
      <span class="map-preview-copy"><small>${escapeHtml(categories[profile.category].label)}</small><strong>${escapeHtml(profile.name)}</strong><span>${escapeHtml(profile.address || towns[profile.town].label)}</span><span class="map-preview-link">Ver ficha ${icon("right")}</span></span>
    </button>`;
}

function updateSave(profile) {
  const isSaved = !saved.has(profile.id);
  if (isSaved) saved.add(profile.id);
  else saved.delete(profile.id);
  const stored = saveList(storageKeys.saved, [...saved]);
  updateSavedCount();
  if (state.section === "saved") renderResults();
  for (const button of selectAll(`[data-save="${profile.id}"]`)) {
    const label = saveLabel(profile, isSaved);
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", isSaved);
    button.title = label;
  }
  if (!stored) {
    if (profileDialog.open) byId("profile-status").textContent = "El cambio se conserva mientras esta página esté abierta.";
    else showToast("El cambio se conserva mientras esta página esté abierta.");
  }
  if (state.section === "saved" && !profileDialog.open && !isSaved) {
    (select(".card-save", resultList) || select(".empty button", resultList))?.focus();
  }
}

function resetFilters() {
  state.query = state.town = state.category = state.tool = "";
  byId("tool-filter").value = "";
  state.group = "all";
  searchInput.value = townSelect.value = "";
  updateCategoryOptions();
  renderResults();
  fitMap();
}

function activateSection(section) {
  state.section = section;
  document.body.dataset.section = section;
  setMapFilters(false);
  if (!["explore", "saved"].includes(section)) setDirectoryOpen(false);
  const managing = section === "management";
  const manifest = section === "manifesto";
  const opportunities = section === "opportunities";
  byId("explorar").hidden = managing || manifest || opportunities;
  select(".hero").hidden = managing || manifest || opportunities;
  byId("management-panel").hidden = !managing;
  byId("manifesto-panel").hidden = !manifest;
  byId("opportunities-panel").hidden = !opportunities;
  const skip = select(".skip-link");
  skip.href = opportunities ? "#opportunities-panel" : managing ? "#management-panel" : manifest ? "#manifesto-panel" : "#explorar";
  skip.textContent = opportunities ? "Ir a Oportunidades" : managing ? "Ir a Gestión" : manifest ? "Ir al manifiesto" : "Ir al explorador";
  for (const button of selectAll(".header-nav [data-section]")) {
    const current = button.dataset.section === section;
    button.classList.toggle("is-active", current);
    if (current) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (!managing) {
    clearMfa();
    if (!manifest && !opportunities && map && state.view === "map") map.invalidateSize({ pan: false });
  }
}

function setSection(section) {
  if (!["explore", "saved", "management", "manifesto", "opportunities"].includes(section) || section === state.section) return;
  if (section === "opportunities") {
    void showOpportunities();
    return;
  }
  if (section === "management") {
    void showReview();
    return;
  }
  activateSection(section);
  if (section === "manifesto") {
    void refreshManifesto();
    byId("manifesto-panel").focus({ preventScroll: true });
    return;
  }
  resetFilters();
  if (section === "saved") setDirectoryOpen(true);
}

function setView(view) {
  if (!["map", "list"].includes(view)) return;
  if (view === state.view) return;
  state.view = view;
  byId("workspace").dataset.mode = view;
  mapPanel.hidden = view !== "map";
  if (view === "list") setDirectoryOpen(true);
  for (const button of selectAll("[data-view]")) {
    button.setAttribute("aria-pressed", button.dataset.view === view);
  }
  if (view === "map" && map) {
    map.invalidateSize({ pan: false });
    fitMap();
  }
}

function showToast(message) {
  const toast = byId("toast");
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3200);
}

function findProfile(id) {
  return catalog.find((profile) => profile.id === id);
}

function safeWebUrl(value) {
  if (typeof value !== "string" || !value || value.length > 4096
    || /[\s\u0000-\u001f\u007f<>"'\\]/u.test(value)
    || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)
    || !/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:[/?#]|$)/i.test(value)) return "";
  try {
    const url = new URL(value);
    const host = url.hostname;
    const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i;
    return url.protocol === "https:" && !url.username && !url.password && domain.test(host)
      && !/\.(?:local|localhost|internal|invalid|test)$/i.test(host)
      && (!url.port || Number(url.port) >= 1) ? url.href : "";
  } catch {
    return "";
  }
}

function safeMailto(value) {
  if (typeof value !== "string" || value.length > 160) return "";
  const parts = /^([a-z0-9_+%.-]{1,64})@((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/i.exec(value);
  if (!parts || /(^\.|\.$|\.\.)/.test(parts[1])) return "";
  return "mailto:" + encodeURIComponent(parts[1]) + "@" + parts[2];
}

function isPublicLink(value) {
  return typeof value === "string" && value.length <= 300 && Boolean(safeWebUrl(value));
}

function publicPhone(value) {
  return typeof value === "string" && /^[1-9][0-9]{7,14}$/.test(value) ? value : "";
}

function normalizePhone(value) {
  if (!/^\+?[0-9][0-9() .-]*$/.test(value)) return value;
  return value.replace(/[() .-]/g, "").replace(/^\+/, "");
}

function showEmailContact() {
  const email = activeProfile?.email;
  const mailto = safeMailto(email);
  if (!mailto) return;
  byId("contact-email").value = email;
  byId("contact-mail-app").href = mailto;
  byId("contact-gmail").href = "https://mail.google.com/mail/?view=cm&fs=1&to=" + encodeURIComponent(email);
  byId("contact-outlook").href = "https://outlook.live.com/mail/0/deeplink/compose?to=" + encodeURIComponent(email);
  byId("contact-email-status").textContent = "";
  byId("email-dialog").showModal();
}

async function copyContactEmail() {
  const field = byId("contact-email");
  if (!safeMailto(field.value)) return;
  try {
    await navigator.clipboard.writeText(field.value);
    byId("contact-email-status").textContent = "Correo copiado.";
  } catch {
    field.focus();
    field.select();
    byId("contact-email-status").textContent = "Seleccioná y copiá el correo que aparece arriba.";
  }
}

function socialLabel(url) {
  const domain = new URL(url).hostname.replace(/^(www\.|m\.)/, "");
  const labels = {
    "instagram.com": "Instagram", "facebook.com": "Facebook", "linkedin.com": "LinkedIn", "tiktok.com": "TikTok",
    "behance.net": "Behance", "youtube.com": "YouTube", "youtu.be": "YouTube", "pinterest.com": "Pinterest",
  };
  return Object.hasOwn(labels, domain) ? labels[domain] : "Ver enlace";
}

function externalContact(url, label, style) {
  return url ? `<a class="button ${style}" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)} ${icon("external")}</a>` : "";
}

function productionMarkup(profile) {
  const fields = [["Procesos", profile.processes], ["Materiales", profile.materials], ["Escala de producción", profile.scale]];
  const contents = fields.filter(([, value]) => value).map(([label, value]) =>
    `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`).join("");
  return contents ? `<dl class="production-details">${contents}</dl>` : "";
}

function openProfile(profile) {
  if (!profile) return;
  const category = categories[profile.category];
  const url = safeWebUrl(profile.url);
  const social = safeWebUrl(profile.social);
  const email = safeMailto(profile.email);
  const urlButton = externalContact(url, profile.linkLabel || "Ver sitio web", "primary");
  const socialButton = social ? externalContact(social, socialLabel(social), url ? "secondary" : "primary") : "";
  const emailButton = email ? '<button type="button" class="button secondary" data-email-contact>' + icon("mail") + ' Escribir por correo</button>' : "";
  const phone = publicPhone(profile.phone);
  const callButton = phone ? `<a class="button secondary" href="tel:+${phone}">${icon("phone")} +${phone}</a>` : "";
  const whatsapp = publicPhone(profile.whatsapp);
  const whatsappButton = whatsapp ? '<a class="button secondary" href="https://wa.me/' + whatsapp +
    '" target="_blank" rel="noopener noreferrer">' + icon("message") + ' WhatsApp</a>' : "";
  const categoryNote = profile.demo ? ' <span class="draft-label">Perfil de ejemplo</span>' : "";
  const description = escapeHtml(profile.description);
  const tags = profile.tags.length
    ? `<ul class="tag-list" aria-label="Servicios y especialidades">${profile.tags.map((tag) => `<li>${escapeHtml(tag)}</li>`).join("")}</ul>`
    : "";
  activeProfile = profile;
  if (!profile.demo) trackEvent("ficha_vista", profile.id);
  profileBody.style.cssText = categoryStyle(category);
  profileBody.innerHTML = `<form method="dialog" class="profile-close"><button class="icon-button" type="submit" aria-label="Cerrar ficha" autofocus>${icon("close")}</button></form>
    <div class="profile-cover">
      ${coverImage(profile, "cover-image")}
    </div>
    <div class="profile-content">
      <div class="profile-category"><i class="category-dot"></i>${category.label}${categoryNote}</div>
      <div class="profile-heading"><h2 id="profile-title">${escapeHtml(profile.name)}</h2>${saveButton(profile)}</div>
      ${locationLabel(profile)}
      ${profile.address ? `<p class="card-place">${escapeHtml(profile.address)}</p>` : ""}
      ${profile.basic ? `<div class="basic-notice"><strong>Perfil en construcción</strong><span>${escapeHtml(profile.name)} se sumó al mapa y todavía no completó su ficha. Pronto vas a ver sus servicios, trabajos y formas de contacto.</span></div>` : ""}
      ${profile.services ? `<p class="profile-copy"><strong>${escapeHtml(profile.services)}</strong></p>` : ""}
      ${description ? `<p class="profile-description">${description}</p>` : ""}
      <div id="profile-media" class="profile-media" aria-live="polite"></div>
      ${productionMarkup(profile)}
      ${equipmentMarkup(profile.tools || [])}
      ${tags}
      <div class="profile-actions" data-contact-actions>
        ${urlButton}${socialButton}${emailButton}${callButton}${whatsappButton}
        ${map ? `<button type="button" class="button secondary" data-show-on-map>${icon("pin")} Ver en el mapa</button>` : ""}
        <button type="button" class="button secondary" data-copy>Copiar enlace</button>
        ${!profile.demo && backend ? `<a class="button secondary" data-social-link href="novedades/?perfil=${encodeURIComponent(profile.id)}">${icon("news")} Ver sus publicaciones</a>` : ""}
      </div>
      ${profile.canRecommend ? recommendationSection(profile) : ""}
      ${backend ? `<button type="button" class="text-button" data-report-content="${escapeHtml(profile.id)}">Reportar contenido de esta ficha</button>` : ""}
      ${profile.credit ? `<p class="profile-credit">${escapeHtml(profile.credit)}</p>` : ""}
      ${profile.demo ? '<p class="profile-credit">Imagen ilustrativa.</p>' : ""}
      <p id="profile-status" class="profile-credit" role="status"></p>
    </div>`;
  if (!profileDialog.open) profileDialog.showModal();
  profileDialog.scrollTop = 0;
  void paintPublicMedia(profile);
  if (profile.canRecommend) void paintRecommendationControls(profile);
  applyHighlight();
}

let profileMediaRequest = 0;
async function paintPublicMedia(profile) {
  const request = ++profileMediaRequest;
  const slot = byId("profile-media");
  if (!slot || typeof backend === "undefined" || !backend || !(profile.galleryPaths?.length || profile.cvPath)) return;
  slot.textContent = "Cargando archivos de la ficha…";
  try {
    const media = await backend.profileMedia(profile);
    if (request !== profileMediaRequest || activeProfile !== profile || !profileDialog.open || !slot.isConnected) return;
    slot.innerHTML = MidiProfileMedia.galleryMarkup(media.galleryUrls, profile.name, backend.mode === "demo") +
      MidiProfileMedia.cvMarkup(media.cvUrl, profile.profileType === "profesional", backend.mode === "demo");
    if (media.incomplete) {
      const text = document.createElement("p"); text.className = "profile-credit"; text.textContent = "Algunos archivos no se pudieron cargar."; slot.append(text);
    }
  } catch { if (request === profileMediaRequest && activeProfile === profile && slot.isConnected) slot.textContent = "No pudimos cargar los archivos. Cerrá y volvé a abrir la ficha para reintentar."; }
}

async function copyProfile() {
  const url = new URL(location.href);
  url.hash = `perfil=${activeProfile.id}`;
  const status = byId("profile-status");
  try {
    await navigator.clipboard.writeText(url.href);
    status.textContent = "Enlace copiado.";
  } catch {
    const field = document.createElement("input");
    field.className = "copy-fallback";
    field.readOnly = true;
    field.value = url.href;
    field.setAttribute("aria-label", "Enlace de la ficha");
    status.replaceChildren("Copiá este enlace:", field);
    field.focus();
    field.select();
    try {
      if (document.execCommand("copy")) status.textContent = "Enlace copiado.";
    } catch {
      // El enlace queda seleccionado para copiarlo manualmente.
    }
  }
}

function viewProfileOnMap(profile) {
  if (!displayed.includes(profile)) {
    if (state.section !== "explore") setSection("explore");
    else resetFilters();
  }
  profileDialog.close();
  setView("map");
  selectMapProfile(profile);
  map.stop().setView(pointOf(profile), Math.max(profile.point ? 17 : 12, map.getZoom()), { animate: false });
  const marker = pins.find((entry) => entry.profiles.includes(profile))?.marker;
  if (marker) {
    marker.getElement()?.focus({ preventScroll: true });
    if (marker.getPopup()) marker.openPopup();
    else marker.openTooltip();
  }
  mapPanel.scrollIntoView({ block: "nearest", behavior: animate() ? "smooth" : "instant" });
}

profileDialog.addEventListener("close", () => {
  activeProfile = null;
  highlightedProfiles = [];
  applyHighlight();
});

function openLinkedProfile() {
  const link = new URLSearchParams(location.hash.slice(1));
  if (link.has("resena")) return;
  const id = link.get("perfil");
  const profile = findProfile(id);
  if (profile) {
    if (link.get("desde") === "feed" && !profile.demo) trackEvent("feed_a_ficha", profile.id);
    openProfile(profile);
  }
}

for (const dialog of selectAll("dialog")) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && !dialog.hasAttribute("data-protect-edits")) dialog.close();
  });
}

const quickCategories = {
  all: { label: "Todos", icon: "grid" },
  ...Object.fromEntries(["diseno", "produccion"].map((key) => [key, { ...categoryPalettes[categoryGroups[key].palette], label: key === "diseno" ? "Diseño" : "Producción" }])),
  gear: { ...categories.gear, label: "Equipos" },
  space: { ...categories.space, label: "Espacios" },
};
byId("categories").innerHTML = Object.entries(quickCategories).map(([key, category]) =>
  `<button class="category-button" type="button" data-category="${key}" aria-pressed="${key === "all"}"${key === "all" ? "" : ` style="${categoryStyle(category)}"`}>${icon(category.icon)}${escapeHtml(category.label)}</button>`,
).join("");

function categoryOptionGroups(groups) {
  return groups.map((group) => `<optgroup label="${escapeHtml(categoryGroups[group].label)}">${categoryOptions[group]
    .map(([key, label]) => `<option value="${key}">${escapeHtml(label)}</option>`).join("")}</optgroup>`).join("");
}

function updateCategoryOptions() {
  const placeholders = { all: "Todas las ramas y rubros", diseno: "Todas las ramas", produccion: "Todos los rubros" };
  const title = placeholders[state.group];
  byId("category-select").hidden = !title;
  byId("category-filter-field").hidden = !title;
  if (!title) return;
  const groups = state.group === "all" ? ["diseno", "produccion"] : [state.group];
  categorySelect.innerHTML = `<option value="">${title}</option>` + categoryOptionGroups(groups);
  categorySelect.value = state.category;
}
updateCategoryOptions();

const townOptions = Object.entries(towns).map(([key, town]) => `<option value="${key}">${escapeHtml(town.label)}</option>`).join("");
townSelect.insertAdjacentHTML("beforeend", townOptions);
byId("draft-town").innerHTML = '<option value="">Elegí una localidad</option>' + townOptions;
byId("draft-category").innerHTML = '<option value="">Elegí una rama o rubro</option>' + categoryOptionGroups(Object.keys(categoryGroups));
byId("join-town").innerHTML = '<option value="">Elegí</option>' + townOptions;
byId("join-category").innerHTML = '<option value="">Elegí</option>' + categoryOptionGroups(Object.keys(categoryGroups));

categorySelect.addEventListener("change", () => {
  state.category = categorySelect.value;
  if (state.category && state.group === "all") {
    state.group = categories[state.category].group;
    updateCategoryOptions();
  }
  applyCategoryFilter();
});

function applyCategoryFilter() {
  renderResults();
  if (map && displayed.length && displayed.every((item) => !map.getBounds().contains(pointOf(item)))) fitMap();
}

searchInput.addEventListener("input", () => {
  state.query = searchInput.value;
  renderResults();
});

townSelect.addEventListener("change", () => {
  state.town = townSelect.value;
  renderResults();
  fitMap();
});

byId("search-clear").addEventListener("click", () => {
  searchInput.value = state.query = "";
  renderResults();
  searchInput.focus();
});
for (const button of selectAll("[data-clear-filters]")) button.addEventListener("click", () => {
  resetFilters();
  searchInput.focus();
});
select(".brand").addEventListener("click", (event) => {
  event.preventDefault();
  if (state.section !== "explore") setSection("explore");
  else resetFilters();
  window.scrollTo({ top: 0, behavior: animate() ? "smooth" : "instant" });
});

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const { section, view, category, profile, save, open, map: mapAction } = button.dataset;
  if (section) setSection(section);
  if (view) setView(view);
  if (category && (category !== state.group || state.category)) {
    state.group = category;
    state.category = "";
    updateCategoryOptions();
    applyCategoryFilter();
  }
  if (profile) openProfile(findProfile(profile));
  if (save) {
    const item = findProfile(save);
    if (item) updateSave(item);
  }
  if (open) {
    byId(`${open}-dialog`).showModal();
  }
  if (button.hasAttribute("data-reset")) {
    resetFilters();
    searchInput.focus();
  }
  if (button.hasAttribute("data-show-on-map")) viewProfileOnMap(activeProfile);
  if (button.hasAttribute("data-copy")) void copyProfile();
  if (button.hasAttribute("data-email-contact")) showEmailContact();
  if (button.hasAttribute("data-copy-email")) void copyContactEmail();
  if (button.hasAttribute("data-directory-toggle")) {
    if (state.view === "list" && state.directoryOpen) setView("map");
    setMapFilters(false);
    setDirectoryOpen(!state.directoryOpen, true);
  }
  if (button.id === "directory-close") {
    if (state.view === "list") setView("map");
    setDirectoryOpen(false, true);
  }
  if (button.id === "map-filters-toggle") {
    const open = byId("advanced-map-filters").hidden;
    setDirectoryOpen(false);
    setMapFilters(open, true);
  }
  if (["map-filters-close", "map-filters-apply"].includes(button.id)) setMapFilters(false, true);
  if (button.hasAttribute("data-close-map-preview")) selectMapProfile(null);
  if (map && mapAction === "fit") fitMap();
  if (map && mapAction === "in") map.zoomIn(1, { animate: animate() });
  if (map && mapAction === "out") map.zoomOut(1, { animate: animate() });
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
  if (!byId("advanced-map-filters").hidden) { event.preventDefault(); setMapFilters(false, true); }
  else if (state.directoryOpen) {
    event.preventDefault();
    if (state.view === "list") setView("map");
    setDirectoryOpen(false, true);
  }
});

resultList.addEventListener("pointerover", (event) => {
  const card = event.target.closest("[data-card]");
  if (card && !card.contains(event.relatedTarget)) setHighlight([card.dataset.card]);
});
resultList.addEventListener("pointerout", (event) => {
  const card = event.target.closest("[data-card]");
  if (card && !card.contains(event.relatedTarget)) setHighlight([]);
});

function setHighlight(ids) {
  highlightedProfiles = ids;
  applyHighlight();
}

function applyHighlight() {
  const ids = activeProfile ? [activeProfile.id, ...highlightedProfiles] : highlightedProfiles;
  for (const card of selectAll("[data-card]", resultList)) {
    card.classList.toggle("is-highlighted", ids.includes(card.dataset.card));
  }
  for (const { marker, profiles } of pins) {
    marker.getElement()?.classList.toggle("is-highlighted", profiles.some((profile) => ids.includes(profile.id)));
    marker.getElement()?.classList.toggle("is-selected", profiles.some((profile) => profile.id === selectedMapProfileId));
  }
}

const map = window.L && typeof mapData !== "undefined" ? L.map("map", {
  attributionControl: false,
  zoomControl: false,
  zoomSnap: .25,
  zoomDelta: .75,
  minZoom: 6,
  maxZoom: 19,
  scrollWheelZoom: true,
  wheelPxPerZoomLevel: 90,
  maxBounds: [[-31.5, -60.5], [-22.5, -49.5]],
  maxBoundsViscosity: .85,
  zoomAnimation: animate(),
  fadeAnimation: animate(),
}) : null;

const markerLayer = map ? L.layerGroup().addTo(map) : null;
const placeLayer = map ? L.layerGroup().addTo(map) : null;
const provinceShape = map ? mapData.provinces.features.find(feature => feature.properties.iso_3166_2 === "AR-N") : null;
const provinceBounds = map ? (provinceShape ? L.geoJSON(provinceShape).getBounds() : L.latLngBounds([[-28.17, -56.15], [-25.45, -53.5]])) : null;
let provinceFocusPane = null;
let provinceOverviewZoom = 8;
let pins = [];
const placeNamesBySize = map ? [...mapData.places].sort((a, b) => b[2] - a[2]) : [];

function mapLabel(label, point, className, layer) {
  L.marker(point, {
    pane: "placeNames", keyboard: false, interactive: false,
    icon: L.divIcon({ className: `map-name ${className}`, iconSize: [0, 0], html: `<span>${escapeHtml(label)}</span>` }),
  }).addTo(layer);
}

function drawPlaceNames() {
  placeLayer.clearLayers();
  if (mapPanel.dataset.cartography === "vector") return;
  const zoom = map.getZoom();
  if (zoom < 9.25) {
    mapLabel("MISIONES", [-26.58, -54.03], "region province", placeLayer);
    mapLabel("PARAGUAY", [-26.25, -56.29], "region", placeLayer);
    mapLabel("BRASIL", [-26.78, -52.94], "region", placeLayer);
    mapLabel("CORRIENTES", [-28.32, -56.3], "region", placeLayer);
    mapLabel("Río Paraná", [-27.04, -55.44], "river", placeLayer);
    mapLabel("Río Uruguay", [-27.8, -54.86], "river", placeLayer);
  }
  const listed = new Set(displayed.map((profile) => normalize(towns[profile.town].label)));
  const screen = map.getSize();
  const pinPoints = pins.map(({ marker }) => map.latLngToContainerPoint(marker.getLatLng()));
  const placed = [];
  for (const [label, point, population] of placeNamesBySize) {
    if (listed.has(normalize(label)) || (population < 53000 && zoom < 9.25)) continue;
    const pixel = map.latLngToContainerPoint(point);
    const halfWidth = (label.length * 6 + 10) / 2;
    if (pixel.x < halfWidth + 8 || pixel.x > screen.x - halfWidth - 8 || pixel.y < 14 || pixel.y > screen.y - 15) continue;
    if (pinPoints.some((pin) => Math.abs(pin.x - pixel.x) < halfWidth + 32 && Math.abs(pin.y - pixel.y) < 28)) continue;
    if (placed.some((name) => Math.abs(name.pixel.x - pixel.x) < name.halfWidth + halfWidth + 9 && Math.abs(name.pixel.y - pixel.y) < 15)) continue;
    placed.push({ pixel, halfWidth });
    mapLabel(label, point, "city", placeLayer);
  }
}

function updateProvinceFocus() {
  if (!provinceFocusPane) return;
  // Destacar la provincia en la vista general y despejar la cartografía de detalle.
  const fadeStart = provinceOverviewZoom + .35;
  const fadeEnd = provinceOverviewZoom + 2.1;
  const strength = Math.max(0, Math.min(1, (fadeEnd - map.getZoom()) / (fadeEnd - fadeStart)));
  provinceFocusPane.style.opacity = String(strength);
  mapPanel.dataset.provinceFocus = strength === 0 ? "detail" : strength === 1 ? "overview" : "fading";
}

function drawProvinceFocus() {
  if (!provinceShape) return;
  provinceFocusPane = map.createPane("provinceFocus");
  provinceFocusPane.style.zIndex = "260";
  provinceFocusPane.style.pointerEvents = "none";
  provinceFocusPane.classList.add("province-focus-pane");
  provinceFocusPane.setAttribute("aria-hidden", "true");
  const rings = provinceShape.geometry.type === "MultiPolygon"
    ? provinceShape.geometry.coordinates.flat() : provinceShape.geometry.coordinates;
  const world = [[-85, -180], [-85, 180], [85, 180], [85, -180]];
  const holes = rings.map(ring => ring.map(([lng, lat]) => [lat, lng]));
  L.polygon([world, ...holes], {
    pane: "provinceFocus", interactive: false, stroke: false,
    fillColor: "#f7f6f2", fillOpacity: .62, fillRule: "evenodd",
  }).addTo(map);
  L.geoJSON(provinceShape, {
    pane: "provinceFocus", interactive: false,
    style: { color: "#fffefa", weight: 8, opacity: .94, fill: false, lineJoin: "round" },
  }).addTo(map);
  L.geoJSON(provinceShape, {
    pane: "provinceFocus", interactive: false,
    style: { color: "#565fa6", weight: 2.8, opacity: .94, fillColor: "#565fa6", fillOpacity: .09, lineJoin: "round" },
  }).addTo(map);
  updateProvinceFocus();
}

function drawBaseMap() {
  // Keep the bundled overview below the street tiles as a fallback.
  const fallbackPane = map.createPane("fallbackBase");
  fallbackPane.style.zIndex = 150;
  fallbackPane.style.pointerEvents = "none";
  fallbackPane.setAttribute("aria-hidden", "true");
  const placePane = map.createPane("placeNames");
  placePane.style.zIndex = 180;
  placePane.style.pointerEvents = "none";
  placePane.setAttribute("aria-hidden", "true");
  map.getPane("overlayPane").setAttribute("aria-hidden", "true");
  const fills = { Argentina: "#f5f3ef", Paraguay: "#f3f2ee", Brazil: "#f4f3ef", Uruguay: "#f5f3ef" };
  L.geoJSON(mapData.provinces, {
    pane: "fallbackBase", interactive: false,
    style: ({ properties }) => {
      const local = properties.iso_3166_2 === "AR-N";
      return {
        fill: true, fillOpacity: 1, fillColor: local ? "#f1f0ea" : (fills[properties.admin] || "#f5f3ef"),
        weight: local ? 1.25 : .8, opacity: .86, color: local ? "#aca6b7" : "#d4d0d9",
      };
    },
  }).addTo(map);
  L.geoJSON(mapData.urban, {
    pane: "fallbackBase", interactive: false,
    style: { stroke: false, fillColor: "#e4e1da", fillOpacity: .56 },
  }).addTo(map);
  L.geoJSON(mapData.roads, {
    pane: "fallbackBase", interactive: false,
    style: ({ properties }) => ({
      color: "#e2dcd3", weight: properties.type === "Major Highway" ? 3.2 : 2.7, opacity: .78,
    }),
  }).addTo(map);
  L.geoJSON(mapData.roads, {
    pane: "fallbackBase", interactive: false,
    style: ({ properties }) => ({
      color: properties.type === "Major Highway" ? "#dbc583" : "#bbb4cc",
      weight: properties.type === "Major Highway" ? 1.4 : .95, opacity: .96,
    }),
  }).addTo(map);
  L.geoJSON(mapData.lakes, {
    pane: "fallbackBase", interactive: false,
    style: { color: "#c7cddd", weight: .7, fillColor: "#e0e2ed", fillOpacity: 1 },
  }).addTo(map);
  L.geoJSON(mapData.rivers, {
    pane: "fallbackBase", interactive: false,
    style: ({ properties }) => ({
      color: "#bbc2d5",
      weight: properties.name === "Paraná" ? 2.9 : properties.name === "Uruguay" ? 2.3 : 1.1,
      opacity: .86,
    }),
  }).addTo(map);
}

function drawRasterStreetMap() {
  const pane = map.getPane("rasterFallback") || map.createPane("rasterFallback");
  pane.style.zIndex = "200";
  pane.classList.add("raster-violet");
  pane.setAttribute("aria-hidden", "true");
  const failedTiles = new Set();
  const message = byId("map-message");
  const updateMessage = () => {
    message.hidden = failedTiles.size === 0;
    message.textContent = failedTiles.size
      ? "No se pudieron cargar algunas calles. Podés seguir usando el mapa general y las fichas de la lista."
      : "";
  };
  return L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    pane: "rasterFallback",
    minZoom: 6,
    maxZoom: 19,
    maxNativeZoom: 19,
    updateWhenIdle: true,
    keepBuffer: 1,
    referrerPolicy: "strict-origin-when-cross-origin",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  }).on("tileerror", ({ tile }) => {
    failedTiles.add(tile);
    updateMessage();
  }).on("tileload tileunload", ({ tile }) => {
    failedTiles.delete(tile);
    updateMessage();
  }).addTo(map);
}

function drawStreetMap() {
  // Una base de calles sigue disponible mientras carga el estilo vectorial.
  let raster = drawRasterStreetMap();
  mapPanel.dataset.cartography = "raster";
  const styled = window.MidiMapStyle?.attach(map, {
    onReady() {
      if (raster && map.hasLayer(raster)) map.removeLayer(raster);
      raster = null;
      byId("map-message").hidden = true;
      mapPanel.dataset.cartography = "vector";
      drawPlaceNames();
    },
    onFallback() {
      if (!raster) raster = drawRasterStreetMap();
      mapPanel.dataset.cartography = "raster";
      drawPlaceNames();
    },
  });
  if (styled) mapPanel.dataset.cartography = "loading";
}

// Con el mapa alejado (vista de la provincia) se muestra un solo globito por localidad con la
// cantidad de fichas. Al acercarse a una ciudad se separan: cada dirección exacta con su pin y las
// fichas sin dirección agrupadas en el centro de la localidad.
const CITY_ZOOM = 11;

function groupPins(profiles, overview = false) {
  const groups = new Map();
  for (const profile of profiles) {
    const point = pointOf(profile);
    const precise = Array.isArray(profile.point) && profile.point.every(Number.isFinite);
    // Nunca agrupar dos direcciones cercanas. Solo puntos idénticos o referencias de localidad.
    const key = overview ? "town:" + profile.town : precise ? "exact:" + point.join(",") : "town:" + profile.town;
    if (!groups.has(key)) groups.set(key, { point, profiles: [], precise, overview });
    const group = groups.get(key);
    group.profiles.push(profile);
    // Si la localidad junta varias fichas, el globito va en el centro de la localidad.
    if (overview && group.profiles.length > 1) { group.point = towns[profile.town].point; group.precise = false; }
  }
  return [...groups.values()];
}

function zoomIntoGroup(profiles) {
  const points = profiles.map(pointOf);
  const bounds = L.latLngBounds(points);
  const narrow = map.getSize().x < 700;
  if (bounds.getNorthEast().equals(bounds.getSouthWest())) map.flyTo(points[0], Math.max(CITY_ZOOM + 2, map.getZoom() + 2), { duration: animate() ? .6 : 0 });
  else map.flyToBounds(bounds, { paddingTopLeft: [narrow ? 50 : 90, narrow ? 200 : 170], paddingBottomRight: [narrow ? 50 : 120, 90], maxZoom: 15, duration: animate() ? .6 : 0 });
}

function townPopup(profiles, title) {
  const content = document.createElement("div");
  content.innerHTML = `<h3 class="popup-town">${escapeHtml(title)}</h3>`
    + profiles.map((profile) => `<button type="button" class="popup-result" data-profile="${profile.id}" style="${categoryStyle(categories[profile.category])}">
      <i class="category-dot"></i><span>${escapeHtml(profile.name)}</span>${icon("right")}
    </button>`).join("");
  content.addEventListener("click", (event) => {
    const button = event.target.closest("[data-profile]");
    if (button) {
      event.stopPropagation();
      openProfile(findProfile(button.dataset.profile));
    }
  });
  return content;
}

// Portada que cargó cada persona, para mostrarla dentro del globito del mapa.
function pinPhoto(profile) {
  if (!profile.photoUrl) return "";
  return /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(profile.photoUrl) ? profile.photoUrl : safeWebUrl(profile.photoUrl) || "";
}

function renderPins() {
  if (!map || !Number.isFinite(map.getZoom()) || state.view !== "map" || !["explore", "saved"].includes(state.section)) return;
  markerLayer.clearLayers();
  const overview = map.getZoom() < CITY_ZOOM;
  pins = groupPins(displayed, overview).map(({ point, profiles, precise }) => {
    const first = profiles[0];
    const grouped = profiles.length > 1;
    const singleTown = profiles.every((profile) => profile.town === first.town);
    const townName = towns[first.town].label;
    const category = categories[first.category];
    const title = overview && grouped ? `${countText(profiles.length)} en ${townName}. Acercá el mapa para verlos.`
      : precise ? (grouped ? `${countText(profiles.length)} en el mismo punto` : first.name) : `${countText(profiles.length)} con ubicación por localidad en ${townName}`;
    const photo = grouped ? "" : pinPhoto(first);
    const mark = grouped ? profiles.length : photo ? `<img class="pin-photo" src="${escapeHtml(photo)}" alt="" decoding="async">` : icon(category.icon);
    const nearbyTowns = [...new Set(profiles.map((profile) => towns[profile.town].label.replace("Leandro N. ", "")))];
    const label = displayed.length > 1 && (overview ? nearbyTowns.length === 1 : map.getZoom() < 9.75 && nearbyTowns.length <= 2)
      ? `<span class="pin-label">${escapeHtml(nearbyTowns.join(" y "))}</span>`
      : "";
    const className = (grouped ? "map-marker city-marker" : "map-marker") + (precise || (overview && grouped) ? "" : " map-marker--approximate") + (overview && grouped ? " town-cluster" : "");
    const marker = L.marker(point, {
      icon: L.divIcon({
        className, iconSize: [34, 36], iconAnchor: [17, 35], popupAnchor: [0, -35], tooltipAnchor: [0, -16],
        html: `<span class="pin-core${photo ? " has-photo" : ""}" style="${categoryStyle(category)}">${mark}</span>${label}`,
      }),
      title,
      riseOnHover: true,
    }).addTo(markerLayer);
    marker.getElement()?.setAttribute("aria-label", title);
    // Si la portada no carga, se vuelve al ícono del rubro.
    marker.getElement()?.querySelector(".pin-photo")?.addEventListener("error", (event) => {
      const core = event.target.parentElement;
      core.classList.remove("has-photo");
      core.innerHTML = icon(category.icon);
    }, { once: true });
    marker.on("mouseover focus", () => setHighlight(profiles.map((profile) => profile.id)));
    marker.on("mouseout blur", () => setHighlight([]));
    if (overview && grouped) {
      marker.on("click", () => zoomIntoGroup(profiles));
    } else if (grouped) {
      marker.bindPopup(townPopup(profiles, precise ? "Perfiles en el mismo punto" : townName + " · ubicación por localidad"), { className: "town-popup" });
    } else {
      const tooltip = document.createElement("span");
      tooltip.textContent = first.name + (precise ? (first.address ? " · " + first.address : "") : " · Ubicación por localidad");
      marker.bindTooltip(tooltip, { direction: "top", offset: [0, -16], className: "place-tooltip" });
      marker.on("click", () => selectMapProfile(first));
    }
    return { marker, profiles };
  });
  positionPinLabels();
  drawPlaceNames();
  applyHighlight();
}

function positionPinLabels() {
  const screen = map.getSize();
  const entries = pins.map(({ marker }) => ({
    element: marker.getElement(),
    point: map.latLngToContainerPoint(marker.getLatLng()),
  }));
  // Preserve room for the pins, the controls, and the location label.
  const occupied = [
    ...entries.map(({ point }) => ({ x: point.x - 20, y: point.y - 36, width: 40, height: 40 })),
    { x: 0, y: 0, width: 152, height: 53 },
    { x: screen.x - 61, y: 0, width: 61, height: 148 },
  ];
  for (const { element, point } of entries) {
    const label = select(".pin-label", element);
    if (!label) continue;
    label.hidden = false;
    const width = label.offsetWidth;
    const height = label.offsetHeight;
    const positions = [
      { side: "right", x: point.x + 23, y: point.y - 29 },
      { side: "left", x: point.x - 23 - width, y: point.y - 29 },
      { side: "above", x: point.x - width / 2, y: point.y - 40 - height },
      { side: "below", x: point.x - width / 2, y: point.y + 8 },
    ];
    const position = positions.find(({ x, y }) => x >= 5 && x + width <= screen.x - 5 && y >= 5 && y + height <= screen.y - 5
      && occupied.every((box) => x + width <= box.x || box.x + box.width <= x || y + height <= box.y || box.y + box.height <= y));
    label.hidden = !position;
    if (!position) continue;
    element.dataset.labelSide = position.side;
    occupied.push({ x: position.x - 3, y: position.y - 3, width: width + 6, height: height + 6 });
  }
}

function fitMap() {
  if (!map || state.view !== "map") return;
  map.closePopup();
  const narrow = map.getSize().x < 700;
  const options = { animate: false, paddingTopLeft: [24, narrow ? 185 : 155], paddingBottomRight: [narrow ? 28 : 76, 65], maxZoom: state.town || displayed.length === 1 ? 17 : 14 };
  if (displayed.length && (hasFilters() || state.section === "saved")) {
    map.fitBounds(L.latLngBounds(displayed.map(pointOf)), options);
  } else if (state.town) {
    map.setView(towns[state.town].point, options.maxZoom, { animate: false });
  } else {
    map.fitBounds(provinceBounds, options);
    provinceOverviewZoom = map.getZoom();
  }
  renderPins();
  updateProvinceFocus();
}

// Gestos cooperativos, como en Google Maps: el mapa no atrapa el desplazamiento de la página.
// Computadora: la rueda sola baja por la página y Ctrl (⌘ en Mac) + rueda hace zoom.
// Pantalla táctil: un dedo baja por la página y dos dedos mueven el mapa y hacen zoom.
function setupCooperativeGestures() {
  const container = map.getContainer();
  const hint = document.createElement("div");
  hint.className = "map-gesture-hint";
  hint.setAttribute("aria-hidden", "true");
  hint.hidden = true;
  byId("map-panel").append(hint);
  let hideTimer;
  let removeTimer;
  const showHint = (text) => {
    clearTimeout(hideTimer);
    clearTimeout(removeTimer);
    hint.textContent = text;
    hint.hidden = false;
    requestAnimationFrame(() => hint.classList.add("is-visible"));
    hideTimer = setTimeout(() => {
      hint.classList.remove("is-visible");
      removeTimer = setTimeout(() => { hint.hidden = true; }, 250);
    }, 1400);
  };
  const isMac = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent);
  container.addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.metaKey) return; // Leaflet hace el zoom (también el pellizco del trackpad).
    event.stopImmediatePropagation(); // La página se desplaza normalmente.
    showHint(isMac ? "Para acercar o alejar el mapa, usá ⌘ + rueda" : "Para acercar o alejar el mapa, usá Ctrl + rueda");
  }, { capture: true, passive: true });
  if (window.matchMedia("(pointer: coarse)").matches) {
    map.dragging.disable(); // Con un dedo se desplaza la página; el pellizco de dos dedos mueve y acerca el mapa.
    container.addEventListener("touchmove", (event) => {
      if (event.touches.length === 1) showHint("Usá dos dedos para mover el mapa");
    }, { passive: true });
  }
}

function syncMapControls() {
  select('[data-map="in"]').disabled = map.getZoom() >= map.getMaxZoom();
  select('[data-map="out"]').disabled = map.getZoom() <= map.getMinZoom();
}

if (map) {
  drawBaseMap();
  map.getContainer().setAttribute("aria-label", "Mapa de Misiones con calles. Usá las flechas para moverlo, Control más la rueda del mouse o los botones para acercar y alejar. En una pantalla táctil, usá dos dedos para mover el mapa y cambiar el zoom.");
  setupCooperativeGestures();
  map.on("zoomend", () => { renderPins(); syncMapControls(); updateProvinceFocus(); });
  map.on("moveend", () => { drawPlaceNames(); positionPinLabels(); });
  fitMap();
  drawStreetMap();
  drawProvinceFocus();
  syncMapControls();
  let mapSize = map.getSize();
  new ResizeObserver(() => {
    if (state.view !== "map") return;
    const previous = mapSize;
    map.invalidateSize({ pan: false });
    mapSize = map.getSize();
    if (!previous.equals(mapSize) && mapSize.x) {
      if (Math.abs(previous.x - mapSize.x) > 110) fitMap();
      else positionPinLabels();
    }
  }).observe(map.getContainer());
} else {
  select(".map-controls").hidden = true;
  byId("map-message").textContent = "El mapa no se pudo cargar. Podés seguir explorando las fichas en la lista.";
  byId("map-message").hidden = false;
}
function setCatalog(profiles, problem = "") {
  const firstLoad = catalogLoading || Boolean(catalogProblem);
  catalog = profiles;
  catalogProblem = problem;
  catalogLoading = false;
  updateSavedCount();
  renderResults();
  if (firstLoad && !problem) openLinkedProfile();
}

updateSavedCount();
renderResults();
window.addEventListener("hashchange", openLinkedProfile);

// Medición: una visita por pestaña y por día, y los contactos desde una ficha.
document.addEventListener("DOMContentLoaded", () => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    if (sessionStorage.getItem("midi.visita") !== today) { sessionStorage.setItem("midi.visita", today); trackEvent("visita"); }
  } catch { trackEvent("visita"); }
});
document.addEventListener("click", (event) => {
  const contact = event.target.closest("[data-contact-actions] a:not([data-social-link]), [data-contact-actions] [data-email-contact]");
  if (contact && activeProfile && !activeProfile.demo) trackEvent("contacto", activeProfile.id);
});
