"use strict";

const safetyLabels = {sin_alertas:"Sin alertas · espera aprobación de MiDi",revision_prioritaria:"Revisión prioritaria",bloqueada:"Bloqueada · admite pedido de revisión",pendiente_analisis:"Análisis pendiente · no publicable",aprobada:"Aprobada por MiDi",rechazada:"Rechazada y retirada",recibiendo:"Carga o análisis interrumpido"};
const safetyReasons = {sexual:"Contenido sexual",violence:"Violencia", "violence/graphic":"Violencia gráfica", "self-harm":"Autolesiones",servicio_no_configurado:"El servicio de análisis requiere configuración",analisis_no_disponible:"El servicio de análisis no está disponible temporalmente",clave_analisis_invalida:"OpenAI rechazó la clave de análisis (401)",analisis_sin_permiso:"La clave no tiene permisos para analizar imágenes (403)",cuota_analisis_agotada:"El proveedor informó cuota insuficiente",limite_analisis:"Se alcanzó el límite de solicitudes de análisis (429)",solicitud_analisis_invalida:"El proveedor rechazó la solicitud de análisis (400)",respuesta_analisis_invalida:"El proveedor devolvió una respuesta de análisis incompleta",analisis_tiempo_agotado:"El análisis superó el tiempo de espera",analisis_sin_conexion:"No se pudo conectar con el servicio de análisis"};
let safetyEpoch=0, safetyOwnerEpoch=0, safetyRows=[], safetyOwnRows=[], safetyReports=[], safetyRestrictions=[], contentReportId=null;

