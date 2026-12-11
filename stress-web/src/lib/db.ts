import { Pool } from 'pg';

declare global {
  // eslint-disable-next-line no-var
  var __stressPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __diagPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __schemaReadyPromise: Promise<void> | undefined;
}

function buildConfig(max: number, appName: string) {
  return {
    host: process.env.PGHOST || 'db',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || 'laboratorio',
    user: process.env.PGUSER || 'administrador',
    password: process.env.PGPASSWORD || '',
    max,
    idleTimeoutMillis: 15_000,
    connectionTimeoutMillis: 10_000,
    application_name: appName,
  };
}

/**
 * Pool principal dedicado a los mecanismos de estres (Query, Insert, Lock, HTTP).
 */
export function getStressPool(): Pool {
  if (!globalThis.__stressPool) {
    globalThis.__stressPool = new Pool(buildConfig(60, 'pulseshop_stress'));
    globalThis.__stressPool.on('error', (err) => {
      console.error('[stressPool error]', err.message);
    });
  }
  return globalThis.__stressPool;
}

/**
 * Pool aislado (patron bulkhead) para monitoreo y recuperacion, de modo que
 * el dashboard siga respondiendo incluso cuando el pool de estres esta saturado.
 */
export function getDiagPool(): Pool {
  if (!globalThis.__diagPool) {
    globalThis.__diagPool = new Pool(buildConfig(5, 'pulseshop_diag'));
    globalThis.__diagPool.on('error', (err) => {
      console.error('[diagPool error]', err.message);
    });
  }
  return globalThis.__diagPool;
}

/**
 * Crea de forma idempotente las tablas del simulador de e-commerce sin alterar
 * la tabla `muestras` ni el rol `monitor` del laboratorio previo.
 */
export async function ensureStressSchema(): Promise<void> {
  if (!globalThis.__schemaReadyPromise) {
    globalThis.__schemaReadyPromise = (async () => {
      const pool = getDiagPool();
      const client = await pool.connect();
      try {
        await client.query(`
          CREATE TABLE IF NOT EXISTS stress_clientes (
            id SERIAL PRIMARY KEY,
            nombre TEXT NOT NULL,
            ciudad TEXT NOT NULL,
            segmento TEXT NOT NULL,
            creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );

          CREATE TABLE IF NOT EXISTS stress_productos (
            id SERIAL PRIMARY KEY,
            sku TEXT NOT NULL UNIQUE,
            nombre TEXT NOT NULL,
            categoria TEXT NOT NULL,
            precio NUMERIC(10, 2) NOT NULL,
            stock INTEGER NOT NULL DEFAULT 500,
            actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );

          CREATE TABLE IF NOT EXISTS stress_pedidos (
            id BIGSERIAL PRIMARY KEY,
            cliente_id INTEGER NOT NULL REFERENCES stress_clientes(id),
            estado TEXT NOT NULL,
            total NUMERIC(12, 2) NOT NULL,
            notas TEXT NOT NULL DEFAULT '',
            creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );

          CREATE TABLE IF NOT EXISTS stress_detalle_pedidos (
            id BIGSERIAL PRIMARY KEY,
            pedido_id BIGINT NOT NULL REFERENCES stress_pedidos(id) ON DELETE CASCADE,
            producto_id INTEGER NOT NULL REFERENCES stress_productos(id),
            cantidad INTEGER NOT NULL,
            precio_unitario NUMERIC(10, 2) NOT NULL
          );

          CREATE TABLE IF NOT EXISTS stress_inventario_locks (
            id INTEGER PRIMARY KEY,
            producto_id INTEGER NOT NULL REFERENCES stress_productos(id),
            reservado BIGINT NOT NULL DEFAULT 0,
            ultima_tx TEXT NOT NULL DEFAULT 'init',
            actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );

          CREATE INDEX IF NOT EXISTS idx_stress_pedidos_cliente ON stress_pedidos(cliente_id);
          CREATE INDEX IF NOT EXISTS idx_stress_pedidos_estado ON stress_pedidos(estado);
          CREATE INDEX IF NOT EXISTS idx_stress_detalle_pedido ON stress_detalle_pedidos(pedido_id);
          CREATE INDEX IF NOT EXISTS idx_stress_detalle_producto ON stress_detalle_pedidos(producto_id);
        `);

        const { rows: countRows } = await client.query<{ total: string }>(
          'SELECT COUNT(*)::text AS total FROM stress_clientes'
        );
        if (Number(countRows[0]?.total || 0) < 100) {
          await client.query(`
            INSERT INTO stress_clientes (nombre, ciudad, segmento)
            SELECT
              'Cliente #' || g,
              (ARRAY['Tulua', 'Cali', 'Buga', 'Palmira', 'Cartago', 'Bogota', 'Medellin'])[1 + (g % 7)],
              (ARRAY['Corporativo', 'PyME', 'Minorista', 'VIP'])[1 + (g % 4)]
            FROM generate_series(1, 2000) AS g;

            INSERT INTO stress_productos (sku, nombre, categoria, precio, stock)
            SELECT
              'SKU-' || lpad(g::text, 5, '0'),
              'Componente Industrial ' || g,
              (ARRAY['Servidores', 'Redes', 'Almacenamiento', 'Sensores', 'Perifericos', 'Energia'])[1 + (g % 6)],
              round((25 + (g % 450) * 1.75)::numeric, 2),
              500 + (g % 2000)
            FROM generate_series(1, 800) AS g
            ON CONFLICT (sku) DO NOTHING;

            INSERT INTO stress_pedidos (cliente_id, estado, total, notas)
            SELECT
              1 + (g % 2000),
              (ARRAY['completado', 'procesando', 'pendiente', 'enviado', 'auditado'])[1 + (g % 5)],
              round((50 + (g % 950) * 3.15)::numeric, 2),
              'Pedido inicial de referencia #' || g || ' - lote base'
            FROM generate_series(1, 18000) AS g;

            INSERT INTO stress_detalle_pedidos (pedido_id, producto_id, cantidad, precio_unitario)
            SELECT
              1 + (g % 18000),
              1 + ((g * 7) % 800),
              1 + (g % 8),
              round((30 + (g % 300) * 1.25)::numeric, 2)
            FROM generate_series(1, 36000) AS g;

            INSERT INTO stress_inventario_locks (id, producto_id, reservado, ultima_tx)
            SELECT g, g, 0, 'seed'
            FROM generate_series(1, 10) AS g
            ON CONFLICT (id) DO NOTHING;
          `);
        }
      } finally {
        client.release();
      }
    })().catch((err) => {
      globalThis.__schemaReadyPromise = undefined;
      throw err;
    });
  }
  return globalThis.__schemaReadyPromise;
}

