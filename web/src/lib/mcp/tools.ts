/* ============================================================================
   Organizer · Catálogo y despachador de herramientas MCP

   Reutiliza al 100% las reglas y validación de `/api/bot` (`contract.ts` y
   `sync.ts`):
     · Lectura: todo lo de Sebastián (solo lectura, con filtros).
     · Escritura: SOLO materias, horario y reminders del bot, con llave
       estable (`key`).
     · Prohibido por diseño y por código: modificar/borrar filas del usuario
       (`owner: "user"`), crear tareas (`items`), o borrar cualquier registro.
   ========================================================================= */

import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/database.types';
import { MAX_COURSES, MAX_REMINDERS, MAX_SCHEDULE_ROWS, parsePayload } from '@/lib/bot/contract';
import { readState, syncBotBatch, type BotOwner } from '@/lib/bot/sync';
import { getTodayString } from '@/lib/date-utils';
import {
  getCalendar,
  getOverview,
  listCourses,
  listReminders,
  listResources,
  listTasks,
  McpInputError,
} from './read';

type Admin = SupabaseClient<Database>;

export type McpToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};

export type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
};

const READ_ONLY_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const WRITE_BOT_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const COURSE_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['key', 'name'],
  properties: {
    key: {
      type: 'string',
      description: 'Clave estable de la materia (letras, números y : . _ - /, máx. 200). Evita duplicados.',
    },
    name: { type: 'string', description: 'Nombre de la materia (máx. 120).' },
    link_to: {
      type: ['string', 'null'],
      description: 'UUID de una materia de Sebastián (key: null) para enlazarla sin modificarla.',
    },
    create: {
      type: 'boolean',
      description: 'true para confirmar creación nueva aunque existan materias del usuario sin enlazar.',
    },
    schedule: {
      type: ['array', 'null'],
      minItems: 1,
      maxItems: MAX_SCHEDULE_ROWS,
      description: 'Bloques semanales de clase. Si la materia ya tiene clases del usuario, se conservan.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['weekday', 'start', 'end'],
        properties: {
          weekday: { type: 'integer', minimum: 0, maximum: 6, description: '0 = domingo … 6 = sábado.' },
          start: { type: 'string', description: 'Hora de inicio HH:MM.' },
          end: { type: 'string', description: 'Hora de fin HH:MM (mayor que start).' },
          location: { type: ['string', 'null'], description: 'Aula o laboratorio (máx. 60).' },
        },
      },
    },
    active_from: { type: ['string', 'null'], description: 'Fecha inicio del horario AAAA-MM-DD.' },
    active_until: { type: ['string', 'null'], description: 'Fecha fin del horario AAAA-MM-DD.' },
  },
};

