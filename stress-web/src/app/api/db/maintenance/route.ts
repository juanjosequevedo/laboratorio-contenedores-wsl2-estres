import { NextRequest, NextResponse } from 'next/server';
import { cancelSlowQueries, cleanupStressInserts } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: 'cancel_queries' | 'cleanup_inserts';
      minAgeSeconds?: number;
    };

    if (body.action === 'cancel_queries') {
      const cancelled = await cancelSlowQueries(body.minAgeSeconds ?? 3);
      return NextResponse.json({ ok: true, action: body.action, cancelled });
    }

    if (body.action === 'cleanup_inserts') {
      const deleted = await cleanupStressInserts();
      return NextResponse.json({ ok: true, action: body.action, deleted });
    }

    return NextResponse.json({ error: 'Accion invalida.' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
