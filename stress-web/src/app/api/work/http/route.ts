import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getStressPool } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * Endpoint objetivo del mecanismo HTTP Flood.
 * Combina carga intensiva en CPU sobre Node.js (event loop + hashing SHA-256 +
 * ordenamiento de arreglo en memoria) con una consulta real a PostgreSQL para
 * reflejar tanto CPU% en node como sesiones activas en pg_stat_activity.
 */
export async function GET(req: NextRequest) {
  const iterParam = Number(req.nextUrl.searchParams.get('iter') || 4000);
  const iterations = Math.max(500, Math.min(20000, Math.round(iterParam)));
  const t0 = performance.now();

  let digest = `pulseshop-${Date.now()}-${Math.random()}`;
  const hashRounds = Math.max(60, Math.min(2500, Math.floor(iterations / 4)));
  for (let i = 0; i < hashRounds; i++) {
    digest = crypto.createHash('sha256').update(digest).digest('hex');
  }

  // Simulacion de construccion y ordenamiento de catalogo en memoria
  const items = Array.from({ length: 180 }, (_, idx) => ({
    sku: `SKU-${idx}`,
    score: ((idx * 37 + hashRounds) % 997) / 10,
    checksum: digest.slice(0, 12),
  }));
  items.sort((a, b) => b.score - a.score);

  const pool = getStressPool();
  const { rows } = await pool.query<{ total: string; precio_prom: string }>(
    `
    SELECT
      COUNT(*)::text AS total,
      ROUND(AVG(precio)::numeric, 2)::text AS precio_prom
    FROM stress_productos
    WHERE stock > 100
    `
  );

  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  return NextResponse.json({
    ok: true,
    elapsedMs,
    hashRounds,
    topSku: items[0]?.sku,
    catalogCount: Number(rows[0]?.total || 0),
    avgPrice: Number(rows[0]?.precio_prom || 0),
  });
}
