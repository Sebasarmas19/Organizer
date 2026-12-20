/* ============================================================================
   Organizer · Protocolo MCP sobre JSON-RPC 2.0 (Streamable HTTP, sin estado)

   Compatible con clientes MCP 2024-11-05, 2025-03-26 y 2025-06-18.
   Sin dependencias externas: testable directamente con `node --test`.
   ========================================================================= */

import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/database.types';
import type { BotOwner } from '@/lib/bot/sync';
import { callMcpTool, MCP_TOOLS } from './tools';

type Admin = SupabaseClient<Database>;

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

const SERVER_INFO = {
  name: 'organizer',
  version: '1.0.0',
};

const SERVER_INSTRUCTIONS =
  'Servidor MCP de Organizer. Lectura completa de materias, horarios, reminders, tareas, calendario y recursos. ' +
  'Escritura restringida únicamente a materias, horarios y reminders del bot mediante clave estable (key): ' +
  'nunca modifica ni borra datos creados por el usuario (owner: "user"), nunca crea tareas y nunca borra registros. ' +
  'Antes de sincronizar materias o reminders nuevos, llama a get_bot_sync_state para enlazar (link_to) y evitar duplicados.';

export type JsonRpcId = string | number | null;

export type JsonRpcSuccess = {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
};

export type JsonRpcFailure = {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
};

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export type McpContext = {
  admin: Admin;
  owner: BotOwner;
};

function success(id: JsonRpcId, result: unknown): JsonRpcSuccess {
  return { jsonrpc: '2.0', id, result };
}

export function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcFailure {
  return {
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

function negotiateVersion(requested: unknown): string {
  if (typeof requested === 'string' && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

async function handleSingleMessage(raw: unknown, ctx: McpContext): Promise<JsonRpcResponse | null> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return rpcError(null, -32600, 'Invalid Request: el mensaje debe ser un objeto JSON-RPC 2.0');
  }

  const msg = raw as Record<string, unknown>;
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
  const rawId = msg.id;
  const id: JsonRpcId =
    typeof rawId === 'string' || typeof rawId === 'number' || rawId === null ? rawId : null;

  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !msg.method) {
    return rpcError(id, -32600, 'Invalid Request: falta jsonrpc="2.0" o method');
  }

  const method = msg.method;
  const params = msg.params;

  /* Las notificaciones no llevan id y no deben devolver respuesta JSON-RPC. */
  if (!hasId) {
    return null;
  }

  switch (method) {
    case 'initialize': {
      const p = params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
      return success(id, {
        protocolVersion: negotiateVersion(p.protocolVersion),
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      });
    }

    case 'ping':
      return success(id, {});

    case 'tools/list':
      return success(id, {
        tools: MCP_TOOLS,
      });

    case 'tools/call': {
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        return rpcError(id, -32602, 'Invalid params: se esperaba { name, arguments }');
      }
      const p = params as Record<string, unknown>;
      if (typeof p.name !== 'string' || !p.name.trim()) {
        return rpcError(id, -32602, 'Invalid params: falta name de la herramienta');
      }
      const result = await callMcpTool(ctx.admin, ctx.owner, p.name.trim(), p.arguments);
      return success(id, result);
    }

    /* Algunos clientes MCP preguntan por prompts o resources aunque no los anunciemos. */
    case 'resources/list':
      return success(id, { resources: [] });

    case 'resources/templates/list':
      return success(id, { resourceTemplates: [] });

    case 'prompts/list':
      return success(id, { prompts: [] });

    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

/**
 * Procesa un mensaje JSON-RPC 2.0 (objeto único o lote) y devuelve:
 * - `null` si todos eran notificaciones (HTTP 202 Accepted)
 * - un `JsonRpcResponse` o `JsonRpcResponse[]` para responder con HTTP 200
 */
export async function handleMcpPayload(
  payload: unknown,
  ctx: McpContext
): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return rpcError(null, -32600, 'Invalid Request: lote vacío');
    }
    const responses: JsonRpcResponse[] = [];
    for (const item of payload) {
      const res = await handleSingleMessage(item, ctx);
      if (res !== null) responses.push(res);
    }
    return responses.length > 0 ? responses : null;
  }

  return handleSingleMessage(payload, ctx);
}
