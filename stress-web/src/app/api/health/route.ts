import { NextResponse } from 'next/server';
import { ensureStressSchema, getDiagPool } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await ensureStressSchema();
    const { rows } = await getDiagPool().query<{ db: string; now: string }>(
      'SELECT current_database() AS db, NOW()::text AS now'
    );
    return NextResponse.json({
      status: 'ok',
      app: 'pulseshop-stresslab',
      database: rows[0]?.db,
      timestamp: rows[0]?.now,
    });
  } catch (err) {
    return NextResponse.json(
      {
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      },
      { status: 500 }
    );
  }
}
