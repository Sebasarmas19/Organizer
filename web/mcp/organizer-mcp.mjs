#!/usr/bin/env node
/* ============================================================================
   Organizer · Lanzador local MCP por stdio (puente hacia /api/mcp en Vercel)

   Por qué existe:
     `orca bot tools add <comando>` no permite configurar cabeceras HTTP
     (`Authorization: Bearer …`). Este lanzador corre localmente por stdio
     (sin dependencias npm externas), lee el token de `ORGANIZER_BOT_TOKEN`
     en el entorno de Windows y reenvía cada mensaje JSON-RPC 2.0 al endpoint
     remoto `/api/mcp` con su cabecera Bearer.

   Variables de entorno:
     ORGANIZER_BOT_TOKEN  Obligatoria. Token revocable generado en Organizer
                          → Ajustes → Bot académico (`orgbot_…`).
     ORGANIZER_URL        Opcional. URL base o endpoint MCP. Por defecto:
                          https://organizer-sebas-projects1901.vercel.app/api/mcp

   Uso:
     node web/mcp/organizer-mcp.mjs
     node web/mcp/organizer-mcp.mjs --url http://127.0.0.1:3000/api/mcp
   ========================================================================= */

import readline from 'node:readline';

const DEFAULT_ENDPOINT = 'https://organizer-sebas-projects1901.vercel.app/api/mcp';
const REQUEST_TIMEOUT_MS = 60_000;

function printHelp() {
  process.stderr.write(
    [
      'Organizer MCP (puente stdio → Streamable HTTP)',
      '',
      'Uso:',
      '  node web/mcp/organizer-mcp.mjs [--url <url>]',
      '',
      'Variables de entorno:',
      '  ORGANIZER_BOT_TOKEN  (obligatoria) Token generado en Ajustes → Bot académico',
      '  ORGANIZER_URL        (opcional) URL base o endpoint /api/mcp',
      `                       Por defecto: ${DEFAULT_ENDPOINT}`,
      '',
    ].join('\n')
  );
}

function parseArgs(argv) {
  let urlArg = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }
    if (arg === '--url') {
      urlArg = argv[i + 1] ?? '';
      i++;
      continue;
    }
    if (arg.startsWith('--url=')) {
      urlArg = arg.slice('--url='.length);
      continue;
    }
  }
  return { urlArg };
}

function isLocalHostname(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

function resolveEndpoint(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl || DEFAULT_ENDPOINT);
  } catch {
    throw new Error(`URL de Organizer inválida: ${rawUrl}`);
  }

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalHostname(parsed.hostname))) {
    throw new Error('La URL remota debe usar HTTPS (solo se permite HTTP para localhost/127.0.0.1)');
  }

  if (parsed.pathname === '' || parsed.pathname === '/') {
    parsed.pathname = '/api/mcp';
  }
  return parsed.toString();
}

function redactToken(text, token) {
  if (!token) return text;
  return String(text).split(token).join('[REDACTED]');
}

function writeStdoutMessage(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function extractRequestId(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  return Object.prototype.hasOwnProperty.call(parsed, 'id') ? parsed.id : undefined;
}

function extractSsePayloads(sseText) {
  const payloads = [];
  let dataLines = [];
  for (const line of sseText.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    } else if (line.trim() === '' && dataLines.length > 0) {
      payloads.push(dataLines.join('\n'));
      dataLines = [];
    }
  }
  if (dataLines.length > 0) payloads.push(dataLines.join('\n'));
  return payloads;
}

async function main() {
  const { urlArg } = parseArgs(process.argv.slice(2));
  const token = (process.env.ORGANIZER_BOT_TOKEN ?? '').trim();

  if (!token) {
    process.stderr.write(
      'Error: falta la variable de entorno ORGANIZER_BOT_TOKEN. Genera un token en Organizer → Ajustes → Bot académico y guárdalo en tus variables de entorno de usuario.\n'
    );
    process.exit(1);
  }

  let endpoint;
  try {
    endpoint = resolveEndpoint(urlArg ?? process.env.ORGANIZER_URL ?? DEFAULT_ENDPOINT);
  } catch (err) {
    process.stderr.write(`Error de configuración: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  async function forwardLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeStdoutMessage({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: línea stdin no es JSON válido' },
      });
      return;
    }

    const requestId = extractRequestId(parsed);

    let res;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(parsed),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      const detail = redactToken(err instanceof Error ? err.message : String(err), token);
      process.stderr.write(`Error de red conectando con Organizer MCP: ${detail}\n`);
      if (requestId !== undefined) {
        writeStdoutMessage({
          jsonrpc: '2.0',
          id: requestId,
          error: { code: -32000, message: `No se pudo conectar con Organizer MCP: ${detail}` },
        });
      }
      return;
    }

    if (res.status === 202 || res.status === 204) {
      return;
    }

    const rawText = await res.text();

    if (res.status === 401) {
      process.stderr.write('Organizer MCP devolvió 401: ORGANIZER_BOT_TOKEN es inválido o fue revocado.\n');
      if (requestId !== undefined) {
        writeStdoutMessage({
          jsonrpc: '2.0',
          id: requestId,
          error: {
            code: -32001,
            message: 'Token ORGANIZER_BOT_TOKEN inválido o revocado. Genera uno nuevo en Ajustes → Bot académico.',
          },
        });
      }
      return;
    }

    if (!res.ok) {
      const safeDetail = redactToken(rawText.slice(0, 300), token);
      process.stderr.write(`Organizer MCP respondió HTTP ${res.status}: ${safeDetail}\n`);
      if (requestId !== undefined) {
        try {
          const maybeRpc = JSON.parse(rawText);
          if (maybeRpc && typeof maybeRpc === 'object' && maybeRpc.jsonrpc === '2.0' && 'error' in maybeRpc) {
            writeStdoutMessage(maybeRpc);
            return;
          }
        } catch {
          /* cae al error genérico */
        }
        writeStdoutMessage({
          jsonrpc: '2.0',
          id: requestId,
          error: { code: -32000, message: `Error HTTP ${res.status} en Organizer MCP` },
        });
      }
      return;
    }

    if (!rawText.trim()) return;

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/event-stream')) {
      for (const payload of extractSsePayloads(rawText)) {
        if (!payload.trim()) continue;
        try {
          writeStdoutMessage(JSON.parse(payload));
        } catch {
          process.stderr.write('Ignorando evento SSE no JSON de Organizer MCP.\n');
        }
      }
      return;
    }

    try {
      writeStdoutMessage(JSON.parse(rawText));
    } catch {
      process.stderr.write('Respuesta inesperada (no JSON) de Organizer MCP.\n');
      if (requestId !== undefined) {
        writeStdoutMessage({
          jsonrpc: '2.0',
          id: requestId,
          error: { code: -32603, message: 'Respuesta inválida del servidor Organizer MCP' },
        });
      }
    }
  }

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  /* Lectura secuencial para conservar el orden de mensajes (initialize → tools/list → tools/call)
     y salir limpiamente al cerrarse stdin sin forzar process.exit(). */
  for await (const line of rl) {
    await forwardLine(line);
  }
}

main().catch((err) => {
  process.stderr.write(`Error fatal en organizer-mcp: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
