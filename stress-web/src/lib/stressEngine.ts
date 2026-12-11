import { ensureStressSchema, getStressPool } from './db';

export type MechanismId =
  | 'http_flood'
  | 'query_flood'
  | 'insert_flood'
  | 'lock_contention';

export interface MechanismConfig {
  connections: number;
  durationSec: number;
  batchSize: number;
}

export interface MechanismStatus {
  id: MechanismId;
  name: string;
  target: string;
  running: boolean;
  config: MechanismConfig;
  startedAt: number | null;
  endsAt: number | null;
  remainingSec: number;
  operations: number;
  rowsAffected: number;
  errors: number;
  opsPerSec: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  lastError: string | null;
}

export interface HistoryPoint {
  ts: string;
  cpuPercent: number;
  ramPercent: number;
  activeDb: number;
  lockWaits: number;
  avgLatencyMs: number;
  opsPerSec: number;
}

interface InternalRunner {
  id: MechanismId;
  name: string;
  target: string;
  running: boolean;
  config: MechanismConfig;
  startedAt: number | null;
  endsAt: number | null;
  operations: number;
  rowsAffected: number;
  errors: number;
  recentLatencies: number[];
  recentOpsTimestamps: number[];
  lastError: string | null;
  controller: AbortController | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_CONFIGS: Record<MechanismId, MechanismConfig> = {
  http_flood: { connections: 24, durationSec: 120, batchSize: 4000 },
  query_flood: { connections: 14, durationSec: 120, batchSize: 1500 },
  insert_flood: { connections: 10, durationSec: 120, batchSize: 1000 },
  lock_contention: { connections: 12, durationSec: 120, batchSize: 1200 },
};

const MECHANISM_META: Record<MechanismId, { name: string; target: string }> = {
  http_flood: {
    name: 'HTTP Flood',
    target: 'Event loop Node.js / workers Next.js + conexiones activas',
  },
  query_flood: {
    name: 'Query Flood',
    target: 'CPU de PostgreSQL (SELECT con JOINs, agregaciones y ventanas)',
  },
  insert_flood: {
    name: 'Insert Flood',
    target: 'I/O de disco y WAL de PostgreSQL (batch INSERT sincrono)',
  },
  lock_contention: {
    name: 'Lock Contention',
    target: 'Bloqueos FOR UPDATE en pg_locks y lock wait en pg_stat_activity',
  },
};

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true }
    );
  });
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(1));
}

class StressEngine {
  private runners: Record<MechanismId, InternalRunner>;
  private history: HistoryPoint[] = [];

  constructor() {
    this.runners = {
      http_flood: this.makeRunner('http_flood'),
      query_flood: this.makeRunner('query_flood'),
      insert_flood: this.makeRunner('insert_flood'),
      lock_contention: this.makeRunner('lock_contention'),
    };
  }

  private makeRunner(id: MechanismId): InternalRunner {
    return {
      id,
      name: MECHANISM_META[id].name,
      target: MECHANISM_META[id].target,
      running: false,
      config: { ...DEFAULT_CONFIGS[id] },
      startedAt: null,
      endsAt: null,
      operations: 0,
      rowsAffected: 0,
      errors: 0,
      recentLatencies: [],
      recentOpsTimestamps: [],
      lastError: null,
      controller: null,
      timer: null,
    };
  }

  private recordOp(runner: InternalRunner, latencyMs: number, rows = 1) {
    const now = Date.now();
    runner.operations += 1;
    runner.rowsAffected += rows;
    runner.recentLatencies.push(latencyMs);
    if (runner.recentLatencies.length > 250) {
      runner.recentLatencies.shift();
    }
    runner.recentOpsTimestamps.push(now);
    const cutoff = now - 5000;
    while (
      runner.recentOpsTimestamps.length > 0 &&
      runner.recentOpsTimestamps[0] < cutoff
    ) {
      runner.recentOpsTimestamps.shift();
    }
  }

