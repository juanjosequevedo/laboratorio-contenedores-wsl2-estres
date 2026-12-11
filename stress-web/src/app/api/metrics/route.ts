import { NextResponse } from 'next/server';
import { ensureStressSchema, getPgActivitySnapshot } from '@/lib/db';
import { getStressEngine } from '@/lib/stressEngine';
import { collectSystemMetrics } from '@/lib/systemMetrics';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await ensureStressSchema();
    const engine = getStressEngine();
    const [system, pg] = await Promise.all([
      Promise.resolve(collectSystemMetrics()),
      getPgActivitySnapshot(),
    ]);
    const mechanisms = engine.getAllStatuses();
    const activeRunners = mechanisms.filter((m) => m.running);
    const totalOpsPerSec = Number(
      activeRunners.reduce((acc, m) => acc + m.opsPerSec, 0).toFixed(1)
    );
    const avgLatencyMs =
      activeRunners.length > 0
        ? Number(
            (
              activeRunners.reduce((acc, m) => acc + m.avgLatencyMs, 0) /
              activeRunners.length
            ).toFixed(1)
          )
        : 0;

    const ts = new Date().toISOString();
    engine.pushHistory({
      ts,
      cpuPercent: system.cpuPercent,
      ramPercent: system.ramPercent,
      activeDb: pg.activeConnections,
      lockWaits: pg.lockWaitConnections,
      avgLatencyMs,
      opsPerSec: totalOpsPerSec,
    });

    return NextResponse.json({
      timestamp: ts,
      system,
      pg,
      mechanisms,
      summary: {
        activeMechanisms: activeRunners.length,
        totalOpsPerSec,
        avgLatencyMs,
      },
      history: engine.getHistory(),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
