/* ============================================================================
   Organizer · /api/mcp — servidor MCP remoto (Streamable HTTP sin estado)

   Autenticación: `Authorization: Bearer <ORGANIZER_BOT_TOKEN>`, el mismo token
   revocable de `/api/bot` (`profiles.bot_token_hash`, Ajustes → Bot académico).
   La clave de servicio de Supabase vive solo aquí en el servidor, nunca en el
   cliente ni en el lanzador local por stdio (`web/mcp/organizer-mcp.mjs`).

   Reglas aplicadas por código:
   · Lectura completa de los datos del usuario (solo lectura).
   · Escritura limitada a materias, horario y reminders del bot por clave `key`.
   · Nunca modifica ni borra filas del usuario (`owner: "user"`), nunca crea
     tareas (`items`) y nunca borra registros.
   ========================================================================= */

import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { authenticateBotHeader } from '@/lib/bot/auth';
import { handleMcpPayload, rpcError } from '@/lib/mcp/protocol';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_BODY_BYTES = 256 * 1024;

const NO_STORE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
};

function methodNotAllowed() {
  return NextResponse.json(
    { error: 'Este servidor MCP sin estado solo acepta POST con JSON-RPC 2.0' },
    { status: 405, headers: { ...NO_STORE_HEADERS, Allow: 'POST' } }
  );
}

export async function GET() {
  return methodNotAllowed();
}

export async function DELETE() {
  return methodNotAllowed();
}

export async function POST(request: NextRequest) {
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (contentLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      rpcError(null, -32600, 'El cuerpo supera el límite de 256 KB'),
      { status: 413, headers: NO_STORE_HEADERS }
    );
  }

  const admin = createAdminClient();
  const owner = await authenticateBotHeader(admin, request.headers.get('authorization'));
  if (!owner) {
    return NextResponse.json(
      { error: 'Token del bot inválido o revocado' },
      {
        status: 401,
        headers: {
          ...NO_STORE_HEADERS,
          'WWW-Authenticate': 'Bearer realm="organizer-mcp"',
        },
      }
    );
  }

  let payload: unknown;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
      return NextResponse.json(
        rpcError(null, -32600, 'El cuerpo supera el límite de 256 KB'),
        { status: 413, headers: NO_STORE_HEADERS }
      );
    }
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json(
      rpcError(null, -32700, 'Parse error: el cuerpo no es JSON válido'),
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const response = await handleMcpPayload(payload, { admin, owner });
  if (response === null) {
    return new NextResponse(null, { status: 202, headers: NO_STORE_HEADERS });
  }

  return NextResponse.json(response, { status: 200, headers: NO_STORE_HEADERS });
}
