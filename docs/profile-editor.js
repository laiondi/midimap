"use strict";

let ownerTools = [];
let ownerLocationMap = null, ownerLocationMarker = null, locationRequest = 0;

function equipmentMarkup(values, interactive = true) {
  if (!Array.isArray(values) || !values.length) return "";
  return '<section class="profile-equipment"><h3>Herramientas y máquinas</h3><ul class="equipment-tags">' +
    values.slice(0,20).map(name => interactive ? '<li><button type="button" data-tool-filter="' + escapeHtml(name) + '">' + escapeHtml(name) + '</button></li>' : '<li><span>' + escapeHtml(name) + '</span></li>').join("") + '</ul></section>';
}
function syncToolSuggestions() {
  const names = new Map();
  for (const profile of catalog) for (const name of profile.tools || []) {
    const key = MidiProfileFields.toolKey(name);
    if (key && !names.has(key)) names.set(key, name);
  }
  byId("public-tools").replaceChildren(...[...names.values()].sort((a,b)=>a.localeCompare(b,"es")).map(name => {
    const option = document.createElement("option"); option.value = name; return option;
  }));
}
function paintOwnerTools() {
  const slot = byId("owner-tools");
  slot.replaceChildren(...ownerTools.map((name,index) => {
    const item = document.createElement("li"), text = document.createElement("span"), button = document.createElement("button");
    text.textContent = name; button.type = "button"; button.textContent = "×";
    button.dataset.removeTool = String(index); button.setAttribute("aria-label", "Quitar " + name);
    item.append(text,button); return item;
  }));
  byId("tools-status").textContent = ownerTools.length + " de 20 herramientas. Se muestran y permiten buscar tu ficha cuando se apruebe la revisión.";
}
function setOwnerTools(values) { ownerTools = Array.isArray(values) ? [...values] : []; byId("draft-tool").value = ""; paintOwnerTools(); }
function commitToolInput() {
  const input = byId("draft-tool");
  if (!input.value.trim()) return;
  const additions = input.value.split(/[,;\n]/).map(v=>v.trim()).filter(Boolean);
  ownerTools = MidiProfileFields.tools([...ownerTools,...additions]); input.value = ""; paintOwnerTools();
}
byId("add-tool").addEventListener("click", () => { try { commitToolInput(); byId("draft-tool").focus(); } catch(e) { feedback("tools-status",e.message,true); } });
byId("draft-tool").addEventListener("keydown", event => { if(event.key === "Enter") { event.preventDefault(); byId("add-tool").click(); } });
byId("owner-tools").addEventListener("click", event => {
  const index = Number(event.target.closest("[data-remove-tool]")?.dataset.removeTool);
  if(Number.isInteger(index) && index>=0 && index<ownerTools.length) { ownerTools.splice(index,1); paintOwnerTools(); }
});
for(const id of ["tool-filter","draft-tool"]) byId(id).addEventListener("focus",syncToolSuggestions);
byId("tool-filter").addEventListener("input", event => { state.tool=event.target.value.trim(); renderResults(); });
document.addEventListener("click", event => {
  const button=event.target.closest("[data-tool-filter]"); if(!button)return;
  const tool=button.dataset.toolFilter;
  if(profileDialog.open)profileDialog.close();
  if(state.section!=="explore")setSection("explore");
  state.tool=tool; byId("tool-filter").value=tool; renderResults(); fitMap();
});

