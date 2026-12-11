const porId = (id) => document.getElementById(id);
const claves = ["cpu", "memoria", "disco"];
const nombres = {
  cpu: "CPU",
  memoria: "Memoria RAM",
  disco: "Disco raíz",
  todas: "Comparativa global",
};
const CIRCUNFERENCIA = 2 * Math.PI * 29;
const INTERVALO_MS = 5000;

const modoCaptura = document.body.dataset.modo === "captura";
const ZONA = "America/Bogota";
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const formato = new Intl.NumberFormat("es-CO", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const formatoHora = (fecha) =>
  new Date(fecha).toLocaleTimeString("es-CO", {
    hour12: false,
    timeZone: ZONA,
  });

const formatoFecha = (fecha) =>
  new Date(fecha).toLocaleDateString("es-CO", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: ZONA,
  });

let muestras = [];
let serie = "cpu";
let escalaCompleta = false;
let indiceActivo = null;
let ultimaMarcaVista = null;
let valoresMostrados = { cpu: 0, memoria: 0, disco: 0 };
let progresoCurva = 1;
let inicioAnimCurva = 0;
let ultimoCicloInicio = performance.now();

function leerPaleta() {
  const css = getComputedStyle(document.documentElement);
  const v = (prop) => css.getPropertyValue(prop).trim();
  return {
    cpu: {
      linea: v("--cpu-bright") || "#34d399",
      suave: v("--cpu-soft") || "rgba(16,185,129,0.16)",
      glow: v("--cpu-glow") || "rgba(16,185,129,0.45)",
    },
    memoria: {
      linea: v("--memoria-bright") || "#38bdf8",
      suave: v("--memoria-soft") || "rgba(56,189,248,0.16)",
      glow: v("--memoria-glow") || "rgba(56,189,248,0.45)",
    },
    disco: {
      linea: v("--disco-bright") || "#fbbf24",
      suave: v("--disco-soft") || "rgba(245,158,11,0.16)",
      glow: v("--disco-glow") || "rgba(245,158,11,0.45)",
    },
    grid: v("--grid-line") || "rgba(148,163,184,0.1)",
    axis: v("--grid-axis") || "rgba(148,163,184,0.25)",
    texto: v("--chart-text") || "#94a3b8",
    surface: v("--surface-solid") || "#0e1628",
  };
}

function inicializarTema() {
  const guardado = localStorage.getItem("laboratorio-tema");
  if (guardado === "claro" || guardado === "oscuro") {
    document.documentElement.dataset.tema = guardado;
  }
  const btn = porId("cambiar-tema");
  if (btn) {
    btn.addEventListener("click", () => {
      const actual = document.documentElement.dataset.tema === "claro" ? "oscuro" : "claro";
      document.documentElement.dataset.tema = actual;
      localStorage.setItem("laboratorio-tema", actual);
      dibujarSparklines();
      dibujar();
    });
  }
}

