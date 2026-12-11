'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type MechanismId =
  | 'http_flood'
  | 'query_flood'
  | 'insert_flood'
  | 'lock_contention';

interface MechanismConfig {
  connections: number;
  durationSec: number;
  batchSize: number;
}

interface MechanismStatus {
  id: MechanismId;
  name: string;
  target: string;
  running: boolean;
  config: MechanismConfig;
  remainingSec: number;
  operations: number;
  rowsAffected: number;
  errors: number;
  opsPerSec: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  lastError: string | null;
}

interface MetricsResponse {
  timestamp: string;
  system: {
    cpuPercent: number;
    ramPercent: number;
    ramUsedMb: number;
    ramTotalMb: number;
    swapUsedMb: number;
    swapTotalMb: number;
    loadAvg: [number, number, number];
    cpuCores: number;
    nodeRssMb: number;
    nodeHeapMb: number;
    hostname: string;
  };
  pg: {
    totalConnections: number;
    activeConnections: number;
    idleConnections: number;
    idleInTxConnections: number;
    lockWaitConnections: number;
    ungrantedLocks: number;
    stressOrdersCount: number;
    dbSizeMb: number;
    topQueries: Array<{
      pid: number;
      state: string;
      waitEventType: string | null;
      waitEvent: string | null;
      durationSec: number;
      app: string;
      query: string;
    }>;
  };
  mechanisms: MechanismStatus[];
  summary: {
    activeMechanisms: number;
    totalOpsPerSec: number;
    avgLatencyMs: number;
  };
  history: Array<{
    ts: string;
    cpuPercent: number;
    ramPercent: number;
    activeDb: number;
    lockWaits: number;
    avgLatencyMs: number;
    opsPerSec: number;
  }>;
}

const BATCH_LABELS: Record<MechanismId, string> = {
  http_flood: 'Iteraciones hash',
  query_flood: 'Filas base JOIN',
  insert_flood: 'Filas por lote',
  lock_contention: 'Retencion lock (ms)',
};

const MECHANISM_HINTS: Record<MechanismId, string> = {
  http_flood: 'Observar en htop: CPU% proceso node y sesiones active en pg_stat_activity.',
  query_flood: 'Observar en htop: CPU% workers postgres y queries largas en pg_stat_activity.',
  insert_flood: 'Observar en iostat: I/O wait y tasa de escritura (kB_wrtn/s) + docker stats.',
  lock_contention: 'Observar en PostgreSQL: wait_event_type=Lock y filas NOT granted en pg_locks.',
};

const INITIAL_FORMS: Record<MechanismId, MechanismConfig> = {
  http_flood: { connections: 24, durationSec: 120, batchSize: 4000 },
  query_flood: { connections: 14, durationSec: 120, batchSize: 1500 },
  insert_flood: { connections: 10, durationSec: 120, batchSize: 1000 },
  lock_contention: { connections: 12, durationSec: 120, batchSize: 1200 },
};

function severityColor(pct: number): string {
  if (pct >= 80) return '#fb7185';
  if (pct >= 55) return '#fbbf24';
  return '#38bdf8';
}