function locationMessage(text,error=false) { feedback("location-status",text,error); }
function currentOwnerPoint() {
  const lat=byId("draft-lat").value,lon=byId("draft-lon").value;
  return lat && lon && MidiProfileFields.point(Number(lat),Number(lon)) ? [Number(lat),Number(lon)] : null;
}
function placeOwnerMarker(point,recenter=false) {
  if(!ownerLocationMap)return;
  if(!point) { if(ownerLocationMarker)ownerLocationMarker.remove(); ownerLocationMarker=null; return; }
  if(!ownerLocationMarker) {
    ownerLocationMarker=L.marker(point,{draggable:true,autoPan:true,title:"Arrastrá para ubicar tu espacio",icon:L.divIcon({className:"owner-location-pin",html:'<span aria-hidden="true">●</span>',iconSize:[30,36],iconAnchor:[15,33]})}).addTo(ownerLocationMap);
    ownerLocationMarker.on("dragend",()=>setOwnerPoint(ownerLocationMarker.getLatLng().lat,ownerLocationMarker.getLatLng().lng));
  } else ownerLocationMarker.setLatLng(point);
  if(recenter)ownerLocationMap.setView(point,17,{animate:false});
}
function setOwnerPoint(lat,lon) {
  if(byId("draft-fields").disabled){placeOwnerMarker(currentOwnerPoint());return;}
  if(!MidiProfileFields.point(lat,lon)) { placeOwnerMarker(currentOwnerPoint()); locationMessage("Elegí una ubicación dentro de la zona de Misiones.",true); return; }
  byId("draft-lat").value=lat.toFixed(6);byId("draft-lon").value=lon.toFixed(6);
  placeOwnerMarker(currentOwnerPoint());locationMessage("Punto seleccionado. Confirmá que corresponda a tu espacio y guardá el borrador.");
}
function initOwnerLocation() {
  if(!window.L || !select(".location-details").open || !editorDialog.open)return;
  if(!ownerLocationMap) {
    ownerLocationMap=L.map("owner-location-map",{scrollWheelZoom:false,minZoom:6,maxZoom:19,maxBounds:[[-29,-57],[-24.8,-52.7]]});
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,referrerPolicy:"strict-origin-when-cross-origin",attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(ownerLocationMap);
    ownerLocationMap.on("click",event=>setOwnerPoint(event.latlng.lat,event.latlng.lng));
  }
  ownerLocationMap.invalidateSize({pan:false});
  const point=currentOwnerPoint(),town=towns[byId("draft-town").value];
  ownerLocationMap.setView(point || town?.point || [-26.9,-54.8],point?17:town?14:7,{animate:false});placeOwnerMarker(point);
}
function fillOwnerLocation() {
  locationRequest++;byId("location-results").replaceChildren();
  locationMessage(currentOwnerPoint()?"Punto cargado. Podés ajustarlo arrastrando el pin.":"Tocá el mapa o buscá la dirección para elegir el punto de tu ficha.");
  if(ownerLocationMap)placeOwnerMarker(currentOwnerPoint());
  setTimeout(initOwnerLocation,0);
}
select(".location-details").addEventListener("toggle",initOwnerLocation);
for(const id of ["draft-lat","draft-lon"])byId(id).addEventListener("change",()=>{locationRequest++;placeOwnerMarker(currentOwnerPoint(),true);});
for(const id of ["draft-address","draft-town"])byId(id).addEventListener("input",()=>{locationRequest++;byId("location-results").replaceChildren();});
byId("draft-town").addEventListener("change",()=>{if(!currentOwnerPoint())initOwnerLocation();});
byId("clear-location").addEventListener("click",()=>{locationRequest++;byId("draft-lat").value=byId("draft-lon").value="";placeOwnerMarker(null);locationMessage("La ficha se ubicará por localidad hasta que elijas un punto.");});
byId("use-my-location").addEventListener("click",()=>{
  if(!navigator.geolocation){locationMessage("Este navegador no puede obtener tu ubicación. Elegí el punto en el mapa.",true);return;}
  const request=++locationRequest,user=sessionUser?.id;
  locationMessage("Buscando tu ubicación. El navegador puede pedir permiso…");
  navigator.geolocation.getCurrentPosition(result=>{
    if(request!==locationRequest || sessionUser?.id!==user || !editorDialog.open)return;
    setOwnerPoint(result.coords.latitude,result.coords.longitude);initOwnerLocation();
  },()=>{if(request===locationRequest)locationMessage("No se pudo obtener la ubicación. Podés tocar el mapa o buscar la dirección.",true);},{enableHighAccuracy:true,timeout:12000,maximumAge:0});
});
// Buscador de direcciones. Primero OpenStreetMap (Nominatim), que tiene las calles de Misiones con
// coordenadas; Georef (datos.gob.ar) reconoce las calles pero en Misiones casi nunca trae el punto.
async function searchAddress(address,townName,signal){
  const results=[],seen=new Set();
  const add=(lat,lon,label)=>{lat=Number(lat);lon=Number(lon);if(!MidiProfileFields.point(lat,lon))return;const key=lat.toFixed(4)+","+lon.toFixed(4);if(seen.has(key))return;seen.add(key);results.push({lat,lon,label});};
  const short=row=>{const a=row.address||{};const street=[a.road||a.pedestrian||a.footway||row.name,a.house_number].filter(Boolean).join(" ");const place=a.city||a.town||a.village||a.municipality||townName;return [street||row.display_name?.split(",")[0],place].filter(Boolean).join(", ");};
  const nominatim=async params=>{
    const url=new URL("https://nominatim.openstreetmap.org/search");
    url.search=new URLSearchParams({format:"jsonv2",addressdetails:"1",countrycodes:"ar",limit:"5","accept-language":"es",...params}).toString();
    const response=await fetch(url,{signal,credentials:"omit"});
    if(!response.ok)throw Error("nominatim");
    const rows=await response.json();
    for(const row of Array.isArray(rows)?rows:[])add(row.lat,row.lon,short(row));
  };
  let failures=0;
  try{await nominatim({street:address,city:townName,state:"Misiones",country:"Argentina"});}catch(error){if(error.name==="AbortError")throw error;failures++;}
  if(!results.length){
    try{await nominatim({q:address+", "+townName+", Misiones, Argentina"});}catch(error){if(error.name==="AbortError")throw error;failures++;}
  }
  if(!results.length){
    try{
      const url=new URL("https://apis.datos.gob.ar/georef/api/v2.0/direcciones");
      url.search=new URLSearchParams({direccion:address,provincia:"54",localidad_censal:townName,max:"5"}).toString();
      const response=await fetch(url,{signal,credentials:"omit",referrerPolicy:"no-referrer"});
      if(!response.ok)throw Error("georef");
      const data=await response.json();
      for(const row of Array.isArray(data.direcciones)?data.direcciones:[])add(row.ubicacion?.lat,row.ubicacion?.lon,row.nomenclatura||address);
    }catch(error){if(error.name==="AbortError")throw error;failures++;}
  }
  if(!results.length && failures===3)throw Error("sin servicio");
  return results.slice(0,5);
}
byId("find-address").addEventListener("click",async()=>{
  const address=byId("draft-address").value.trim(),town=towns[byId("draft-town").value];
  if(address.length<4 || !town){locationMessage("Completá la localidad y una dirección con calle y altura.",true);return;}
  const request=++locationRequest,user=sessionUser?.id,controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  byId("find-address").disabled=true;byId("location-results").replaceChildren();locationMessage("Buscando la dirección…");
  try {
    const choices=await searchAddress(address,town.label,controller.signal);
    if(request!==locationRequest || user!==sessionUser?.id || !editorDialog.open)return;
    if(!choices.length){locationMessage("No se encontró esa dirección. Probá con otra forma de escribirla (por ejemplo, sin «Av.» o con la altura) o tocá el mapa para marcar el punto.",true);return;}
    byId("location-results").replaceChildren(...choices.map(row=>{
      const button=document.createElement("button");button.type="button";button.className="button secondary";button.textContent=row.label;
      button.addEventListener("click",()=>{if(request!==locationRequest||user!==sessionUser?.id||!editorDialog.open)return;setOwnerPoint(row.lat,row.lon);initOwnerLocation();});return button;
    }));
    locationMessage("Elegí un resultado y confirmá su posición en el mapa. La búsqueda devuelve una ubicación estimada.");
  } catch { if(request===locationRequest && sessionUser?.id===user)locationMessage("El servicio de direcciones no respondió. Podés elegir el punto directamente en el mapa.",true); }
  finally {clearTimeout(timer);byId("find-address").disabled=false;}
});
