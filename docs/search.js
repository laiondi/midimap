"use strict";

// Buscador del mapa: entiende sinónimos del rubro, plurales y errores de tipeo,
// y ordena por relevancia. Todo ocurre en el navegador, sin tocar la base de datos.
//
// Para sumar variantes, agregá palabras a un grupo de SINONIMOS (o un grupo nuevo).
// Cada grupo reúne formas de decir lo mismo; buscar cualquiera encuentra las demás.
// Una palabra con "~" adelante funciona en un solo sentido: buscarla encuentra el grupo,
// pero el grupo no la busca a ella (sirve para palabras muy comunes, como "marca").
(() => {
  const SINONIMOS = [
    // Gráfica y comunicación
    ["logo", "logotipo", "isologo", "isotipo", "imagotipo", "~marca", "branding", "identidad visual", "identidad corporativa", "imagen de marca"],
    ["diseno grafico", "grafica", "comunicacion visual", "disenador grafico", "piezas graficas"],
    ["publicidad", "publicitario", "campana", "aviso", "anuncio", "agencia"],
    ["redes", "redes sociales", "social media", "community manager", "contenido digital", "instagram", "posteos", "historias"],
    ["flyer", "folleto", "volante", "triptico", "diptico", "afiche", "poster"],
    ["tarjeta", "tarjetas personales", "tarjeta de presentacion"],
    ["editorial", "libro", "revista", "catalogo", "maquetacion", "diagramacion", "encuadernacion", "publicacion"],
    ["tipografia", "fuente", "letra", "lettering", "caligrafia"],
    ["ilustracion", "ilustrador", "dibujo", "dibujante", "mural", "muralista"],
    ["infografia", "diseno de informacion", "visualizacion de datos"],
    // Impresión y cartelería
    ["imprenta", "impresion", "imprimir", "grafica", "offset", "impresion digital", "copias", "fotocopias"],
    ["cartel", "carteleria", "letrero", "rotulacion", "rotulo", "senaletica", "senalizacion", "banner", "lona", "gigantografia", "corporeo", "luminoso"],
    ["sticker", "calcomania", "autoadhesivo", "vinilo", "ploteo", "ploter", "vinilo de corte", "vinilos"],
    ["etiqueta", "etiquetas", "rotulo", "marbete"],
    ["packaging", "envase", "empaque", "embalaje", "caja", "estuche", "bolsa"],
    // Textil e indumentaria
    ["remera", "camiseta", "buzo", "campera", "ropa", "indumentaria", "prenda", "uniforme", "moda", "vestimenta"],
    ["textil", "tela", "tejido", "telar", "hilado"],
    ["confeccion", "costura", "coser", "molderia", "moldes", "taller textil", "modista"],
    ["estampado", "estampar", "serigrafia", "sublimacion", "sublimar", "transfer", "dtf", "vinilo textil", "bordado", "bordar"],
    ["cuero", "marroquineria", "calzado", "zapato", "cartera", "billetera", "talabarteria"],
    ["joya", "joyeria", "orfebreria", "plateria", "bijouterie", "accesorios", "anillo", "collar"],
    ["tapiceria", "tapizado", "tapizar", "retapizado"],
    // Producto, objetos y materiales
    ["diseno industrial", "diseno de producto", "~producto", "~objeto", "desarrollo de producto"],
    ["mueble", "mobiliario", "carpinteria", "carpintero", "ebanisteria", "madera", "melamina"],
    ["metal", "herreria", "herrero", "metalurgica", "soldadura", "chapa", "hierro", "acero", "aluminio"],
    ["impresion 3d", "impresora 3d", "3d", "filamento", "resina", "pla", "fdm", "sla"],
    ["modelado 3d", "render", "renders", "cad", "modelado", "visualizacion 3d"],
    ["prototipado", "prototipo", "maqueta", "matriceria", "molde", "matriz"],
    ["laser", "corte laser", "grabado laser", "grabado", "cnc", "router", "fresado", "fresadora", "corte"],
    ["acrilico", "plastico", "resina", "termoformado", "pvc"],
    ["ceramica", "alfareria", "arcilla", "torno", "esmaltado"],
    ["fibras vegetales", "cesteria", "tacuapi", "mimbre", "junco", "artesania"],
    ["vidrio", "vidrieria", "espejo", "marmol", "marmoleria", "granito"],
    ["pintura", "terminaciones", "laqueado", "lustre", "barniz", "acabado"],
    // Espacio y arquitectura
    ["arquitectura", "arquitecto", "obra", "plano", "planos", "anteproyecto", "urbanismo"],
    ["interiorismo", "interiores", "decoracion", "ambientacion", "local comercial", "vidriera", "reforma"],
    ["iluminacion", "luminaria", "lampara", "luces", "luz", "led"],
    ["paisajismo", "jardin", "parque", "espacio verde"],
    ["stand", "stands", "escenografia", "exposicion", "~muestra", "feria", "~evento", "montaje"],
    // Digital y audiovisual
    ["web", "pagina web", "sitio web", "landing", "tienda online", "ecommerce", "programacion", "desarrollo web", "wordpress"],
    ["app", "aplicacion", "ux", "ui", "interfaz", "experiencia de usuario", "diseno digital"],
    ["video", "audiovisual", "filmacion", "filmar", "edicion de video", "rodaje", "spot", "reel", "camarografo"],
    ["animacion", "motion", "motion graphics", "2d", "animador"],
    ["foto", "fotografia", "fotografo", "sesion de fotos", "fotos de producto", "estudio fotografico"],
    ["sonido", "audio", "sonoro", "musica", "grabacion", "podcast", "locucion", "jingle"],
    ["videojuego", "juego", "gaming", "game"],
    ["realidad virtual", "vr", "realidad aumentada", "ar", "inmersivo", "360"],
    // Recursos
    ["alquiler", "alquilar", "renta", "prestamo", "equipos", "equipamiento"],
    ["camara", "lente", "objetivo", "tripode", "estabilizador", "drone", "dron", "gimbal"],
    ["espacio", "coworking", "sala", "locacion", "set", "espacio de trabajo"],
    // Herramientas de software
    ["illustrator", "adobe illustrator", "ai", "vectorial", "vector"],
    ["photoshop", "adobe photoshop", "retoque", "edicion de fotos"],
    ["indesign", "adobe indesign"],
    ["premiere", "after effects", "davinci", "final cut", "edicion"],
    ["autocad", "cad", "revit", "sketchup", "archicad"],
    ["blender", "rhino", "fusion 360", "solidworks", "3ds max", "cinema 4d"],
    ["figma", "canva", "corel", "coreldraw"],
  ];

  const plain = (value) => String(value || "").toLocaleLowerCase("es-AR").normalize("NFD")
    .replace(/\p{Diacritic}/gu, "").replace(/[^a-z0-9ñ]+/g, " ").trim();

  // Raíz simple: saca plurales y algunas terminaciones frecuentes del español.
  const stem = (word) => {
    if (word.length <= 3 || /\d/.test(word)) return word;
    if (word.endsWith("ces") && word.length > 4) return word.slice(0, -3) + "z";
    if (word.endsWith("iones")) return word.slice(0, -2);
    if (word.endsWith("es") && word.length > 4 && !/[aeiou]es$/.test(word)) return word.slice(0, -2);
    if (word.endsWith("s")) return word.slice(0, -1);
    return word;
  };
  // Palabras que no ayudan a encontrar nada y se ignoran.
  const VACIAS = new Set(("a al algo algun alguna alguien ante bajo como con contra cual cuando de del desde donde " +
    "el ella en entre es esta este eso hacer hago haga hay la las le lo los mas me mi mis muy necesito " +
    "necesitamos necesitas o otra otro para pero por que quien quiero queremos se sin sobre su sus tan te " +
    "tengo tu un una uno unos unas y ya busco buscamos buscando alguien quisiera podria puede pueden " +
    "servicio servicios").split(" ").map((word) => stem(word)));

  const stems = (text) => plain(text).split(" ").filter(Boolean).map(stem);
  const phrase = (text) => stems(text).join(" ");

  // Cada variante (palabra o frase) apunta a todas las formas de su grupo.
  const synonymsOf = new Map();
  for (const group of SINONIMOS) {
    const forms = [...new Set(group.filter((word) => !word.startsWith("~")).map(phrase).filter(Boolean))];
    const oneWay = group.filter((word) => word.startsWith("~")).map((word) => phrase(word.slice(1))).filter(Boolean);
    for (const form of [...forms, ...oneWay]) {
      const known = synonymsOf.get(form) || new Set([form]);
      for (const other of forms) known.add(other);
      synonymsOf.set(form, known);
    }
  }

  const FIELD_WEIGHTS = [["name", 3], ["category", 2.5], ["services", 2], ["tools", 2], ["tags", 2], ["processes", 1.5],
    ["materials", 1.5], ["description", 1], ["town", 1], ["scale", 0.5], ["address", 0.5]];

  const indexCache = new WeakMap();
  function profileIndex(profile, extra) {
    if (indexCache.has(profile)) return indexCache.get(profile);
    const values = {
      name: profile.name, services: profile.services, description: profile.description, address: profile.address,
      town: extra.town, category: extra.category, processes: profile.processes, materials: profile.materials,
      scale: profile.scale, tools: (profile.tools || []).join(" "), tags: (profile.tags || []).join(" "),
    };
    const fields = FIELD_WEIGHTS.map(([key, weight]) => {
      const words = stems(values[key]);
      return { weight, words, set: new Set(words), text: ` ${words.join(" ")} ` };
    });
    const index = { fields, vocabulary: new Set(fields.flatMap((field) => field.words)) };
    indexCache.set(profile, index);
    return index;
  }

  function distance(a, b, limit) {
    if (Math.abs(a.length - b.length) > limit) return limit + 1;
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
      const current = [i];
      let best = i;
      for (let j = 1; j <= b.length; j += 1) {
        current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) current[j] = Math.min(current[j], previous[j - 2] + 1);
        best = Math.min(best, current[j]);
      }
      if (best > limit) return limit + 1;
      previous = current;
    }
    return previous[b.length];
  }

  // Convierte la búsqueda en "conceptos": cada palabra (o frase conocida) con sus variantes.
  function concepts(query, vocabulary) {
    const words = stems(query).filter((word) => !VACIAS.has(word));
    const result = [];
    for (let i = 0; i < words.length; i += 1) {
      // Primero intenta frases conocidas de hasta 3 palabras ("corte laser", "pagina web").
      let used = 1;
      let variants = null;
      for (let size = Math.min(3, words.length - i); size >= 2; size -= 1) {
        const candidate = words.slice(i, i + size).join(" ");
        if (synonymsOf.has(candidate)) { variants = synonymsOf.get(candidate); used = size; break; }
      }
      const word = words[i];
      const exact = new Map([[used > 1 ? words.slice(i, i + used).join(" ") : word, 1]]);
      for (const variant of variants || synonymsOf.get(word) || []) if (!exact.has(variant)) exact.set(variant, 0.8);
      // Errores de tipeo: si la palabra no existe en ninguna ficha, prueba las parecidas.
      if (used === 1 && word.length >= 4 && !vocabulary.has(word)) {
        const limit = word.length >= 8 ? 2 : 1;
        for (const known of vocabulary) {
          if (known.length >= 4 && !exact.has(known) && distance(word, known, limit) <= limit) {
            exact.set(known, 0.6);
            for (const variant of synonymsOf.get(known) || []) if (!exact.has(variant)) exact.set(variant, 0.5);
          }
        }
        for (const [form] of synonymsOf) {
          if (!form.includes(" ") && !exact.has(form) && form.length >= 4 && distance(word, form, limit) <= limit) {
            for (const variant of synonymsOf.get(form)) if (!exact.has(variant)) exact.set(variant, 0.55);
          }
        }
      }
      result.push(exact);
      i += used - 1;
    }
    return result;
  }

  function conceptScore(index, variants) {
    let best = 0;
    for (const field of index.fields) {
      for (const [variant, quality] of variants) {
        let hit = 0;
        if (variant.includes(" ")) hit = field.text.includes(` ${variant} `) ? 1 : 0;
        else if (field.set.has(variant)) hit = 1;
        else if (variant.length >= 3 && field.words.some((word) => word.startsWith(variant))) hit = 0.85;
        // Como el buscador anterior: también vale un pedazo en el medio de una palabra ("grafia" → "serigrafia").
        else if (variant.length >= 2 && field.text.includes(variant)) hit = 0.7;
        if (hit) best = Math.max(best, hit * quality * field.weight);
      }
    }
    return best;
  }

  // Devuelve las fichas ordenadas por relevancia. Si ninguna tiene todo lo buscado,
  // muestra las que tienen parte, y lo indica con loose: true.
  function search(profiles, query, describe) {
    const vocabulary = new Set();
    const indexes = profiles.map((profile) => {
      const index = profileIndex(profile, describe(profile));
      for (const word of index.vocabulary) vocabulary.add(word);
      return index;
    });
    const wanted = concepts(query, vocabulary);
    if (!wanted.length) return { results: profiles, loose: false };
    const scored = profiles.map((profile, i) => {
      const scores = wanted.map((variants) => conceptScore(indexes[i], variants));
      return { profile, matched: scores.filter(Boolean).length, score: scores.reduce((a, b) => a + b, 0) };
    });
    const byRelevance = (a, b) => b.matched - a.matched || b.score - a.score;
    const strict = scored.filter((item) => item.matched === wanted.length).sort(byRelevance);
    if (strict.length) return { results: strict.map((item) => item.profile), loose: false };
    const partial = scored.filter((item) => item.matched > 0).sort(byRelevance);
    return { results: partial.map((item) => item.profile), loose: partial.length > 0 };
  }

  globalThis.MidiSearch = Object.freeze({ search, SINONIMOS });
})();