  async start(id: MechanismId, partial?: Partial<MechanismConfig>): Promise<MechanismStatus> {
    await ensureStressSchema();
    const runner = this.runners[id];
    if (runner.running) {
      this.stop(id);
    }

    const maxConn = id === 'http_flood' ? 64 : id === 'query_flood' ? 32 : 24;
    const config: MechanismConfig = {
      connections: Math.max(
        1,
        Math.min(maxConn, Math.round(partial?.connections ?? runner.config.connections))
      ),
      durationSec: Math.max(
        5,
        Math.min(600, Math.round(partial?.durationSec ?? runner.config.durationSec))
      ),
      batchSize: Math.max(
        50,
        Math.min(10000, Math.round(partial?.batchSize ?? runner.config.batchSize))
      ),
    };

    const controller = new AbortController();
    const now = Date.now();

    runner.running = true;
    runner.config = config;
    runner.startedAt = now;
    runner.endsAt = now + config.durationSec * 1000;
    runner.operations = 0;
    runner.rowsAffected = 0;
    runner.errors = 0;
    runner.recentLatencies = [];
    runner.recentOpsTimestamps = [];
    runner.lastError = null;
    runner.controller = controller;
    runner.timer = setTimeout(() => {
      this.stop(id);
    }, config.durationSec * 1000);

    for (let workerIdx = 0; workerIdx < config.connections; workerIdx++) {
      void this.runWorker(runner, workerIdx, controller.signal);
    }

    return this.getRunnerStatus(runner);
  }

  stop(id: MechanismId): MechanismStatus {
    const runner = this.runners[id];
    runner.running = false;
    if (runner.timer) {
      clearTimeout(runner.timer);
      runner.timer = null;
    }
    if (runner.controller) {
      runner.controller.abort();
      runner.controller = null;
    }
    runner.endsAt = null;
    return this.getRunnerStatus(runner);
  }

  stopAll(): MechanismStatus[] {
    return (Object.keys(this.runners) as MechanismId[]).map((id) => this.stop(id));
  }

  private async runWorker(
    runner: InternalRunner,
    workerIdx: number,
    signal: AbortSignal
  ): Promise<void> {
    while (!signal.aborted && runner.running) {
      const t0 = performance.now();
      try {
        let rows = 1;
        if (runner.id === 'http_flood') {
          rows = await this.execHttpFloodStep(runner.config.batchSize, workerIdx, signal);
        } else if (runner.id === 'query_flood') {
          rows = await this.execQueryFloodStep(runner.config.batchSize, workerIdx);
        } else if (runner.id === 'insert_flood') {
          rows = await this.execInsertFloodStep(runner.config.batchSize, workerIdx);
        } else if (runner.id === 'lock_contention') {
          rows = await this.execLockContentionStep(runner.config.batchSize, workerIdx);
        }
        const elapsed = performance.now() - t0;
        if (!signal.aborted) {
          this.recordOp(runner, elapsed, rows);
        }
      } catch (err) {
        if (!signal.aborted) {
          runner.errors += 1;
          runner.lastError = err instanceof Error ? err.message : String(err);
          await sleep(200, signal);
        }
      }
      // Breve pausa cooperativa para que los sockets de monitoreo puedan atenderse
      await sleep(15, signal);
    }
  }

  /**
   * 1. HTTP Flood: inyecta peticiones HTTP reales hacia /api/work/http del
   * propio servidor Next.js, saturando el event loop, el stack HTTP de Node.js
   * y generando sesiones activas en PostgreSQL.
   */
  private async execHttpFloodStep(
    intensity: number,
    workerIdx: number,
    signal: AbortSignal
  ): Promise<number> {
    const port = process.env.PORT || '3000';
    const url = `http://127.0.0.1:${port}/api/work/http?iter=${intensity}&w=${workerIdx}&t=${Date.now()}`;
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    await res.json();
    return 1;
  }

  /**
   * 2. Query Flood: ejecuta consultas SELECT analiticas complejas con multiples
   * JOINs, agregaciones, funciones de ventana y calculo criptografico por fila
   * para saturar los workers de CPU en PostgreSQL.
   */
  private async execQueryFloodStep(
    intensity: number,
    workerIdx: number
  ): Promise<number> {
    const pool = getStressPool();
    const limitRows = Math.max(500, Math.min(18000, intensity * 4));
    const offset = (workerIdx * 137) % 500;
    const { rows } = await pool.query(
      `
      WITH pedidos_filtrados AS (
        SELECT p.id, p.cliente_id, p.estado, p.total, p.notas
        FROM stress_pedidos p
        ORDER BY p.id DESC
        LIMIT $1 OFFSET $2
      ),
      resumen AS (
        SELECT
          c.ciudad,
          c.segmento,
          pr.categoria,
          COUNT(*) AS lineas,
          SUM(d.cantidad * d.precio_unitario) AS monto_total,
          AVG(p.total) AS ticket_promedio,
          MAX(md5(repeat(p.notas || pr.sku || c.nombre, 4))) AS firma_auditoria
        FROM pedidos_filtrados p
        INNER JOIN stress_clientes c ON c.id = p.cliente_id
        INNER JOIN stress_detalle_pedidos d ON d.pedido_id = p.id
        INNER JOIN stress_productos pr ON pr.id = d.producto_id
        GROUP BY c.ciudad, c.segmento, pr.categoria
      )
      SELECT
        ciudad,
        segmento,
        categoria,
        lineas,
        monto_total,
        RANK() OVER (PARTITION BY ciudad ORDER BY monto_total DESC) AS ranking
      FROM resumen
      ORDER BY monto_total DESC
      LIMIT 25
      `,
      [limitRows, offset]
    );
    return rows.length;
  }