export interface PgActivitySnapshot {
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
}

export async function getPgActivitySnapshot(): Promise<PgActivitySnapshot> {
  const pool = getDiagPool();
  const [summaryRes, locksRes, topRes, sizeRes] = await Promise.all([
    pool.query<{
      state: string | null;
      wait_event_type: string | null;
      cnt: string;
    }>(`
      SELECT state, wait_event_type, COUNT(*)::text AS cnt
      FROM pg_stat_activity
      WHERE datname = current_database()
      GROUP BY state, wait_event_type
    `),
    pool.query<{ cnt: string }>(`
      SELECT COUNT(*)::text AS cnt FROM pg_locks WHERE NOT granted
    `),
    pool.query<{
      pid: number;
      state: string;
      wait_event_type: string | null;
      wait_event: string | null;
      duration_sec: number;
      app: string;
      q: string;
    }>(`
      SELECT
        pid,
        COALESCE(state, 'unknown') AS state,
        wait_event_type,
        wait_event,
        ROUND(EXTRACT(EPOCH FROM (NOW() - query_start))::numeric, 2)::float AS duration_sec,
        COALESCE(application_name, '') AS app,
        LEFT(REGEXP_REPLACE(query, '\\s+', ' ', 'g'), 110) AS q
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND state IS NOT NULL
        AND state <> 'idle'
      ORDER BY duration_sec DESC NULLS LAST
      LIMIT 8
    `),
    pool.query<{ orders_cnt: string; db_mb: number }>(`
      SELECT
        (SELECT reltuples::bigint FROM pg_class WHERE relname = 'stress_pedidos')::text AS orders_cnt,
        ROUND((pg_database_size(current_database()) / 1048576.0)::numeric, 1)::float AS db_mb
    `),
  ]);

  let total = 0;
  let active = 0;
  let idle = 0;
  let idleInTx = 0;
  let lockWait = 0;

  for (const row of summaryRes.rows) {
    const n = Number(row.cnt || 0);
    total += n;
    if (row.wait_event_type === 'Lock') {
      lockWait += n;
    }
    if (row.state === 'active') active += n;
    else if (row.state === 'idle') idle += n;
    else if (row.state === 'idle in transaction') idleInTx += n;
  }

  return {
    totalConnections: total,
    activeConnections: active,
    idleConnections: idle,
    idleInTxConnections: idleInTx,
    lockWaitConnections: lockWait,
    ungrantedLocks: Number(locksRes.rows[0]?.cnt || 0),
    stressOrdersCount: Math.max(0, Number(sizeRes.rows[0]?.orders_cnt || 0)),
    dbSizeMb: Number(sizeRes.rows[0]?.db_mb || 0),
    topQueries: topRes.rows.map((r) => ({
      pid: r.pid,
      state: r.state,
      waitEventType: r.wait_event_type,
      waitEvent: r.wait_event,
      durationSec: Number(r.duration_sec || 0),
      app: r.app,
      query: r.q,
    })),
  };
}

export async function cancelSlowQueries(minAgeSeconds = 5): Promise<number> {
  const pool = getDiagPool();
  const { rows } = await pool.query<{ cancelled: string }>(
    `
    SELECT COUNT(*)::text AS cancelled
    FROM (
      SELECT pg_cancel_backend(pid)
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND application_name = 'pulseshop_stress'
        AND state IN ('active', 'idle in transaction')
        AND query_start < NOW() - ($1::text || ' seconds')::interval
    ) t
    `,
    [Math.max(0, minAgeSeconds)]
  );
  return Number(rows[0]?.cancelled || 0);
}

export async function cleanupStressInserts(): Promise<number> {
  const pool = getDiagPool();
  const res = await pool.query(
    `DELETE FROM stress_pedidos WHERE id > 18000`
  );
  await pool.query(`ANALYZE stress_pedidos`);
  return res.rowCount ?? 0;
}