const REMINDER_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['key', 'title', 'date'],
  properties: {
    key: {
      type: 'string',
      description: 'Clave estable del reminder (letras, números y : . _ - /, máx. 200). Evita duplicados.',
    },
    course_key: {
      type: ['string', 'null'],
      description: 'Clave (key) de la materia asociada (ya cargada o incluida en el mismo lote).',
    },
    title: { type: 'string', description: 'Título del reminder (máx. 120).' },
    date: { type: 'string', description: 'Fecha obligatoria AAAA-MM-DD.' },
    time: { type: ['string', 'null'], description: 'Hora opcional HH:MM.' },
    estimated: {
      type: ['string', 'boolean', 'null'],
      description: 'Etiqueta si la fecha es estimada (ej. "Semana 5"), o null si es exacta.',
    },
    weight_pct: { type: ['number', 'null'], minimum: 0, maximum: 100, description: 'Peso porcentual (0-100).' },
    points: { type: ['number', 'null'], minimum: 0, maximum: 20, description: 'Puntos sobre 20 (0-20).' },
    mode: { type: ['string', 'null'], enum: ['individual', 'group', null], description: 'Modalidad.' },
    details: { type: ['string', 'null'], description: 'Detalle corto (máx. 200). No hay campo de notas libres.' },
    url: { type: ['string', 'null'], description: 'Enlace https de referencia.' },
    status: {
      type: ['string', 'null'],
      enum: ['active', 'cancelled', null],
      description: '"active" o "cancelled". Cancelar marca cancelled_at sin borrar el reminder ni sus tareas.',
    },
    link_to: {
      type: ['string', 'null'],
      description: 'UUID de un reminder del usuario (owner: user) para enlazarlo sin modificarlo.',
    },
    create: {
      type: 'boolean',
      description: 'true para confirmar que es distinto aunque existan reminders parecidos del usuario.',
    },
  },
};

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'get_overview',
    description:
      'Solo lectura. Devuelve el resumen general de Organizer para una fecha (por defecto hoy): perfil (zona horaria, racha, preferencias de notificación), clases del día, tareas de hoy y atrasadas, próximos reminders con estado de preparación, conteos globales y últimas revisiones semanales.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        date: { type: 'string', description: 'Fecha de referencia AAAA-MM-DD (por defecto hoy).' },
        upcoming_days: { type: 'integer', minimum: 1, maximum: 60, description: 'Días hacia adelante para próximos reminders (por defecto 7).' },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'list_courses',
    description:
      'Solo lectura. Lista las materias y sus horarios semanales (y opcionalmente otros contextos como proyectos o personal). Incluye owner ("user" o "bot") y clave estable (key).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        include_other_contexts: { type: 'boolean', description: 'Si true, incluye también contextos que no son materias.' },
        include_archived: { type: 'boolean', description: 'Si true, incluye contextos archivados.' },
        weekday: { type: 'integer', minimum: 0, maximum: 6, description: 'Filtra por día de la semana (0 = domingo … 6 = sábado).' },
        owner: { type: 'string', enum: ['all', 'user', 'bot'], description: 'Filtra por propietario (por defecto "all").' },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'list_reminders',
    description:
      'Solo lectura. Lista reminders (evaluaciones, entregas, defensas, eventos) con filtros por rango de fechas, materia, propietario, estado de cancelación y búsqueda. Incluye resumen de tareas de preparación asociadas.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        from: { type: 'string', description: 'Fecha inicial AAAA-MM-DD.' },
        to: { type: 'string', description: 'Fecha final AAAA-MM-DD.' },
        course_id: { type: 'string', description: 'UUID de la materia.' },
        course_key: { type: 'string', description: 'Clave estable (key) de la materia.' },
        owner: { type: 'string', enum: ['all', 'user', 'bot'], description: 'Filtra por propietario (por defecto "all").' },
        include_cancelled: { type: 'boolean', description: 'Incluir reminders cancelados (por defecto true).' },
        include_past: { type: 'boolean', description: 'Si no se pasa from, incluir pasados (por defecto false).' },
        search: { type: 'string', description: 'Texto a buscar en título, notas o materia.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Máximo de resultados (por defecto 100).' },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'list_tasks',
    description:
      'Solo lectura. Lista tareas de Organizer (bandeja, algún día, planificadas, completadas o descartadas) con filtros por estado, fechas, materia, reminder, atrasadas o sin fecha. El bot nunca puede crear ni editar tareas.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        status: {
          type: 'string',
          enum: ['open', 'all', 'inbox', 'someday', 'planned', 'done', 'dropped'],
          description: '"open" agrupa inbox, someday y planned (por defecto "open").',
        },
        from: { type: 'string', description: 'Filtra due_on >= AAAA-MM-DD.' },
        to: { type: 'string', description: 'Filtra due_on <= AAAA-MM-DD.' },
        context_id: { type: 'string', description: 'UUID del contexto/materia.' },
        course_key: { type: 'string', description: 'Clave estable (key) de la materia.' },
        reminder_id: { type: 'string', description: 'UUID del reminder al que cuelga la tarea.' },
        overdue_only: { type: 'boolean', description: 'Solo tareas abiertas con fecha anterior a hoy.' },
        unscheduled_only: { type: 'boolean', description: 'Solo tareas sin fecha (due_on null).' },
        search: { type: 'string', description: 'Texto a buscar en título o notas.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Máximo de resultados (por defecto 100).' },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'get_calendar',
    description:
      'Solo lectura. Devuelve la agenda de un rango de fechas (por defecto 7 días desde hoy, máx. 62): bloques horarios en hora local, reminders (incluyendo recurrentes), tareas con fecha y clases activas por día.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        from: { type: 'string', description: 'Fecha inicial AAAA-MM-DD (por defecto hoy).' },
        to: { type: 'string', description: 'Fecha final AAAA-MM-DD (por defecto from + 6 días).' },
        include_classes: { type: 'boolean', description: 'Incluir bloques y horarios de clases (por defecto true).' },
        include_cancelled_reminders: { type: 'boolean', description: 'Incluir reminders cancelados (por defecto false).' },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'list_resources',
    description:
      'Solo lectura. Lista la biblioteca de recursos (herramientas, skills, artículos, videos, repos, otros) con filtros por tipo, etiqueta, sin abrir y búsqueda.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: {
          type: 'string',
          enum: ['all', 'tool', 'skill', 'article', 'video', 'repo', 'other'],
          description: 'Tipo de recurso (por defecto "all").',
        },
        tag: { type: 'string', description: 'Filtra por etiqueta exacta (sin distinguir mayúsculas).' },
        unopened_only: { type: 'boolean', description: 'Solo recursos guardados y nunca abiertos.' },
        include_archived: { type: 'boolean', description: 'Incluir recursos archivados (por defecto false).' },
        search: { type: 'string', description: 'Texto a buscar en título, notas o etiquetas.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Máximo de resultados (por defecto 100).' },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'get_bot_sync_state',
    description:
      'Solo lectura. Devuelve el estado de sincronización del bot equivalente a GET /api/bot: materias con su key y horario, reminders enlazados o del bot, unlinked_yours (para enlazar sin duplicar) y dismissed (claves borradas por Sebastián que no deben reenviarse).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'upsert_courses',
    description:
      'Crea, actualiza o enlaza materias y su horario semanal del bot por clave estable (key). Idempotente: enviar lo mismo dos veces no duplica. Nunca modifica ni borra materias u horarios creados por Sebastián (owner: "user").',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['courses'],
      properties: {
        courses: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_COURSES,
          items: COURSE_ITEM_SCHEMA,
        },
      },
    },
    annotations: WRITE_BOT_ANNOTATIONS,
  },
  {
    name: 'upsert_reminders',
    description:
      'Crea, actualiza, enlaza o cancela reminders del bot por clave estable (key). Idempotente: enviar lo mismo dos veces no duplica. Nunca modifica ni borra reminders de Sebastián (owner: "user"), nunca recrea claves en dismissed y nunca crea tareas.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['reminders'],
      properties: {
        reminders: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_REMINDERS,
          items: REMINDER_ITEM_SCHEMA,
        },
      },
    },
    annotations: WRITE_BOT_ANNOTATIONS,
  },
  {
    name: 'sync_bot_batch',
    description:
      'Sincroniza en un solo lote materias (procesadas primero) y reminders del bot por clave estable (key), equivalente a POST /api/bot. Idempotente; nunca toca filas de Sebastián ni crea tareas ni borra datos.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        courses: {
          type: 'array',
          maxItems: MAX_COURSES,
          items: COURSE_ITEM_SCHEMA,
        },
        reminders: {
          type: 'array',
          maxItems: MAX_REMINDERS,
          items: REMINDER_ITEM_SCHEMA,
        },
      },
    },
    annotations: WRITE_BOT_ANNOTATIONS,
  },
];