function clearSafety(preserveReport=false) {
  safetyEpoch++;safetyOwnerEpoch++;safetyRows=[];safetyOwnRows=[];safetyReports=[];safetyRestrictions=[];
  for(const id of ["safety-images","safety-owner-images","safety-reports","safety-restrictions"]) byId(id).replaceChildren();
  if(!preserveReport){contentReportId=null;byId("content-report-form").reset();if(byId("content-report-dialog").open)byId("content-report-dialog").close();}
}
function safetySummary(row) {
  return `<p class="safety-state">${escapeHtml(safetyLabels[row.estado]||row.estado)}</p>${row.motivos?.length?`<p class="field-help">Señales: ${row.motivos.map(m=>escapeHtml(safetyReasons[m]||"Revisión requerida")).join(" · ")}</p>`:""}${row.origen==="anterior"?'<p class="field-help">Imagen anterior a este control: no tiene análisis automático.</p>':""}${row.nota?`<p>${escapeHtml(row.nota)}</p>`:""}${row.apelacion?`<p><strong>Pedido del titular:</strong> ${escapeHtml(row.apelacion)}</p>`:""}`;
}
async function loadOwnImageSafety() {
  const user=sessionUser?.id, request=++safetyOwnerEpoch;
  if(!user||canManage||!ownerDraft?.id)return;
  const slot=byId("safety-owner-images");
  try {
    const rows=await backend.ownerImages();
    if(request!==safetyOwnerEpoch||sessionUser?.id!==user||canManage)return;
    safetyOwnRows=rows;
    if(rows.some(row=>["bloqueada","revision_prioritaria","pendiente_analisis"].includes(row.estado)))slot.closest("details").open=true;
    slot.innerHTML=rows.length?rows.map((row,index)=>`<article class="safety-card"><h4>Imagen ${index+1}</h4>${safetySummary(row)}<div class="dialog-actions">${row.estado==="bloqueada"&&!row.apelacion?`<button type="button" class="button secondary" data-image-appeal="${escapeHtml(row.id)}">Solicitar revisión</button>`:""}${row.estado==="aprobada"?`<button type="button" class="text-button" data-safe-cover="${escapeHtml(row.id)}">Usar como portada</button><button type="button" class="text-button" data-safe-gallery="${escapeHtml(row.id)}">Agregar a galería</button>`:""}</div></article>`).join(""):'<p class="field-help">Todavía no hay imágenes cargadas.</p>';
  } catch {
    if(request===safetyOwnerEpoch&&sessionUser?.id===user)slot.innerHTML='<p class="field-help">No se pudieron actualizar los estados. Volvé a intentarlo.</p>';
  }
}
async function loadSafetyAdmin() {
  const user=sessionUser?.id, request=++safetyEpoch;
  if(!canManage||!user)return;
  const [rows,reports,restrictions]=await Promise.all([backend.moderationImages(byId("safety-filter").value),backend.contentReports(),backend.publicationRestrictions()]);
  if(request!==safetyEpoch||sessionUser?.id!==user||!canManage||adminView!=="seguridad")return;
  safetyRows=rows;safetyReports=reports;safetyRestrictions=restrictions;
  byId("safety-demo-note").hidden=backend.mode!=="demo";
  byId("safety-images").innerHTML=rows.length?rows.map(row=>{
    const title=reviewQueue.find(f=>f.id===row.ficha)?.nombre||catalog.find(f=>f.id===row.ficha)?.name||(row.bucket==="fotos-patrocinios"?"Imagen de patrocinio":"Imagen de una ficha");
    const noteId="safety-note-"+row.id;
    return `<article class="safety-card" data-safety-image="${escapeHtml(row.id)}"><h3>${escapeHtml(title)}</h3>${safetySummary(row)}<p class="field-help">Cuenta ${escapeHtml(row.titular)} · versión ${row.version}</p><div class="safety-preview" data-safety-preview="${escapeHtml(row.id)}" hidden></div><button type="button" class="text-button" data-safety-action="mostrar" data-image-id="${escapeHtml(row.id)}">Mostrar imagen para revisar</button><label for="${escapeHtml(noteId)}">Motivo de la decisión</label><textarea id="${escapeHtml(noteId)}" maxlength="500" rows="2" placeholder="Explicá la decisión en 5 a 500 caracteres"></textarea><div class="dialog-actions">${["sin_alertas","revision_prioritaria"].includes(row.estado)?`<button type="button" class="button secondary" data-safety-action="aprobar" data-image-id="${escapeHtml(row.id)}">Aprobar imagen</button>`:""}${row.origen!=="anterior"&&["pendiente_analisis","revision_prioritaria","bloqueada","recibiendo"].includes(row.estado)?`<button type="button" class="button secondary" data-safety-action="reanalizar" data-image-id="${escapeHtml(row.id)}">${row.bucket==="fotos-patrocinios"?"Recuperar imagen de publicidad":"Reintentar análisis"}</button>`:""}<button type="button" class="text-button danger-link" data-safety-action="rechazar" data-image-id="${escapeHtml(row.id)}">${row.estado==="rechazada"?"Reintentar eliminación del archivo":"Rechazar y retirar"}</button>${row.bucket==="fotos-fichas"?`<button type="button" class="text-button danger-link" data-safety-action="suspender" data-image-id="${escapeHtml(row.id)}">Suspender publicaciones de esta cuenta</button>`:""}</div></article>`;
  }).join(""):'<p>No hay imágenes en este filtro.</p>';
  byId("safety-reports").innerHTML=reports.length?reports.map(row=>`<article class="safety-card"><h4>${escapeHtml(row.nombre)}</h4><p>${escapeHtml(row.motivo)}</p><div class="dialog-actions"><button class="button secondary" type="button" data-safety-profile="${escapeHtml(row.ficha)}">Revisar ficha</button><button class="text-button" type="button" data-safety-report="${escapeHtml(row.id)}">Marcar revisado</button></div></article>`).join(""):'<p>No hay reportes pendientes del mapa. Los reportes de Conecta siguen disponibles en App.</p>';
  byId("safety-restrictions").innerHTML=restrictions.length?restrictions.map(row=>`<article class="safety-card"><h4>Cuenta ${escapeHtml(row.usuario)}</h4><p>${escapeHtml(row.motivo)}</p><button class="button secondary" type="button" data-safety-enable="${escapeHtml(row.usuario)}">Rehabilitar publicaciones</button></article>`).join(""):'<p>No hay cuentas con publicaciones suspendidas.</p>';
}
byId("safety-filter").addEventListener("change",()=>void runAction(managementPanel,"review-message",loadSafetyAdmin,"No se pudo cargar Seguridad."));
byId("safety-owner-refresh").addEventListener("click",()=>void loadOwnImageSafety());
byId("safety-owner-images").addEventListener("click",event=>{
  const button=event.target.closest("button");if(!button||busyPanels.has(editorDialog)||ownerDraft?.estado==="en_revision")return;
  const id=button.dataset.imageAppeal||button.dataset.safeCover||button.dataset.safeGallery,row=safetyOwnRows.find(r=>r.id===id);if(!row)return;
  const user=sessionUser?.id;
  void runAction(editorDialog,"editor-message",async()=>{
    if(button.dataset.imageAppeal){const note=prompt("Explicá por qué esta imagen debería revisarse (5 a 500 caracteres).");if(note===null)return;await backend.appealImage(row,note.trim());if(sessionUser?.id!==user)return;feedback("editor-message","Pedido enviado a MiDi. La imagen sigue privada.");}
    else {
      if(row.estado!=="aprobada"||!ownerDraft?.id)return;
      if(button.dataset.safeCover){ownerPhoto=row.ruta;await paintOwnerPhoto();}
      else {if(ownerGallery.length>=4)throw Error("La galería admite hasta 4 imágenes.");if(!ownerGallery.includes(row.ruta))ownerGallery.push(row.ruta);await paintOwnerMedia();}
      feedback("editor-message","Guardá el borrador para conservar el cambio.");
    }
    await loadOwnImageSafety();
  },"No se pudo actualizar la imagen.");
});
byId("admin-seguridad").addEventListener("click",event=>{
  const button=event.target.closest("button");if(!button||busyPanels.has(managementPanel)||!canManage)return;
  const user=sessionUser?.id;
  void runAction(managementPanel,"review-message",async()=>{
    const row=safetyRows.find(r=>r.id===button.dataset.imageId),action=button.dataset.safetyAction;
    if(action&&row){
      if(action==="mostrar"){
        const src=MidiProfileMedia.imageUrl(await backend.moderationPhoto(row),backend.mode==="demo");if(!src)throw Error("No se pudo abrir la imagen.");if(sessionUser?.id!==user||adminView!=="seguridad")return;
        const slot=select('[data-safety-preview="'+row.id+'"]');if(!slot)return;
        const image=new Image();image.alt="Imagen privada enviada para revisión";image.src=src;slot.replaceChildren(image);slot.hidden=false;button.hidden=true;return;
      }
      const note=byId("safety-note-"+row.id).value.trim();
      if(action==="suspender"){
        if(!confirm("¿Suspender las publicaciones de esta cuenta? Se retirará su ficha, se cerrarán sus oportunidades y se desactivará Conecta."))return;
        await backend.restrictPublishing(row.titular,true,note);
      }else{
        if(action==="rechazar"&&!confirm("¿Rechazar y borrar esta imagen? Si ya estaba publicada, se pausará la ficha o se retirará el anuncio que la utiliza."))return;
        await backend.moderateImage(row,action,note);
      }
    }else if(button.dataset.safetyReport){const report=safetyReports.find(r=>r.id===button.dataset.safetyReport);if(report)await backend.resolveContentReport(report);}
    else if(button.dataset.safetyEnable){const note=prompt("Motivo para rehabilitar las publicaciones (5 a 500 caracteres).");if(note===null)return;await backend.restrictPublishing(button.dataset.safetyEnable,false,note.trim());}
    else if(button.dataset.safetyProfile){await renderAdmin("fichas");await chooseReview(button.dataset.safetyProfile);return;}
    if(sessionUser?.id!==user||!canManage)return;
    await Promise.all([loadSafetyAdmin(),refreshDirectory(),refreshSponsors(),refreshAdminNotifications(false)]);
    feedback("review-message","Seguridad actualizada. La aprobación de una imagen no publica por sí sola una ficha.");
  },"No se pudo completar la revisión. Actualizá la lista antes de reintentar.");
});

function openContentReport(id) {
  const profile=findProfile(id);if(!profile)return;
  contentReportId=id;byId("content-report-form").reset();byId("content-report-form").querySelector('button[type="submit"]').disabled=false;byId("content-report-profile").textContent=profile.name;
  feedback("content-report-message");showPanel(byId("content-report-dialog"));
}
document.addEventListener("click",event=>{const button=event.target.closest("[data-report-content]");if(button)openContentReport(button.dataset.reportContent);});
byId("content-report-form").addEventListener("submit",event=>{
  event.preventDefault();
  void runAction(byId("content-report-dialog"),"content-report-message",async()=>{
    if(!sessionUser){await showAccess("report");return;}
    const user=sessionUser.id;
    await backend.reportContent(contentReportId,byId("content-report-note").value.trim());
    if(user!==sessionUser?.id)return;
    feedback("content-report-message","Reporte enviado. MiDi lo revisará.");
    byId("content-report-form").querySelector('button[type="submit"]').disabled=true;
  },"No se pudo enviar el reporte.");
});