export default function StressDashboard() {
  const [data, setData] = useState<MetricsResponse | null>(null);
  const [forms, setForms] = useState<Record<MechanismId, MechanismConfig>>(INITIAL_FORMS);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const fetchMetrics = useCallback(async () => {
    try {
      const res = await fetch('/api/metrics', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as MetricsResponse;
      setData(json);
    } catch {
      // ignorar fallo transitorio bajo estres extremo
    }
  }, []);

  useEffect(() => {
    void fetchMetrics();
    const timer = setInterval(() => {
      void fetchMetrics();
    }, 1500);
    return () => clearInterval(timer);
  }, [fetchMetrics]);

  // Dibujar grafica temporal en Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !data) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(300, Math.floor(rect.width * dpr));
    canvas.height = Math.max(180, Math.floor(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const w = rect.width;
    const h = rect.height;
    const padL = 42;
    const padR = 16;
    const padT = 14;
    const padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    ctx.clearRect(0, 0, w, h);

    // Grilla horizontal 0..100%
    ctx.strokeStyle = 'rgba(148,163,184,0.14)';
    ctx.lineWidth = 1;
    ctx.font = '11px Segoe UI, sans-serif';
    ctx.fillStyle = '#94a3b8';
    for (let pct = 0; pct <= 100; pct += 25) {
      const y = padT + plotH - (pct / 100) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillText(`${pct}%`, 6, y + 4);
    }

    const hist = data.history;
    if (hist.length < 2) {
      ctx.fillStyle = '#94a3b8';
      ctx.fillText('Recolectando muestras en tiempo real...', padL + 12, padT + 26);
      return;
    }

    const drawSeries = (
      values: number[],
      maxVal: number,
      color: string,
      fillAlpha = 0
    ) => {
      ctx.beginPath();
      values.forEach((val, idx) => {
        const x = padL + (idx / Math.max(1, values.length - 1)) * plotW;
        const clamped = Math.max(0, Math.min(maxVal, val));
        const y = padT + plotH - (clamped / maxVal) * plotH;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.stroke();

      if (fillAlpha > 0) {
        ctx.lineTo(padL + plotW, padT + plotH);
        ctx.lineTo(padL, padT + plotH);
        ctx.closePath();
        ctx.fillStyle = color
          .replace('rgb(', 'rgba(')
          .replace(')', `, ${fillAlpha})`);
        ctx.fill();
      }
    };

    drawSeries(
      hist.map((p) => p.cpuPercent),
      100,
      'rgb(56, 189, 248)',
      0.12
    );
    drawSeries(
      hist.map((p) => p.ramPercent),
      100,
      'rgb(167, 139, 250)',
      0.08
    );
    // Escala auxiliar: conexiones activas BD (0..50 mapeado a 0..100%)
    drawSeries(
      hist.map((p) => (p.activeDb / 50) * 100),
      100,
      'rgb(52, 211, 153)',
      0
    );
    // Lock waits (0..25 mapeado a 0..100%)
    drawSeries(
      hist.map((p) => (p.lockWaits / 25) * 100),
      100,
      'rgb(251, 113, 133)',
      0
    );

    // Etiquetas de tiempo en eje X sin solapamiento
    const step = Math.max(1, Math.floor(hist.length / 5));
    let lastLabelX = -100;
    ctx.fillStyle = '#94a3b8';
    for (let i = 0; i < hist.length; i += step) {
      const x = padL + (i / Math.max(1, hist.length - 1)) * plotW;
      if (x - lastLabelX < 70) continue;
      lastLabelX = x;
      const d = new Date(hist[i].ts);
      const label = d.toTimeString().slice(0, 8);
      ctx.fillText(label, Math.min(w - 56, Math.max(padL, x - 22)), h - 6);
    }
  }, [data]);

  const updateField = (
    id: MechanismId,
    field: keyof MechanismConfig,
    raw: string
  ) => {
    const val = Number(raw);
    if (!Number.isFinite(val)) return;
    setForms((prev) => ({
      ...prev,
      [id]: { ...prev[id], [field]: val },
    }));
  };

  const startMechanism = async (id: MechanismId) => {
    setBusyId(id);
    setNotice(null);
    try {
      const res = await fetch('/api/stress/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mechanism: id, config: forms[id] }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setNotice(`Error al iniciar ${id}: ${err.error || res.status}`);
      } else {
        setNotice(`Mecanismo ${id} iniciado correctamente.`);
      }
      await fetchMetrics();
    } finally {
      setBusyId(null);
    }
  };

  const stopMechanism = async (id: MechanismId | 'all') => {
    setBusyId(id);
    setNotice(null);
    try {
      await fetch('/api/stress/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mechanism: id }),
      });
      setNotice(
        id === 'all'
          ? 'Todos los mecanismos de estres fueron detenidos.'
          : `Mecanismo ${id} detenido.`
      );
      await fetchMetrics();
    } finally {
      setBusyId(null);
    }
  };

  const startPreset = async (ids: MechanismId[], label: string) => {
    setBusyId('preset');
    setNotice(null);
    try {
      await fetch('/api/stress/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mechanisms: ids.map((id) => ({ id, config: forms[id] })),
        }),
      });
      setNotice(`Escenario activado: ${label}.`);
      await fetchMetrics();
    } finally {
      setBusyId(null);
    }
  };

  const runMaintenance = async (action: 'cancel_queries' | 'cleanup_inserts') => {
    setBusyId(action);
    try {
      const res = await fetch('/api/db/maintenance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = (await res.json()) as {
        cancelled?: number;
        deleted?: number;
        error?: string;
      };
      if (json.error) {
        setNotice(`Error: ${json.error}`);
      } else if (action === 'cancel_queries') {
        setNotice(`pg_cancel_backend ejecutado: ${json.cancelled ?? 0} consultas canceladas.`);
      } else {
        setNotice(`Limpieza completada: ${json.deleted ?? 0} pedidos sintéticos eliminados.`);
      }
      await fetchMetrics();
    } finally {
      setBusyId(null);
    }
  };

  const isAnyRunning = (data?.summary.activeMechanisms ?? 0) > 0;
  const sys = data?.system;
  const pg = data?.pg;

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand-wrap">
          <div className="brand-icon">PS</div>
          <div>
            <h1 className="brand-title">PulseShop StressLab · E-Commerce Load Engine</h1>
            <p className="brand-sub">
              Next.js 14 (App Router + TypeScript) · Driver nativo pg · PostgreSQL ({sys?.hostname ?? 'conectando...'})
            </p>
          </div>
        </div>
        <div className="actions-row">
          <span className={`badge ${isAnyRunning ? 'badge-active' : 'badge-idle'}`}>
            <span className="badge-dot" />
            {isAnyRunning
              ? `${data?.summary.activeMechanisms} mecanismo(s) activos`
              : 'Sistema en reposo'}
          </span>
          <button
            className="btn btn-primary"
            disabled={busyId !== null}
            onClick={() =>
              void startPreset(
                ['http_flood', 'query_flood'],
                'HTTP Flood + Query Flood (Escenario Simultaneo)'
              )
            }
          >
            Activar HTTP + Query
          </button>
          <button
            className="btn btn-warn"
            disabled={busyId !== null}
            onClick={() =>
              void startPreset(
                ['http_flood', 'query_flood', 'insert_flood', 'lock_contention'],
                'Todos los mecanismos (4/4)'
              )
            }
          >
            Activar Todos (4)
          </button>
          <button
            className="btn btn-danger"
            disabled={busyId !== null}
            onClick={() => void stopMechanism('all')}
          >
            Detener Todo
          </button>
        </div>
      </header>

      {notice && <div className="toast">{notice}</div>}

      {/* KPIs en tiempo real */}
      <section className="kpi-grid">
        <article className="card">
          <div className="kpi-label">
            <span>CPU Linux (WSL2)</span>
            <span>{sys?.cpuCores ?? '-'} nucleos</span>
          </div>
          <div
            className="kpi-value"
            style={{ color: severityColor(sys?.cpuPercent ?? 0) }}
          >
            {sys ? `${sys.cpuPercent.toFixed(1)}%` : '--'}
          </div>
          <div className="bar-track">
            <div
              className="bar-fill"
              style={{
                width: `${Math.min(100, sys?.cpuPercent ?? 0)}%`,
                background: severityColor(sys?.cpuPercent ?? 0),
              }}
            />
          </div>
          <div className="kpi-sub">
            Load average: {sys ? sys.loadAvg.join(' / ') : '--'} (1m / 5m / 15m)
          </div>
        </article>

        <article className="card">
          <div className="kpi-label">
            <span>Memoria RAM</span>
            <span>Node RSS: {sys?.nodeRssMb ?? '--'} MB</span>
          </div>
          <div
            className="kpi-value"
            style={{ color: severityColor(sys?.ramPercent ?? 0) }}
          >
            {sys ? `${sys.ramPercent.toFixed(1)}%` : '--'}
          </div>
          <div className="bar-track">
            <div
              className="bar-fill"
              style={{
                width: `${Math.min(100, sys?.ramPercent ?? 0)}%`,
                background: severityColor(sys?.ramPercent ?? 0),
              }}
            />
          </div>
          <div className="kpi-sub">
            {sys
              ? `${sys.ramUsedMb} / ${sys.ramTotalMb} MB · Swap: ${sys.swapUsedMb}/${sys.swapTotalMb} MB`
              : 'Cargando memoria...'}
          </div>
        </article>

        <article className="card">
          <div className="kpi-label">
            <span>PostgreSQL (pg_stat_activity)</span>
            <span>{pg?.dbSizeMb ?? '--'} MB BD</span>
          </div>
          <div className="kpi-value" style={{ color: '#34d399' }}>
            {pg ? pg.activeConnections : '--'}{' '}
            <span style={{ fontSize: 15, fontWeight: 500, color: '#94a3b8' }}>
              activas / {pg?.totalConnections ?? '--'} total
            </span>
          </div>
          <div className="kpi-sub">
            Lock waits: <strong style={{ color: (pg?.lockWaitConnections ?? 0) > 0 ? '#fb7185' : '#cbd5e1' }}>
              {pg?.lockWaitConnections ?? 0}
            </strong>{' '}
            · pg_locks pendientes:{' '}
            <strong style={{ color: (pg?.ungrantedLocks ?? 0) > 0 ? '#fb7185' : '#cbd5e1' }}>
              {pg?.ungrantedLocks ?? 0}
            </strong>
            <br />
            Idle: {pg?.idleConnections ?? 0} · Idle in tx: {pg?.idleInTxConnections ?? 0}
          </div>
        </article>

        <article className="card">
          <div className="kpi-label">
            <span>Latencia y Throughput</span>
            <span>{pg?.stressOrdersCount?.toLocaleString('es-CO') ?? '--'} pedidos</span>
          </div>
          <div className="kpi-value" style={{ color: '#fbbf24' }}>
            {data ? `${data.summary.avgLatencyMs.toFixed(1)} ms` : '--'}
          </div>
          <div className="kpi-sub">
            Throughput agregado:{' '}
            <strong style={{ color: '#f1f5f9' }}>
              {data ? `${data.summary.totalOpsPerSec} ops/s` : '--'}
            </strong>
            <br />
            Ultima lectura:{' '}
            {data ? new Date(data.timestamp).toLocaleTimeString('es-CO') : '--'}
          </div>
        </article>
      </section>

      {/* Mecanismos de estres */}
      <div className="section-head">
        <div>
          <h2 className="section-title">Mecanismos de Generacion de Carga (4 obligatorios)</h2>
          <p className="section-desc">
            Configura conexiones, duracion y tamano de lote/intensidad. Cada mecanismo se puede iniciar o detener individualmente.
          </p>
        </div>
      </div>

      <section className="mech-grid">
        {(data?.mechanisms ?? []).map((m) => {
          const cfg = forms[m.id];
          return (
            <article
              key={m.id}
              className={`mech-card ${m.running ? 'running' : ''}`}
            >
              <div className="mech-header">
                <div>
                  <h3 className="mech-name">{m.name}</h3>
                  <p className="mech-target">{m.target}</p>
                </div>
                {m.running ? (
                  <button
                    className="btn btn-danger"
                    disabled={busyId === m.id}
                    onClick={() => void stopMechanism(m.id)}
                  >
                    Detener ({m.remainingSec}s)
                  </button>
                ) : (
                  <button
                    className="btn btn-success"
                    disabled={busyId === m.id}
                    onClick={() => void startMechanism(m.id)}
                  >
                    Iniciar
                  </button>
                )}
              </div>

              <div className="form-row">
                <div className="field">
                  <label>Conexiones / Workers</label>
                  <input
                    type="number"
                    min={1}
                    max={m.id === 'http_flood' ? 64 : m.id === 'query_flood' ? 32 : 24}
                    value={cfg.connections}
                    onChange={(e) => updateField(m.id, 'connections', e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Duracion (seg)</label>
                  <input
                    type="number"
                    min={5}
                    max={600}
                    value={cfg.durationSec}
                    onChange={(e) => updateField(m.id, 'durationSec', e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>{BATCH_LABELS[m.id]}</label>
                  <input
                    type="number"
                    min={50}
                    max={10000}
                    step={50}
                    value={cfg.batchSize}
                    onChange={(e) => updateField(m.id, 'batchSize', e.target.value)}
                  />
                </div>
              </div>

              <p className="mech-target" style={{ marginBottom: 10 }}>
                {MECHANISM_HINTS[m.id]}
              </p>

              <div className="mech-stats">
                <div>
                  <div className="mini-stat-label">Operaciones</div>
                  <div className="mini-stat-val">{m.operations.toLocaleString('es-CO')}</div>
                </div>
                <div>
                  <div className="mini-stat-label">Ops / seg</div>
                  <div className="mini-stat-val">{m.opsPerSec}</div>
                </div>
                <div>
                  <div className="mini-stat-label">Latencia prom</div>
                  <div className="mini-stat-val">{m.avgLatencyMs} ms</div>
                </div>
                <div>
                  <div className="mini-stat-label">P95 / Errores</div>
                  <div className="mini-stat-val">
                    {m.p95LatencyMs} ms{' '}
                    <span style={{ color: m.errors > 0 ? '#fb7185' : '#94a3b8', fontSize: 12 }}>
                      ({m.errors})
                    </span>
                  </div>
                </div>
              </div>
              {m.lastError && (
                <p className="mech-target" style={{ color: '#fda4af', marginTop: 8 }}>
                  Ultimo error: {m.lastError}
                </p>
              )}
            </article>
          );
        })}
      </section>

      {/* Grafica historica */}
      <div className="section-head">
        <div>
          <h2 className="section-title">Telemetria en Tiempo Real</h2>
          <p className="section-desc">
            Evolucion de CPU%, RAM%, conexiones activas BD (escala 0–50) y lock waits (escala 0–25).
          </p>
        </div>
        <div className="legend">
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: '#38bdf8' }} />
            CPU %
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: '#a78bfa' }} />
            RAM %
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: '#34d399' }} />
            BD Activas
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: '#fb7185' }} />
            Lock Waits
          </span>
        </div>
      </div>

      <section className="card">
        <div className="chart-wrap">
          <canvas ref={canvasRef} className="chart-canvas" />
        </div>
      </section>

      {/* Diagnostico en vivo PostgreSQL */}
      <div className="section-head">
        <div>
          <h2 className="section-title">Diagnostico Activo en PostgreSQL (pg_stat_activity)</h2>
          <p className="section-desc">
            Sesiones activas o en espera de bloqueo detectadas directamente sobre la base laboratorio.
          </p>
        </div>
        <div className="actions-row">
          <button
            className="btn btn-warn"
            disabled={busyId !== null}
            onClick={() => void runMaintenance('cancel_queries')}
          >
            Cancelar queries lentas (pg_cancel_backend)
          </button>
          <button
            className="btn"
            disabled={busyId !== null}
            onClick={() => void runMaintenance('cleanup_inserts')}
          >
            Limpiar inserts sinteticos
          </button>
        </div>
      </div>

      <section className="card table-wrap">
        <table className="pg-table">
          <thead>
            <tr>
              <th>PID</th>
              <th>Estado</th>
              <th>Espera (Wait Event)</th>
              <th>Duracion</th>
              <th>Aplicacion</th>
              <th>Consulta SQL</th>
            </tr>
          </thead>
          <tbody>
            {(pg?.topQueries ?? []).length === 0 ? (
              <tr>
                <td colSpan={6} style={{ color: '#94a3b8', textAlign: 'center', padding: 18 }}>
                  No hay consultas activas ni bloqueos pendientes en este instante.
                </td>
              </tr>
            ) : (
              pg?.topQueries.map((q) => (
                <tr key={q.pid}>
                  <td>{q.pid}</td>
                  <td>
                    <span
                      className={`pill ${
                        q.waitEventType === 'Lock'
                          ? 'pill-lock'
                          : q.state === 'active'
                          ? 'pill-active'
                          : 'pill-tx'
                      }`}
                    >
                      {q.waitEventType === 'Lock' ? 'lock wait' : q.state}
                    </span>
                  </td>
                  <td>
                    {q.waitEventType
                      ? `${q.waitEventType}: ${q.waitEvent ?? ''}`
                      : 'CPU / Ejecucion'}
                  </td>
                  <td>{q.durationSec.toFixed(2)} s</td>
                  <td>{q.app || 'cliente'}</td>
                  <td className="code-cell">{q.query}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      <footer className="footer">
        <div>
          <strong>Universidad del Valle · Sede Tulua · Ingenieria de Sistemas · Sistemas Operativos</strong>
          <br />
          Miniproyecto: Servidor de Aplicaciones Bajo Estres · Docente: Julian Enrique Castro Segura
        </div>
        <div style={{ textAlign: 'right' }}>
          <strong>Integrantes del grupo:</strong>
          <br />
          David Cordoba Garzon (2559903-3743) · Juan Jose Quevedo Piedrahita (2559861-3743)
        </div>
      </footer>
    </main>
  );
}
