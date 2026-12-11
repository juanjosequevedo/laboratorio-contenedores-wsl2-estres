import { NextRequest, NextResponse } from 'next/server';
import { getStressEngine, MechanismId } from '@/lib/stressEngine';

export const dynamic = 'force-dynamic';

const VALID_IDS: MechanismId[] = [
  'http_flood',
  'query_flood',
  'insert_flood',
  'lock_contention',
];

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      mechanism?: MechanismId | 'all';
    };
    const engine = getStressEngine();

    if (!body.mechanism || body.mechanism === 'all') {
      const mechanisms = engine.stopAll();
      return NextResponse.json({ ok: true, mechanisms });
    }

    if (!VALID_IDS.includes(body.mechanism)) {
      return NextResponse.json(
        { error: 'Mecanismo invalido.' },
        { status: 400 }
      );
    }

    const status = engine.stop(body.mechanism);
    return NextResponse.json({ ok: true, status, mechanisms: engine.getAllStatuses() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
