"use strict";

// Recomendaciones entre fichas del mapa. Reemplazan la calificación con estrellas.
// Solo recomienda una cuenta con su ficha aprobada y publicada, y la recomendación lleva su nombre.

const RECOMMENDERS_SHOWN = 6;
let recommendationState = { user: undefined, mine: null, recommended: new Set() };
let pendingRecommendation = null;
let recommendationRequest = 0;

function recommendationCountLabel(count) {
  return count === 1 ? "1 recomendación" : count + " recomendaciones";
}

// Resumen breve para las tarjetas del directorio.
function recommendationBadge(profile) {
  const count = profile.recommendationCount || 0;
  if (!count) return "";
  return `<span class="recommend-badge" title="Recomendada por ${count === 1 ? "1 ficha" : count + " fichas"} del mapa">${icon("heart")}<span>${count}</span><span class="sr-only"> ${recommendationCountLabel(count)}</span></span>`;
}

// Sección completa dentro de la ficha.
function recommendationSection(profile) {
  const recommenders = profile.recommenders || [];
  const count = profile.recommendationCount || recommenders.length;
  const shown = recommenders.slice(0, RECOMMENDERS_SHOWN);
  const hidden = recommenders.slice(RECOMMENDERS_SHOWN);
  const chip = (entry) => `<li><button type="button" class="recommender-chip" data-recommender="${escapeHtml(entry.id)}">${escapeHtml(entry.name)}</button>${
    canManage ? `<button type="button" class="icon-button recommender-remove" data-remove-recommendation="${escapeHtml(entry.id)}" aria-label="Quitar la recomendación de ${escapeHtml(entry.name)}" title="Quitar recomendación (Gestión)">${icon("close")}</button>` : ""}</li>`;
  const list = count
    ? `<p class="recommend-lead">Recomendada por ${count === 1 ? "1 ficha" : count + " fichas"} del mapa</p>
      <ul class="recommender-list">${shown.map(chip).join("")}</ul>
      ${hidden.length ? `<details class="recommender-more"><summary>Ver ${hidden.length} más</summary><ul class="recommender-list">${hidden.map(chip).join("")}</ul></details>` : ""}`
    : '<p class="recommend-lead">Todavía no tiene recomendaciones.</p>';
  return `<section class="profile-recommendations" aria-labelledby="recommend-title">
    <div class="recommend-head">
      <h3 id="recommend-title">${icon("heart")} Recomendaciones</h3>
      <button type="button" class="button secondary recommend-button" id="recommend-button" data-recommend="${escapeHtml(profile.id)}" hidden>${icon("heart")}<span>Recomendar</span></button>
    </div>
    ${list}
    <p class="recommend-help">Solo pueden recomendar quienes tienen su ficha aprobada en el mapa, y cada recomendación muestra su nombre.</p>
    <p id="recommend-message" class="inline-feedback" role="status" hidden></p>
  </section>`;
}

async function loadRecommendationState(force = false) {
  const userId = sessionUser?.id || null;
  if (!force && recommendationState.user === userId) return recommendationState;
  if (!backend?.recommendationState || !userId) {
    recommendationState = { user: userId, mine: null, recommended: new Set() };
    return recommendationState;
  }
  try {
    const state = await backend.recommendationState();
    recommendationState = { user: userId, mine: state.mine, recommended: new Set(state.recommended) };
  } catch {
    recommendationState = { user: userId, mine: null, recommended: new Set() };
  }
  return recommendationState;
}

// Ajusta el botón según la cuenta: sin sesión, sin ficha, ficha propia o ya recomendada.
async function paintRecommendationControls(profile) {
  const request = ++recommendationRequest;
  const button = byId("recommend-button");
  if (!button || !backend) return;
  const state = await loadRecommendationState();
  if (request !== recommendationRequest || !byId("recommend-button")) return;
  const label = button.querySelector("span");
  button.classList.remove("is-recommended");
  if (sessionUser && state.mine === profile.id) {
    button.hidden = true;
    return;
  }
  if (state.recommended.has(profile.id)) {
    button.classList.add("is-recommended");
    label.textContent = "La recomendás · Retirar";
    button.setAttribute("aria-label", "Retirar tu recomendación");
  } else {
    label.textContent = "Recomendar";
    button.removeAttribute("aria-label");
  }
  button.hidden = false;
}

function reopenProfile(id, message) {
  const profile = findProfile(id);
  if (!profile) return;
  openProfile(profile);
  if (message) feedback("recommend-message", message);
}

async function toggleRecommendation(id) {
  pendingRecommendation = id;
  if (!sessionUser) {
    await showAccess("recommend");
    return;
  }
  const state = await loadRecommendationState();
  if (!state.mine) {
    feedback("recommend-message", "Para recomendar necesitás tener tu ficha aprobada y publicada en el mapa. Podés crearla desde Sumá tu perfil.", true);
    pendingRecommendation = null;
    return;
  }
  const withdrawing = state.recommended.has(id);
  await runAction(profileDialog, "recommend-message", async () => {
    if (withdrawing) await backend.unrecommend(id);
    else await backend.recommend(id);
    pendingRecommendation = null;
    await loadRecommendationState(true);
    await refreshDirectory();
    reopenProfile(id, withdrawing ? "Retiraste tu recomendación." : "Tu recomendación se publicó con el nombre de tu ficha.");
  }, withdrawing ? "No se pudo retirar la recomendación." : "No se pudo publicar la recomendación.");
}

// Después de ingresar, vuelve a la ficha que la persona quería recomendar.
async function resumeRecommendation() {
  const id = pendingRecommendation;
  if (!id) return showAccess();
  if (accessDialog.open) accessDialog.close();
  await loadRecommendationState(true);
  reopenProfile(id);
  if (!recommendationState.mine) {
    feedback("recommend-message", "Para recomendar necesitás tener tu ficha aprobada y publicada en el mapa. Podés crearla desde Sumá tu perfil.", true);
    pendingRecommendation = null;
    return;
  }
  if (!recommendationState.recommended.has(id)) await toggleRecommendation(id);
  else pendingRecommendation = null;
}

// Los enlaces viejos de invitación a calificar (#perfil=…&resena=…) abren la ficha.
function openLinkedRating() {
  const link = new URLSearchParams(location.hash.slice(1));
  if (!link.has("resena")) return;
  const id = link.get("perfil");
  history.replaceState(null, "", id ? "#perfil=" + id : location.pathname + location.search);
  const profile = findProfile(id);
  if (profile) openProfile(profile);
}
window.addEventListener("hashchange", openLinkedRating);

profileDialog.addEventListener("click", (event) => {
  const recommender = event.target.closest("[data-recommender]");
  if (recommender) {
    openProfile(findProfile(recommender.dataset.recommender));
    return;
  }
  const toggle = event.target.closest("[data-recommend]");
  if (toggle) {
    void toggleRecommendation(toggle.dataset.recommend);
    return;
  }
  const remove = event.target.closest("[data-remove-recommendation]");
  if (remove && canManage && activeProfile?.id) {
    const id = activeProfile?.id;
    const name = remove.previousElementSibling?.textContent || "esta ficha";
    if (!confirm(`¿Quitar la recomendación de "${name}"?`)) return;
    void runAction(profileDialog, "recommend-message", async () => {
      await backend.removeRecommendation(id, remove.dataset.removeRecommendation);
      await refreshDirectory();
      reopenProfile(id, "Se quitó la recomendación.");
    }, "No se pudo quitar la recomendación.");
  }
});
