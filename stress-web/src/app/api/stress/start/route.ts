import { NextRequest, NextResponse } from 'next/server';
import {
  getStressEngine,
  MechanismConfig,
  MechanismId,
} from '@/lib/stressEngine';

export const dynamic = 'force-dynamic';

const VALID_IDS: MechanismId[] = [
  'http_flood',
  'query_flood',
  'insert_flood',
  'lock_contention',
];

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      mechanism?: MechanismId;
      mechanisms?: Array<{
        id: MechanismId;
        config?: Partial<MechanismConfig>;
      }>;
      config?: Partial<MechanismConfig>;
    };

    const engine = getStressEngine();

    if (Array.isArray(body.mechanisms) && body.mechanisms.length > 0) {
      const started = [];
      for (const item of body.mechanisms) {
        if (!VALID_IDS.includes(item.id)) {
          return NextResponse.json(
            { error: `Mecanismo invalido: ${String(item.id)}` },
            { status: 400 }
          );
        }
        started.push(await engine.start(item.id, item.config));
      }
      return NextResponse.json({ ok: true, started, mechanisms: engine.getAllStatuses() });
    }

    if (!body.mechanism || !VALID_IDS.includes(body.mechanism)) {
      return NextResponse.json(
        { error: 'Debe especificar un mecanismo valido.' },
        { status: 400 }
      );
    }

    const status = await engine.start(body.mechanism, body.config);
    return NextResponse.json({ ok: true, status, mechanisms: engine.getAllStatuses() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