export type McpToolCallResult = {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
};

function ok(data: unknown): McpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

function toolError(message: string): McpToolCallResult {
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
  };
}

function asObject(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new McpInputError('Los argumentos deben ser un objeto JSON');
  }
  return value as Record<string, unknown>;
}

export async function callMcpTool(
  admin: Admin,
  owner: BotOwner,
  name: string,
  rawArgs: unknown
): Promise<McpToolCallResult> {
  try {
    switch (name) {
      case 'get_overview':
        return ok(await getOverview(admin, owner, rawArgs));

      case 'list_courses':
        return ok(await listCourses(admin, owner, rawArgs));

      case 'list_reminders':
        return ok(await listReminders(admin, owner, rawArgs));

      case 'list_tasks':
        return ok(await listTasks(admin, owner, rawArgs));

      case 'get_calendar':
        return ok(await getCalendar(admin, owner, rawArgs));

      case 'list_resources':
        return ok(await listResources(admin, owner, rawArgs));

      case 'get_bot_sync_state': {
        const args = asObject(rawArgs);
        if (Object.keys(args).length > 0) {
          throw new McpInputError('get_bot_sync_state no acepta parámetros');
        }
        return ok(await readState(admin, owner, getTodayString(owner.timezone)));
      }

      case 'upsert_courses': {
        const args = asObject(rawArgs);
        if (!Array.isArray(args.courses) || args.courses.length === 0) {
          throw new McpInputError('courses debe ser una lista no vacía');
        }
        const parsed = parsePayload({ courses: args.courses });
        if (typeof parsed === 'string') return toolError(parsed);
        const result = await syncBotBatch(admin, owner, getTodayString(owner.timezone), parsed);
        return ok({ courses: result.courses });
      }

      case 'upsert_reminders': {
        const args = asObject(rawArgs);
        if (!Array.isArray(args.reminders) || args.reminders.length === 0) {
          throw new McpInputError('reminders debe ser una lista no vacía');
        }
        const parsed = parsePayload({ reminders: args.reminders });
        if (typeof parsed === 'string') return toolError(parsed);
        const result = await syncBotBatch(admin, owner, getTodayString(owner.timezone), parsed);
        return ok({ reminders: result.reminders });
      }

      case 'sync_bot_batch': {
        const args = asObject(rawArgs);
        const parsed = parsePayload({
          courses: args.courses ?? [],
          reminders: args.reminders ?? [],
        });
        if (typeof parsed === 'string') return toolError(parsed);
        const result = await syncBotBatch(admin, owner, getTodayString(owner.timezone), parsed);
        return ok(result);
      }

      default:
        return toolError(
          `Herramienta desconocida: "${name}". Este servidor solo permite leer datos de Organizer y sincronizar materias, horarios y reminders del bot.`
        );
    }
  } catch (err) {
    if (err instanceof McpInputError) {
      return toolError(err.message);
    }
    console.error(`MCP tool "${name}" error:`, err);
    return toolError('Error interno ejecutando la herramienta');
  }
}
