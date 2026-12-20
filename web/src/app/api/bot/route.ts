/* ============================================================================
   Organizer · /api/bot — la entrada del bot académico

   GET  → lo que el bot cargó y lo que necesita para no duplicar.
   POST → materias y evaluaciones, en lote e idempotente.

   Autenticación: `Authorization: Bearer <token>`. El token lo genera el
   usuario en Ajustes → Bot académico, que solo guarda su SHA-256 en
   `profiles.bot_token_hash`. Es distinto del de Siri (`CAPTURE_TOKEN`): un
   token no sirve en la entrada del otro, y se revoca con un toque.

   El bot nunca ve la clave de servicio. La usa este servidor, y solo a
   través de las reglas de `src/lib/bot/sync.ts`.

   Contrato completo: docs/09-bot-academico.md
   ========================================================================= */

import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getTodayString } from '@/lib/date-utils';
import { authenticateBotHeader } from '@/lib/bot/auth';
import { parsePayload } from '@/lib/bot/contract';
import { readState, syncBotBatch, type BotOwner } from '@/lib/bot/sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_BODY_BYTES = 256 * 1024;

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function authenticate(request: NextRequest): Promise<BotOwner | null> {
  return authenticateBotHeader(createAdminClient(), request.headers.get('authorization'));
}

export async function GET(request: NextRequest) {
  const owner = await authenticate(request);
  if (!owner) return fail(401, 'Token del bot inválido o revocado');

  try {
    const state = await readState(createAdminClient(), owner, getTodayString(owner.timezone));
    return NextResponse.json(state, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('GET /api/bot:', error);
    return fail(500, 'No se pudo leer el estado');
  }
}

export async function POST(request: NextRequest) {
  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > MAX_BODY_BYTES) return fail(413, 'El cuerpo pasa de 256 KB: divide la carga en varias llamadas');

  const owner = await authenticate(request);
  if (!owner) return fail(401, 'Token del bot inválido o revocado');

  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return fail(413, 'El cuerpo pasa de 256 KB: divide la carga en varias llamadas');
    body = JSON.parse(text);
  } catch {
    return fail(400, 'El cuerpo no es JSON válido');
  }

  const parsed = parsePayload(body);
  if (typeof parsed === 'string') return fail(400, parsed);

  const admin = createAdminClient();
  const today = getTodayString(owner.timezone);
  const result = await syncBotBatch(admin, owner, today, parsed);

  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