  /**
   * 3. Insert Flood: inserta lotes masivos en una transaccion con
   * synchronous_commit = on y payload amplio para forzar escritura al WAL
   * y generar carga medible en I/O de disco.
   */
  private async execInsertFloodStep(
    batchSize: number,
    workerIdx: number
  ): Promise<number> {
    const pool = getStressPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL synchronous_commit = on');
      const { rowCount } = await client.query(
        `
        INSERT INTO stress_pedidos (cliente_id, estado, total, notas)
        SELECT
          1 + ((g + $2 * 31) % 2000),
          (ARRAY['completado', 'procesando', 'pendiente', 'enviado'])[1 + (g % 4)],
          round((45 + (g % 900) * 2.35)::numeric, 2),
          repeat('WAL-STRESS-W' || $2::text || '-ROW-' || g::text || '-', 14)
        FROM generate_series(1, $1) AS g
        `,
        [batchSize, workerIdx]
      );
      await client.query('COMMIT');
      return rowCount ?? batchSize;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * 4. Lock Contention: multiples transacciones concurrentes compiten por el
   * mismo conjunto reducido de filas mediante SELECT ... FOR UPDATE + pg_sleep,
   * generando estados visibles de lock wait en pg_stat_activity y pg_locks.
   */
  private async execLockContentionStep(
    holdMsParam: number,
    workerIdx: number
  ): Promise<number> {
    const pool = getStressPool();
    const client = await pool.connect();
    // Concentrar los workers sobre 2 filas calientes garantiza contencion alta
    const hotRowId = 1 + (workerIdx % 2);
    const holdSeconds = Math.max(0.4, Math.min(3.0, holdMsParam / 1000));
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = '12s'`);
      await client.query(
        `SELECT id, reservado FROM stress_inventario_locks WHERE id = $1 FOR UPDATE`,
        [hotRowId]
      );
      await client.query(`SELECT pg_sleep($1)`, [holdSeconds]);
      await client.query(
        `
        UPDATE stress_inventario_locks
        SET reservado = reservado + 1,
            ultima_tx = $2,
            actualizado_en = NOW()
        WHERE id = $1
        `,
        [hotRowId, `worker-${workerIdx}-${Date.now()}`]
      );
      await client.query('COMMIT');
      return 1;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  private getRunnerStatus(runner: InternalRunner): MechanismStatus {
    const now = Date.now();
    const cutoff = now - 5000;
    while (
      runner.recentOpsTimestamps.length > 0 &&
      runner.recentOpsTimestamps[0] < cutoff
    ) {
      runner.recentOpsTimestamps.shift();
    }
    const opsPerSec = runner.running
      ? Number((runner.recentOpsTimestamps.length / 5).toFixed(1))
      : 0;
    const avgLatencyMs =
      runner.recentLatencies.length > 0
        ? Number(
            (
              runner.recentLatencies.reduce((a, b) => a + b, 0) /
              runner.recentLatencies.length
            ).toFixed(1)
          )
        : 0;

    return {
      id: runner.id,
      name: runner.name,
      target: runner.target,
      running: runner.running,
      config: { ...runner.config },
      startedAt: runner.startedAt,
      endsAt: runner.endsAt,
      remainingSec:
        runner.running && runner.endsAt
          ? Math.max(0, Math.ceil((runner.endsAt - now) / 1000))
          : 0,
      operations: runner.operations,
      rowsAffected: runner.rowsAffected,
      errors: runner.errors,
      opsPerSec,
      avgLatencyMs,
      p95LatencyMs: percentile(runner.recentLatencies, 95),
      lastError: runner.lastError,
    };
  }

  getAllStatuses(): MechanismStatus[] {
    return (Object.keys(this.runners) as MechanismId[]).map((id) =>
      this.getRunnerStatus(this.runners[id])
    );
  }

  pushHistory(point: HistoryPoint) {
    this.history.push(point);
    if (this.history.length > 120) {
      this.history.shift();
    }
  }

  getHistory(): HistoryPoint[] {
    return [...this.history];
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __stressEngine: StressEngine | undefined;
}

export function getStressEngine(): StressEngine {
  if (!globalThis.__stressEngine) {
    globalThis.__stressEngine = new StressEngine();
  }
  return globalThis.__stressEngine;
}