/* Efecto Spotlight y Tilt 3D suave en tarjetas */
function inicializarEfectosTarjetas() {
  for (const card of document.querySelectorAll(".glass-card")) {
    card.addEventListener("pointermove", (ev) => {
      const r = card.getBoundingClientRect();
      const x = ev.clientX - r.left;
      const y = ev.clientY - r.top;
      card.style.setProperty("--mx", `${x}px`);
      card.style.setProperty("--my", `${y}px`);

      if (!reduceMotion && card.classList.contains("tilt-card") && window.innerWidth > 960) {
        const rx = ((y / r.height) - 0.5) * -5.5;
        const ry = ((x / r.width) - 0.5) * 5.5;
        card.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateY(-3px)`;
      }
    });

    card.addEventListener("pointerleave", () => {
      if (card.classList.contains("tilt-card")) {
        card.style.transform = "";
      }
    });
  }
}

/* Píldora deslizante del selector de series */
function moverPildoraSelector() {
  const contenedor = porId("selector-series");
  const pildora = porId("pildora-activa");
  const activo = contenedor?.querySelector('[aria-pressed="true"]');
  if (!contenedor || !pildora || !activo) return;
  const rCont = contenedor.getBoundingClientRect();
  const rBtn = activo.getBoundingClientRect();
  pildora.style.width = `${rBtn.width}px`;
  pildora.style.transform = `translateX(${rBtn.left - rCont.left - 4}px)`;
}

function calcularTecho(seriesActivas) {
  if (escalaCompleta || !muestras.length) return 100;
  let max = 0;
  for (const k of seriesActivas) {
    for (const m of muestras) {
      const val = Number(m[k]) || 0;
      if (val > max) max = val;
    }
  }
  for (const techo of [2, 4, 8, 12, 20, 40, 60, 100]) {
    if (max <= techo * 0.88) return techo;
  }
  return 100;
}

function estadisticas(clave) {
  const vals = muestras.map((m) => Number(m[clave]) || 0);
  if (!vals.length) return null;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const prom = vals.reduce((a, b) => a + b, 0) / vals.length;
  return { min, prom, max };
}

function animarNumero(el, desde, hasta, duracion = 420) {
  if (reduceMotion || Math.abs(hasta - desde) < 0.05) {
    el.textContent = `${formato.format(hasta)} %`;
    return;
  }
  const inicio = performance.now();
  function paso(ahora) {
    const t = Math.min(1, (ahora - inicio) / duracion);
    const ease = 1 - Math.pow(1 - t, 3);
    const actual = desde + (hasta - desde) * ease;
    el.textContent = `${formato.format(actual)} %`;
    if (t < 1) requestAnimationFrame(paso);
  }
  requestAnimationFrame(paso);
}

function seleccionarSerie(nuevaSerie) {
  serie = nuevaSerie;
  document
    .querySelectorAll("[data-serie]")
    .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.serie === serie)));
  document
    .querySelectorAll("[data-tarjeta]")
    .forEach((t) =>
      t.classList.toggle("is-active", serie === "todas" || t.dataset.tarjeta === serie),
    );
  moverPildoraSelector();
  if (!reduceMotion) {
    progresoCurva = 0;
    inicioAnimCurva = performance.now();
  }
  dibujar();
}

function trazarCurvaSuave(ctx, puntos) {
  if (!puntos.length) return;
  ctx.moveTo(puntos[0].px, puntos[0].py);
  for (let i = 0; i < puntos.length - 1; i++) {
    const p0 = puntos[i];
    const p1 = puntos[i + 1];
    const midX = (p0.px + p1.px) / 2;
    ctx.bezierCurveTo(midX, p0.py, midX, p1.py, p1.px, p1.py);
  }
}

/* Mini sparklines en vivo dentro de cada tarjeta KPI */
function dibujarSparklines() {
  if (!muestras.length) return;
  const pal = leerPaleta();
  const recientes = muestras.slice(-24);

  for (const k of claves) {
    const canvas = porId(`spark-${k}`);
    if (!canvas) continue;
    const ctx = canvas.getContext("2d");
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) continue;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const vals = recientes.map((m) => Number(m[k]) || 0);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = Math.max(0.5, max - min);
    const padY = 6;

    const pts = vals.map((v, i) => ({
      px: vals.length === 1 ? w / 2 : (i / (vals.length - 1)) * (w - 8) + 4,
      py: h - padY - ((v - min) / span) * (h - padY * 2),
    }));

    const color = pal[k];
    if (pts.length > 1) {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, color.suave);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(pts[0].px, h);
      ctx.lineTo(pts[0].px, pts[0].py);
      for (let i = 0; i < pts.length - 1; i++) {
        const midX = (pts[i].px + pts[i + 1].px) / 2;
        ctx.bezierCurveTo(midX, pts[i].py, midX, pts[i + 1].py, pts[i + 1].px, pts[i + 1].py);
      }
      ctx.lineTo(pts.at(-1).px, h);
      ctx.closePath();
      ctx.fill();
    }

    ctx.save();
    ctx.strokeStyle = color.linea;
    ctx.lineWidth = 1.9;
    ctx.shadowColor = color.glow;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    trazarCurvaSuave(ctx, pts);
    ctx.stroke();
    ctx.restore();

    const ultimo = pts.at(-1);
    ctx.fillStyle = color.linea;
    ctx.beginPath();
    ctx.arc(ultimo.px, ultimo.py, 2.7, 0, Math.PI * 2);
    ctx.fill();
  }
}

function dibujar(ahora = performance.now()) {
  const lienzo = porId("trazo");
  const ctx = lienzo.getContext("2d");
  const ancho = lienzo.clientWidth;
  const alto = lienzo.clientHeight;
  if (!ancho || !alto) return;

  const escala = window.devicePixelRatio || 1;
  lienzo.width = Math.round(ancho * escala);
  lienzo.height = Math.round(alto * escala);
  ctx.setTransform(escala, 0, 0, escala, 0, 0);
  ctx.clearRect(0, 0, ancho, alto);

  const pal = leerPaleta();
  const izq = 48;
  const der = ancho - 16;
  const arriba = 16;
  const abajo = alto - 28;

  const seriesActivas = serie === "todas" ? claves : [serie];
  const techo = calcularTecho(seriesActivas);
  const y = (valor) =>
    abajo - ((abajo - arriba) * Math.min(techo, Math.max(0, valor))) / techo;

  // Cuadrícula horizontal
  ctx.font = '11px "JetBrains Mono", "Consolas", ui-monospace, monospace';
  ctx.textBaseline = "middle";

  for (let paso = 0; paso <= 4; paso++) {
    const valor = (techo * paso) / 4;
    const posY = y(valor);
    ctx.fillStyle = pal.texto;
    const etiqueta = Number.isInteger(valor) ? String(valor) : formato.format(valor);
    ctx.textAlign = "right";
    ctx.fillText(etiqueta + "%", izq - 8, posY);

    ctx.strokeStyle = paso === 0 ? pal.axis : pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(izq, posY);
    ctx.lineTo(der, posY);
    ctx.stroke();
  }
  ctx.textAlign = "left";

  if (!muestras.length) return;

  const inicio = Date.parse(muestras[0].instante);
  const fin = Date.parse(muestras.at(-1).instante);
  const lapso = Math.max(1, fin - inicio);
  const x = (m, idx) =>
    muestras.length === 1
      ? (izq + der) / 2
      : izq + ((der - izq) * (Date.parse(m.instante) - inicio)) / lapso ||
        izq + ((der - izq) * idx) / (muestras.length - 1);

  // Etiquetas eje X (evita solapamiento si hubo pausas largas de WSL2)
  const indicesEje =
    muestras.length >= 4
      ? [
          0,
          Math.floor((muestras.length - 1) / 3),
          Math.floor(((muestras.length - 1) * 2) / 3),
          muestras.length - 1,
        ]
      : muestras.length >= 2
        ? [0, muestras.length - 1]
        : [0];

  ctx.fillStyle = pal.texto;
  ctx.textBaseline = "bottom";
  let ultimoXTexto = -Infinity;
  indicesEje.forEach((idx, pos) => {
    const textoHora = formatoHora(muestras[idx].instante);
    const posX = x(muestras[idx], idx);
    const esUltimo = pos === indicesEje.length - 1;
    if (!esUltimo && pos > 0 && posX - ultimoXTexto < 78) return;
    if (esUltimo && pos > 0 && posX - ultimoXTexto < 64) return;
    ctx.textAlign = pos === 0 ? "left" : esUltimo ? "right" : "center";
    ctx.fillText(textoHora, posX, alto - 4);
    ultimoXTexto = posX;
  });
  ctx.textAlign = "left";

  // Progreso de revelado de curva al cambiar de pestaña
  if (progresoCurva < 1) {
    progresoCurva = Math.min(1, (ahora - inicioAnimCurva) / 480);
  }
  const easeReveal = 1 - Math.pow(1 - progresoCurva, 3);
  const limiteX = izq + (der - izq) * easeReveal;

  // Línea de promedio sutil en vista individual
  if (seriesActivas.length === 1) {
    const est = estadisticas(seriesActivas[0]);
    if (est) {
      const yProm = y(est.prom);
      ctx.save();
      ctx.strokeStyle = pal[seriesActivas[0]].linea;
      ctx.globalAlpha = 0.35;
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(izq, yProm);
      ctx.lineTo(der, yProm);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Guías de inspección al pasar el cursor
  if (indiceActivo !== null && muestras[indiceActivo]) {
    const px = x(muestras[indiceActivo], indiceActivo);
    ctx.save();
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(px, arriba);
    ctx.lineTo(px, abajo);
    ctx.stroke();
    ctx.restore();
  }

  // Onda pulsante viva para el nodo más reciente
  const fasePulso = ((ahora % 2200) / 2200);
  const radioOnda = 5 + fasePulso * 12;
  const opacidadOnda = Math.max(0, 0.55 * (1 - fasePulso));

  for (const clave of seriesActivas) {
    const color = pal[clave];
    const puntos = muestras.map((m, i) => ({ px: x(m, i), py: y(Number(m[clave]) || 0) }));

    ctx.save();
    ctx.beginPath();
    ctx.rect(izq - 6, arriba - 14, Math.max(0, limiteX - izq + 18), abajo - arriba + 28);
    ctx.clip();

    if (puntos.length > 1 && seriesActivas.length === 1) {
      const grad = ctx.createLinearGradient(0, arriba, 0, abajo);
      grad.addColorStop(0, color.suave);
      grad.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(puntos[0].px, abajo);
      ctx.lineTo(puntos[0].px, puntos[0].py);
      for (let i = 0; i < puntos.length - 1; i++) {
        const p0 = puntos[i];
        const p1 = puntos[i + 1];
        const midX = (p0.px + p1.px) / 2;
        ctx.bezierCurveTo(midX, p0.py, midX, p1.py, p1.px, p1.py);
      }
      ctx.lineTo(puntos.at(-1).px, abajo);
      ctx.closePath();
      ctx.fill();
    }

    ctx.strokeStyle = color.linea;
    ctx.lineWidth = seriesActivas.length === 1 ? 2.7 : 2.15;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.shadowColor = color.glow;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    trazarCurvaSuave(ctx, puntos);
    ctx.stroke();
    ctx.restore();

    const idxFoco =
      indiceActivo !== null && puntos[indiceActivo] ? indiceActivo : puntos.length - 1;
    const foco = puntos[idxFoco];

    if (progresoCurva >= 0.96) {
      if (!reduceMotion && !modoCaptura && indiceActivo === null) {
        ctx.save();
        ctx.strokeStyle = color.linea;
        ctx.globalAlpha = opacidadOnda;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(foco.px, foco.py, radioOnda, 0, 2 * Math.PI);
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.fillStyle = color.suave;
      ctx.beginPath();
      ctx.arc(foco.px, foco.py, 8.5, 0, 2 * Math.PI);
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = pal.surface;
      ctx.beginPath();
      ctx.arc(foco.px, foco.py, 5.2, 0, 2 * Math.PI);
      ctx.fill();

      ctx.fillStyle = color.linea;
      ctx.beginPath();
      ctx.arc(foco.px, foco.py, 3.4, 0, 2 * Math.PI);
      ctx.fill();
    }
  }

  const ultima = muestras.at(-1);
  if (seriesActivas.length === 1) {
    const est = estadisticas(seriesActivas[0]);
    porId("detalle-serie").textContent = est
      ? `${nombres[seriesActivas[0]]} · Eje Y: 0–${techo} % · Prom: ${formato.format(est.prom)} % · Máx: ${formato.format(est.max)} %`
      : "";
  } else {
    porId("detalle-serie").textContent = `Comparativa CPU · RAM · Disco · Eje Y: 0–${techo} %`;
  }

  lienzo.setAttribute(
    "aria-label",
    `${nombres[serie]}: CPU ${formato.format(ultima.cpu)} %, Memoria ${formato.format(ultima.memoria)} %, Disco ${formato.format(ultima.disco)} %.`,
  );
}

/* Bucle de animación suave (pulso en vivo + barra de ciclo 5 s + revelado de curva) */
function bucleVisual(ahora) {
  const barraCiclo = porId("ciclo-progreso");
  if (barraCiclo) {
    if (modoCaptura) {
      barraCiclo.style.width = "100%";
    } else {
      const pct = Math.min(100, ((ahora - ultimoCicloInicio) / INTERVALO_MS) * 100);
      barraCiclo.style.width = `${pct.toFixed(1)}%`;
    }
  }
  if (!reduceMotion && muestras.length && (!modoCaptura || progresoCurva < 1)) {
    dibujar(ahora);
  }
  requestAnimationFrame(bucleVisual);
}

function actualizarGlobo(evento) {
  const globo = porId("globo");
  const lienzo = porId("trazo");
  if (!muestras.length) return;
  const rect = lienzo.getBoundingClientRect();
  const posX = evento.clientX - rect.left;
  const izq = 48;
  const der = rect.width - 16;
  const proporcion = Math.min(1, Math.max(0, (posX - izq) / Math.max(1, der - izq)));

  const inicio = Date.parse(muestras[0].instante);
  const fin = Date.parse(muestras.at(-1).instante);
  const objetivo = inicio + proporcion * (fin - inicio);

  let mejor = 0;
  let menorDif = Infinity;
  muestras.forEach((m, i) => {
    const dif = Math.abs(Date.parse(m.instante) - objetivo);
    if (dif < menorDif) {
      menorDif = dif;
      mejor = i;
    }
  });

  indiceActivo = mejor;
  const m = muestras[mejor];
  globo.hidden = false;
  globo.innerHTML =
    `<div class="tooltip-time">${formatoFecha(m.instante)} · ${formatoHora(m.instante)} (COT)</div>` +
    `<div class="tooltip-row"><span><i class="dot cpu"></i>Procesador</span><strong>${formato.format(m.cpu)} %</strong></div>` +
    `<div class="tooltip-row"><span><i class="dot memoria"></i>Memoria RAM</span><strong>${formato.format(m.memoria)} %</strong></div>` +
    `<div class="tooltip-row"><span><i class="dot disco"></i>Disco raíz</span><strong>${formato.format(m.disco)} %</strong></div>`;

  if (window.innerWidth > 640) {
    const anchoGlobo = globo.offsetWidth || 205;
    const xObjetivo =
      posX + 18 + anchoGlobo > rect.width ? Math.max(12, posX - anchoGlobo - 16) : posX + 16;
    globo.style.left = `${xObjetivo}px`;
    globo.style.top = "14px";
  } else {
    globo.style.left = "";
    globo.style.top = "";
  }
  dibujar();
}

function ocultarGlobo() {
  indiceActivo = null;
  porId("globo").hidden = true;
  dibujar();
}

function pintarTarjetas(hayNuevaMuestra) {
  const ultima = muestras.at(-1);
  const previa = muestras.length > 1 ? muestras.at(-2) : null;

  for (const k of claves) {
    const valor = ultima ? Number(ultima[k]) : null;
    const elValor = porId(k);
    if (valor !== null) {
      animarNumero(elValor, valoresMostrados[k], valor);
      valoresMostrados[k] = valor;
    } else {
      elValor.textContent = "—";
    }

    const anillo = porId(`${k}-anillo`);
    if (anillo) {
      const pct = valor !== null ? Math.min(100, Math.max(valor > 0 ? 2 : 0, valor)) : 0;
      anillo.style.strokeDashoffset = String(CIRCUNFERENCIA * (1 - pct / 100));
    }

    const est = estadisticas(k);
    porId(`${k}-min`).textContent = est ? `${formato.format(est.min)} %` : "—";
    porId(`${k}-prom`).textContent = est ? `${formato.format(est.prom)} %` : "—";
    porId(`${k}-max`).textContent = est ? `${formato.format(est.max)} %` : "—";

    const deltaEl = porId(`${k}-delta`);
    if (ultima && previa) {
      const dif = Math.round((ultima[k] - previa[k]) * 10) / 10;
      const signo = dif > 0 ? "+" : "";
      deltaEl.textContent = dif === 0 ? "Estable" : `${signo}${formato.format(dif)} pts`;
    } else {
      deltaEl.textContent = modoCaptura ? "Captura" : "Cada 5 s";
    }

    if (hayNuevaMuestra && !reduceMotion) {
      const card = document.querySelector(`[data-tarjeta="${k}"]`);
      if (card) {
        card.classList.remove("flash-update");
        void card.offsetWidth;
        card.classList.add("flash-update");
      }
    }
  }
  dibujarSparklines();
}

async function verificarSaludLocal() {
  if (modoCaptura) return;
  const nodoEl = porId("nodo-api");
  try {
    const res = await fetch("/api/salud", {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw Error();
    const info = await res.json();
    nodoEl.textContent = `${info.base} · nodo ${info.nodo}`;
  } catch {
    nodoEl.textContent = "Sin respuesta de /api/salud";
  }
}

async function actualizar() {
  const estado = porId("estado");
  const estadoTexto = porId("estado-texto");
  const urlMetricas = modoCaptura ? "./metricas.json" : "/api/metricas";

  try {
    const res = await fetch(urlMetricas, {
      cache: modoCaptura ? "default" : "no-store",
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) throw Error();
    ({ muestras } = await res.json());
    const ultima = muestras.at(-1);
    const hayNuevaMuestra = Boolean(ultima && ultimaMarcaVista && ultima.instante !== ultimaMarcaVista);
    if (ultima) ultimaMarcaVista = ultima.instante;
    ultimoCicloInicio = performance.now();

    if (modoCaptura) {
      estadoTexto.textContent = "Captura del laboratorio · GitHub Pages";
      estado.dataset.modoCaptura = "true";
      estado.dataset.fallo = "false";
      if (ultima) {
        porId("ultima-lectura").textContent =
          `${formatoFecha(ultima.instante)} · ${formatoHora(ultima.instante)} COT`;
        porId("nodo-api").textContent = "Serie exportada (WSL2 + PostgreSQL)";
      }
    } else {
      const antigua = ultima && Date.now() - Date.parse(ultima.instante) > 30000;
      estadoTexto.textContent = !ultima
        ? "Esperando muestra"
        : antigua
          ? "Muestreo detenido"
          : "En vivo";
      estado.dataset.fallo = String(Boolean(antigua));
      if (ultima) {
        porId("ultima-lectura").textContent =
          `${formatoFecha(ultima.instante)} · ${formatoHora(ultima.instante)} COT`;
      }
      verificarSaludLocal();
    }

    porId("conteo-muestras").textContent = `${muestras.length} muestras · cada 5 s`;
    pintarTarjetas(hayNuevaMuestra);

    if (ultima) {
      porId("intervalo").textContent =
        `${formatoFecha(ultima.instante)} · ${formatoHora(muestras[0].instante)} — ${formatoHora(ultima.instante)} · Hora de Colombia`;
    }
    if (progresoCurva === 1 && !hayNuevaMuestra && !reduceMotion && !ultimaMarcaVista) {
      progresoCurva = 0;
      inicioAnimCurva = performance.now();
    }
    dibujar();
  } catch {
    estadoTexto.textContent = modoCaptura ? "Error cargando captura" : "Sin conexión";
    estado.dataset.fallo = "true";
  } finally {
    if (!modoCaptura) setTimeout(actualizar, INTERVALO_MS);
  }
}

function obtenerIniciales(nombre) {
  return nombre
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((parte) => parte[0]?.toUpperCase() || "")
    .join("");
}

function renderizarEquipo(datos) {
  const programa = datos?.programa || "Ingeniería de Sistemas · Sede Tuluá";
  porId("programa").textContent = `${programa} · Universidad del Valle`;

  const contenedor = porId("equipo-lista");
  contenedor.replaceChildren();
  const lista = Array.isArray(datos?.integrantes) ? datos.integrantes.filter(Boolean) : [];

  if (!lista.length) {
    const aviso = document.createElement("div");
    aviso.className = "team-pending";
    const titulo = document.createElement("strong");
    titulo.textContent = "Integrantes pendientes de registrar";
    const texto = document.createElement("span");
    texto.textContent =
      'Agrega los nombres en el arreglo "integrantes" de web/equipo.json para mostrar aquí las credenciales del grupo.';
    aviso.append(titulo, texto);
    contenedor.append(aviso);
    return;
  }

  for (const entrada of lista) {
    const nombre = typeof entrada === "string" ? entrada : entrada.nombre || "";
    const detalle =
      typeof entrada === "object" && entrada !== null
        ? [entrada.codigo, entrada.rol].filter(Boolean).join(" · ")
        : "Estudiante · Ingeniería de Sistemas";

    const item = document.createElement("div");
    item.className = "member-item";

    const avatar = document.createElement("span");
    avatar.className = "avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = obtenerIniciales(nombre) || "UV";

    const info = document.createElement("div");
    info.className = "member-info";
    const strong = document.createElement("strong");
    strong.textContent = nombre;
    const span = document.createElement("span");
    span.textContent = detalle;

    info.append(strong, span);
    item.append(avatar, info);
    contenedor.append(item);
  }
}

for (const boton of document.querySelectorAll("[data-serie]")) {
  boton.addEventListener("click", () => seleccionarSerie(boton.dataset.serie));
}

for (const tarjeta of document.querySelectorAll("[data-tarjeta]")) {
  tarjeta.addEventListener("click", () => seleccionarSerie(tarjeta.dataset.tarjeta));
  tarjeta.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      seleccionarSerie(tarjeta.dataset.tarjeta);
    }
  });
}

porId("alternar-escala").addEventListener("click", (ev) => {
  escalaCompleta = !escalaCompleta;
  ev.currentTarget.setAttribute("aria-pressed", String(escalaCompleta));
  ev.currentTarget.textContent = escalaCompleta ? "Escala: 0–100 %" : "Escala: Auto";
  dibujar();
});

const lienzo = porId("trazo");
lienzo.addEventListener("pointermove", actualizarGlobo);
lienzo.addEventListener("pointerleave", ocultarGlobo);

fetch("./equipo.json", { cache: "no-store" })
  .then((r) => (r.ok ? r.json() : Promise.reject()))
  .then(renderizarEquipo)
  .catch(() => renderizarEquipo({ integrantes: [] }));

if (modoCaptura) {
  const aviso = porId("aviso-modo");
  if (aviso && !aviso.innerHTML.trim()) {
    aviso.hidden = false;
    aviso.innerHTML =
      '<strong>Demostración pública en GitHub Pages:</strong> muestra una captura fechada de 60 lecturas reales exportadas desde PostgreSQL en Ubuntu WSL2. Funciona aunque el computador del laboratorio esté apagado; con Docker encendido en local, el monitoreo en vivo opera en <strong>http://localhost:8080</strong>.';
  }
}

inicializarTema();
inicializarEfectosTarjetas();
window.addEventListener("resize", () => {
  moverPildoraSelector();
  dibujarSparklines();
  dibujar();
});
new ResizeObserver(() => {
  moverPildoraSelector();
  dibujarSparklines();
  dibujar();
}).observe(lienzo);

requestAnimationFrame(() => {
  moverPildoraSelector();
  requestAnimationFrame(bucleVisual);
});
actualizar();
