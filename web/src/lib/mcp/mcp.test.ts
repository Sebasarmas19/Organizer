/* ============================================================================
   Organizer · Pruebas automatizadas del servidor MCP y lanzador local stdio

   Verifica por código (sin tocar la base de datos real):
   1. Autenticación con `ORGANIZER_BOT_TOKEN` (SHA-256) y rechazo 401 si falta,
      no coincide o fue revocado. Sin exponer secretos ni hashes.
   2. Protocolo MCP JSON-RPC 2.0: initialize, notifications/initialized, ping,
      tools/list, tools/call, errores estándar.
   3. Lectura completa con filtros: resumen, materias/horario, reminders,
      tareas, calendario (con recurrencias y TZ local), recursos y estado bot.
   4. Regla de propiedad: el bot NUNCA modifica ni borra materias, horarios ni
      reminders del usuario (`owner: "user"`), y avisa en `bot_events`.
   5. Regla de prohibición: NO existen herramientas para crear tareas ni borrar
      nada; ningún intento inserta en `items` ni borra registros del usuario.
   6. Idempotencia: cargar dos veces materias, horarios o reminders con la misma
      `key` no duplica filas.
   7. Puente local stdio (`web/mcp/organizer-mcp.mjs`): ejecuta el script real
      contra un servidor HTTP local temporal y valida el flujo stdio ↔ Bearer.
   ========================================================================= */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/database.types';
import { authenticateBotHeader, extractBotBearerToken } from '@/lib/bot/auth';
import { generateBotToken, hashBotToken } from '@/lib/bot/token';
import type { BotOwner } from '@/lib/bot/sync';
import { handleMcpPayload, type JsonRpcResponse } from '@/lib/mcp/protocol';
import { MCP_TOOLS } from '@/lib/mcp/tools';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OWNER: BotOwner = { id: USER_ID, timezone: 'America/Caracas' };

const USER_COURSE_ID = '22222222-2222-4222-8222-222222222222';
const USER_REMINDER_ID = '33333333-3333-4333-8333-333333333333';
const USER_LINKED_REMINDER_ID = '44444444-4444-4444-8444-444444444444';
const PROJECT_CTX_ID = '55555555-5555-4555-8555-555555555555';

type TableName = keyof Database['public']['Tables'];
type RowObj = Record<string, unknown>;

interface WriteLogEntry {
  table: TableName;
  op: 'insert' | 'update' | 'delete';
  payload?: unknown;
}

class FakeDb {
  tables: Record<TableName, RowObj[]>;
  writes: WriteLogEntry[] = [];

  constructor(seed: Partial<Record<TableName, RowObj[]>> = {}) {
    this.tables = {
      profiles: [],
      contexts: [],
      items: [],
      blocks: [],
      schedule_templates: [],
      weekly_reviews: [],
      push_subscriptions: [],
      notification_log: [],
      resources: [],
      reminders: [],
      bot_dismissed: [],
      bot_events: [],
      ...seed,
    };
  }

  asAdmin(): SupabaseClient<Database> {
    return {
      from: (table: TableName) => new FakeQuery(this, table),
    } as unknown as SupabaseClient<Database>;
  }
}

type FilterFn = (row: RowObj) => boolean;

class FakeQuery implements PromiseLike<{ data: unknown; error: { message: string; code?: string } | null; count?: number | null }> {
  private op: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private selectOpts: { count?: string; head?: boolean } = {};
  private payload: unknown = null;
  private filters: FilterFn[] = [];
  private orders: { col: string; ascending: boolean; nullsFirst?: boolean }[] = [];
  private limitCount: number | null = null;
  private mode: 'many' | 'single' | 'maybeSingle' = 'many';

  private db: FakeDb;
  private table: TableName;

  constructor(db: FakeDb, table: TableName) {
    this.db = db;
    this.table = table;
  }

  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (opts) this.selectOpts = opts;
    return this;
  }

  insert(rows: RowObj | RowObj[]) {
    this.op = 'insert';
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }

  update(patch: RowObj) {
    this.op = 'update';
    this.payload = patch;
    return this;
  }

  delete() {
    this.op = 'delete';
    return this;
  }

  private getField(row: RowObj, col: string): unknown {
    if (col.includes('->>')) {
      const [root, key] = col.split('->>');
      const obj = row[root];
      return obj && typeof obj === 'object' ? (obj as RowObj)[key] : undefined;
    }
    return row[col];
  }

  eq(col: string, val: unknown) {
    this.filters.push((r) => this.getField(r, col) === val);
    return this;
  }

  in(col: string, vals: unknown[]) {
    this.filters.push((r) => vals.includes(this.getField(r, col)));
    return this;
  }

  is(col: string, val: null | boolean) {
    this.filters.push((r) => (val === null ? this.getField(r, col) === null || this.getField(r, col) === undefined : this.getField(r, col) === val));
    return this;
  }

  not(col: string, operator: string, val: null) {
    if (operator === 'is' && val === null) {
      this.filters.push((r) => this.getField(r, col) !== null && this.getField(r, col) !== undefined);
    }
    return this;
  }

  gte(col: string, val: string | number) {
    this.filters.push((r) => {
      const v = this.getField(r, col);
      return v !== null && v !== undefined && (v as string | number) >= val;
    });
    return this;
  }

  lte(col: string, val: string | number) {
    this.filters.push((r) => {
      const v = this.getField(r, col);
      return v !== null && v !== undefined && (v as string | number) <= val;
    });
    return this;
  }

  lt(col: string, val: string | number) {
    this.filters.push((r) => {
      const v = this.getField(r, col);
      return v !== null && v !== undefined && (v as string | number) < val;
    });
    return this;
  }

  order(col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) {
    this.orders.push({ col, ascending: opts?.ascending ?? true, nullsFirst: opts?.nullsFirst });
    return this;
  }

  limit(n: number) {
    this.limitCount = n;
    return this;
  }

  single() {
    this.mode = 'single';
    return this;
  }

  maybeSingle() {
    this.mode = 'maybeSingle';
    return this;
  }

  private applyFilters(rows: RowObj[]): RowObj[] {
    return rows.filter((r) => this.filters.every((fn) => fn(r)));
  }

  private applySortAndLimit(rows: RowObj[]): RowObj[] {
    const copy = [...rows];
    if (this.orders.length > 0) {
      copy.sort((a, b) => {
        for (const o of this.orders) {
          const av = a[o.col];
          const bv = b[o.col];
          if (av === bv) continue;
          const aNull = av === null || av === undefined;
          const bNull = bv === null || bv === undefined;
          if (aNull || bNull) {
            if (o.nullsFirst === false) return aNull ? 1 : -1;
            return aNull ? -1 : 1;
          }
          const cmp = String(av).localeCompare(String(bv));
          if (cmp !== 0) return o.ascending ? cmp : -cmp;
        }
        return 0;
      });
    }
    return this.limitCount !== null ? copy.slice(0, this.limitCount) : copy;
  }

  private execute(): { data: unknown; error: { message: string; code?: string } | null; count?: number | null } {
    const rows = this.db.tables[this.table];

    if (this.op === 'insert') {
      const incoming = (this.payload as RowObj[]).map((item) => {
        const defaults: RowObj = {
          id: crypto.randomUUID(),
          created_at: '2026-12-20T12:00:00.000Z',
        };
        if (this.table === 'reminders') {
          defaults.notes = null;
          defaults.context_id = null;
          defaults.occurs_at = null;
          defaults.notice_days = null;
          defaults.recurrence = null;
          defaults.reminder_min = null;
          defaults.source = 'manual';
          defaults.external_id = null;
          defaults.date_estimated = false;
          defaults.date_label = null;
          defaults.cancelled_at = null;
        } else if (this.table === 'contexts') {
          defaults.color = null;
          defaults.archived_at = null;
          defaults.source = 'manual';
          defaults.external_id = null;
        } else if (this.table === 'schedule_templates') {
          defaults.reminder_min = null;
          defaults.location = null;
          defaults.active_until = null;
          defaults.source = 'manual';
        }
        return { ...defaults, ...item };
      });

      /* Índice único (user_id, external_id) para contexts y reminders. */
      if (this.table === 'contexts' || this.table === 'reminders') {
        for (const r of incoming) {
          if (
            r.external_id &&
            rows.some((e) => e.user_id === r.user_id && e.external_id === r.external_id)
          ) {
            return { data: null, error: { message: 'duplicate key value', code: '23505' } };
          }
        }
      }

      this.db.writes.push({ table: this.table, op: 'insert', payload: incoming });
      rows.push(...incoming);
      if (this.mode === 'single') return { data: structuredClone(incoming[0]), error: null };
      if (this.mode === 'maybeSingle') return { data: incoming[0] ? structuredClone(incoming[0]) : null, error: null };
      return { data: structuredClone(incoming), error: null };
    }

    if (this.op === 'update') {
      const patch = this.payload as RowObj;
      const matched = this.applyFilters(rows);
      this.db.writes.push({ table: this.table, op: 'update', payload: patch });
      for (const r of matched) {
        Object.assign(r, patch);
      }
      if (this.mode === 'single') {
        return matched[0]
          ? { data: structuredClone(matched[0]), error: null }
          : { data: null, error: { message: 'Row not found' } };
      }
      if (this.mode === 'maybeSingle') return { data: matched[0] ? structuredClone(matched[0]) : null, error: null };
      return { data: structuredClone(matched), error: null };
    }

    if (this.op === 'delete') {
      const matched = new Set(this.applyFilters(rows));
      this.db.writes.push({ table: this.table, op: 'delete' });
      this.db.tables[this.table] = rows.filter((r) => !matched.has(r));
      return { data: Array.from(matched).map((r) => structuredClone(r)), error: null };
    }

    /* SELECT */
    const matched = this.applySortAndLimit(this.applyFilters(rows));
    if (this.selectOpts.head && this.selectOpts.count === 'exact') {
      return { data: null, count: matched.length, error: null };
    }
    if (this.mode === 'single') {
      return matched[0]
        ? { data: structuredClone(matched[0]), error: null }
        : { data: null, error: { message: 'Row not found' } };
    }
    if (this.mode === 'maybeSingle') {
      return { data: matched[0] ? structuredClone(matched[0]) : null, error: null };
    }
    return { data: structuredClone(matched), error: null };
  }

  then<TResult1 = unknown, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown; error: { message: string; code?: string } | null; count?: number | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
  }
}

function createSeededDb(tokenHash: string) {
  return new FakeDb({
    profiles: [
      {
        id: USER_ID,
        timezone: 'America/Caracas',
        notify_morning: '08:00:00',
        notify_evening: '21:00:00',
        notify_weekly_dow: 0,
        notify_weekly_time: '19:00:00',
        notify_resources: true,
        streak_current: 5,
        streak_best: 12,
        grace_remaining: 2,
        grace_reset_at: '2026-12-01',
        capture_token_hash: 'secret-capture-hash-never-expose',
        bot_token_hash: tokenHash,
        bot_token_created_at: '2026-12-13T10:00:00Z',
        last_review_at: '2026-12-13T23:00:00Z',
        created_at: '2026-09-12T00:00:00Z',
      },
    ],
    contexts: [
      {
        id: USER_COURSE_ID,
        user_id: USER_ID,
        name: 'Sistemas Operativos',
        kind: 'course',
        color: null,
        archived_at: null,
        source: 'manual',
        external_id: null,
        created_at: '2026-09-14T00:00:00Z',
      },
      {
        id: PROJECT_CTX_ID,
        user_id: USER_ID,
        name: 'Organizer PWA',
        kind: 'project',
        color: null,
        archived_at: null,
        source: 'manual',
        external_id: null,
        created_at: '2026-09-14T00:00:00Z',
      },
    ],
    schedule_templates: [
      {
        id: '66666666-6666-4666-8666-666666666666',
        user_id: USER_ID,
        title: 'Sistemas Operativos',
        context_id: USER_COURSE_ID,
        weekday: 1, // lunes
        start_time: '08:00:00',
        end_time: '09:50:00',
        location: 'L2304',
        reminder_min: null,
        active_from: '2026-09-14',
        active_until: '2027-02-28',
        source: 'manual',
        created_at: '2026-09-14T00:00:00Z',
      },
    ],
    reminders: [
      {
        id: USER_REMINDER_ID,
        user_id: USER_ID,
        title: 'Parcial 1 · Sistemas Operativos',
        notes: 'Apunte personal de Sebastián',
        context_id: USER_COURSE_ID,
        occurs_on: '2027-01-12',
        occurs_at: '08:00:00',
        notice_days: 3,
        recurrence: null,
        reminder_min: null,
        source: 'manual',
        external_id: null,
        date_estimated: false,
        date_label: null,
        cancelled_at: null,
        created_at: '2026-10-01T00:00:00Z',
      },
      {
        id: USER_LINKED_REMINDER_ID,
        user_id: USER_ID,
        title: 'Defensa Final (hecha a mano)',
        notes: 'No tocar mis notas',
        context_id: USER_COURSE_ID,
        occurs_on: '2027-01-25',
        occurs_at: '10:00:00',
        notice_days: 5,
        recurrence: null,
        reminder_min: null,
        source: 'manual',
        external_id: 'm7:assignment:user-owned-1',
        date_estimated: false,
        date_label: null,
        cancelled_at: null,
        created_at: '2026-10-02T00:00:00Z',
      },
    ],
    items: [
      {
        id: '77777777-7777-4777-8777-777777777777',
        user_id: USER_ID,
        title: 'Repasar hilos y semáforos',
        notes: 'Capítulos 4 y 5',
        status: 'planned',
        context_id: USER_COURSE_ID,
        reminder_id: USER_REMINDER_ID,
        estimate_min: 60,
        due_on: '2027-01-10',
        advance_notice_days: null,
        created_at: '2026-12-10T10:00:00Z',
        completed_at: null,
        dropped_at: null,
      },
      {
        id: '88888888-8888-4888-8888-888888888888',
        user_id: USER_ID,
        title: 'Comprar cuadernos',
        notes: null,
        status: 'inbox',
        context_id: null,
        reminder_id: null,
        estimate_min: null,
        due_on: null,
        advance_notice_days: null,
        created_at: '2026-12-15T10:00:00Z',
        completed_at: null,
        dropped_at: null,
      },
      {
        id: '99999999-9999-4999-8999-999999999999',
        user_id: USER_ID,
        title: 'Tarea atrasada de ejemplo',
        notes: null,
        status: 'planned',
        context_id: PROJECT_CTX_ID,
        reminder_id: null,
        estimate_min: 30,
        due_on: '2026-01-01',
        advance_notice_days: null,
        created_at: '2025-12-30T10:00:00Z',
        completed_at: null,
        dropped_at: null,
      },
    ],
    blocks: [
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        user_id: USER_ID,
        item_id: '77777777-7777-4777-8777-777777777777',
        template_id: null,
        reminder_id: null,
        title: 'Repasar hilos y semáforos',
        context_id: USER_COURSE_ID,
        starts_at: '2027-01-10T19:00:00.000Z', // 15:00 America/Caracas
        ends_at: '2027-01-10T20:00:00.000Z',   // 16:00 America/Caracas
        status: 'pending',
        source: 'manual',
        reminder_min: 15,
        created_at: '2026-12-10T10:00:00Z',
      },
    ],
    resources: [
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        user_id: USER_ID,
        title: 'Model Context Protocol Spec',
        url: 'https://modelcontextprotocol.io',
        kind: 'article',
        notes: 'Especificación oficial de MCP',
        tags: ['mcp', 'ai'],
        archived_at: null,
        created_at: '2026-12-18T12:00:00Z',
        opened_at: null,
        open_count: 0,
        last_suggested_at: null,
      },
    ],
    weekly_reviews: [
      {
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        user_id: USER_ID,
        week_start: '2026-12-14',
        completed_at: '2026-12-13T23:00:00Z',
        items_planned: 6,
        items_carried: 1,
        items_dropped: 0,
        ideas_promoted: 1,
      },
    ],
    bot_dismissed: [
      {
        user_id: USER_ID,
        external_id: 'm7:assignment:dismissed-by-user',
        dismissed_at: '2026-12-15T12:00:00Z',
      },
    ],
  });
}

async function rpcCall(db: FakeDb, method: string, params?: unknown, id: number | string = 1) {
  const res = await handleMcpPayload(
    { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) },
    { admin: db.asAdmin(), owner: OWNER }
  );
  assert.ok(res && !Array.isArray(res), 'se esperaba una respuesta JSON-RPC individual');
  return res as JsonRpcResponse;
}

async function callTool(db: FakeDb, name: string, args: Record<string, unknown> = {}) {
  const res = await rpcCall(db, 'tools/call', { name, arguments: args });
  assert.ok('result' in res, `JSON-RPC devolvió error: ${JSON.stringify(res)}`);
  const toolRes = res.result as { content: { type: string; text: string }[]; isError?: boolean };
  return {
    isError: Boolean(toolRes.isError),
    text: toolRes.content[0]?.text ?? '',
    json: toolRes.isError ? null : JSON.parse(toolRes.content[0].text),
  };
}

/* ═══════════════════════════════════════════════════ 1 · autenticación ══ */

test('autenticación: valida token con prefijo orgbot_ y rechaza faltante, inválido o revocado', async () => {
  const token = generateBotToken();
  const db = createSeededDb(hashBotToken(token));

  assert.equal(extractBotBearerToken(null), null);
  assert.equal(extractBotBearerToken('Bearer wrong_prefix_1234567890123456789012345678901234'), null);
  assert.equal(extractBotBearerToken(`Bearer ${token}`), token);

  const okOwner = await authenticateBotHeader(db.asAdmin(), `Bearer ${token}`);
  assert.deepEqual(okOwner, OWNER);

  const wrongOwner = await authenticateBotHeader(db.asAdmin(), `Bearer ${generateBotToken()}`);
  assert.equal(wrongOwner, null);

  /* Revocar token en perfil → deja de funcionar de inmediato */
  db.tables.profiles[0].bot_token_hash = null;
  const revoked = await authenticateBotHeader(db.asAdmin(), `Bearer ${token}`);
  assert.equal(revoked, null);
});

/* ═══════════════════════════════════════════════════ 2 · protocolo MCP ══ */

test('protocolo MCP: initialize, notificación sin respuesta, ping, tools/list y errores estándar', async () => {
  const db = createSeededDb(hashBotToken(generateBotToken()));

  const init = await rpcCall(db, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.ok('result' in init);
  const initRes = init.result as { protocolVersion: string; serverInfo: { name: string }; capabilities: { tools: unknown } };
  assert.equal(initRes.protocolVersion, '2025-03-26');
  assert.equal(initRes.serverInfo.name, 'organizer');
  assert.ok(initRes.capabilities.tools);

  const notif = await handleMcpPayload({ jsonrpc: '2.0', method: 'notifications/initialized' }, { admin: db.asAdmin(), owner: OWNER });
  assert.equal(notif, null);

  const ping = await rpcCall(db, 'ping');
  assert.ok('result' in ping);

  const list = await rpcCall(db, 'tools/list');
  assert.ok('result' in list);
  const tools = (list.result as { tools: typeof MCP_TOOLS }).tools;
  const names = tools.map((t) => t.name);

  /* Regla estructural: NO se expone ninguna herramienta para crear tareas ni para borrar nada. */
  for (const name of names) {
    assert.doesNotMatch(name, /delete|remove|drop|create_task|upsert_task|update_task/i);
  }
  assert.ok(names.includes('get_overview'));
  assert.ok(names.includes('list_courses'));
  assert.ok(names.includes('list_reminders'));
  assert.ok(names.includes('list_tasks'));
  assert.ok(names.includes('get_calendar'));
  assert.ok(names.includes('list_resources'));
  assert.ok(names.includes('get_bot_sync_state'));
  assert.ok(names.includes('upsert_courses'));
  assert.ok(names.includes('upsert_reminders'));
  assert.ok(names.includes('sync_bot_batch'));

  const unknownMethod = await rpcCall(db, 'no/such_method');
  assert.ok('error' in unknownMethod);
  assert.equal(unknownMethod.error.code, -32601);
});

/* ═══════════════════════════════════════════ 3 · lectura completa segura ══ */

test('lectura completa: lee overview, materias, reminders, tareas, calendario y recursos sin exponer secretos', async () => {
  const db = createSeededDb(hashBotToken(generateBotToken()));

  const overview = await callTool(db, 'get_overview', { date: '2027-01-11', upcoming_days: 14 });
  assert.equal(overview.isError, false);
  assert.equal(overview.json.today_classes.length, 1); // 2027-01-11 es lunes
  assert.equal(overview.json.today_classes[0].course_name, 'Sistemas Operativos');
  assert.equal(overview.json.upcoming_reminders.length, 2);
  /* Nunca expone hashes de tokens en profile */
  assert.equal(overview.text.includes('secret-capture-hash'), false);
  assert.equal(overview.json.profile.bot_token_hash, undefined);
  assert.equal(overview.json.profile.capture_token_hash, undefined);

  const coursesOnly = await callTool(db, 'list_courses', {});
  assert.equal(coursesOnly.json.total, 1);
  const allContexts = await callTool(db, 'list_courses', { include_other_contexts: true });
  assert.equal(allContexts.json.total, 2);

  const reminders = await callTool(db, 'list_reminders', { from: '2027-01-01', to: '2027-01-31' });
  assert.equal(reminders.json.total, 2);
  assert.equal(reminders.json.reminders[0].tasks_summary.open, 1);

  const overdueTasks = await callTool(db, 'list_tasks', { overdue_only: true });
  assert.equal(overdueTasks.json.total, 1);
  assert.equal(overdueTasks.json.tasks[0].title, 'Tarea atrasada de ejemplo');

  const unscheduled = await callTool(db, 'list_tasks', { unscheduled_only: true });
  assert.equal(unscheduled.json.total, 1);
  assert.equal(unscheduled.json.tasks[0].title, 'Comprar cuadernos');

  const cal = await callTool(db, 'get_calendar', { from: '2027-01-10', to: '2027-01-12' });
  assert.equal(cal.isError, false);
  assert.equal(cal.json.blocks.length, 1);
  assert.equal(cal.json.blocks[0].date, '2027-01-10');
  assert.equal(cal.json.blocks[0].start, '15:00'); // UTC-4 America/Caracas
  assert.equal(cal.json.blocks[0].end, '16:00');
  assert.equal(cal.json.reminders.length, 1);
  assert.equal(cal.json.classes_by_day.length, 1); // lunes 2027-01-11

  const resources = await callTool(db, 'list_resources', { kind: 'article', tag: 'mcp', unopened_only: true });
  assert.equal(resources.json.total, 1);
  assert.equal(resources.json.resources[0].title, 'Model Context Protocol Spec');

  const syncState = await callTool(db, 'get_bot_sync_state', {});
  assert.equal(syncState.isError, false);
  assert.deepEqual(syncState.json.dismissed, ['m7:assignment:dismissed-by-user']);

  /* Ninguna herramienta de lectura realizó escrituras */
  assert.equal(db.writes.length, 0);
});

/* ══════════════════════════════════════ 4 · no se puede tocar lo del usuario ══ */

test('regla de propiedad: el bot NUNCA modifica ni borra materias, horarios ni reminders de Sebastián (owner: user)', async () => {
  const db = createSeededDb(hashBotToken(generateBotToken()));

  /* 1. Intentar cargar una materia cuando hay una del usuario sin enlazar → needs_link, no crea nada */
  const beforeCourses = db.tables.contexts.length;
  const needsLink = await callTool(db, 'upsert_courses', {
    courses: [{ key: 'm7:course:so', name: 'SO Renombrado Por Bot' }],
  });
  assert.equal(needsLink.isError, false);
  assert.equal(needsLink.json.courses[0].result, 'needs_link');
  assert.equal(db.tables.contexts.length, beforeCourses);

  /* 2. Enlazar la materia del usuario con link_to + horario distinto → conserva nombre y horario del usuario */
  const linked = await callTool(db, 'upsert_courses', {
    courses: [
      {
        key: 'm7:course:so',
        name: 'SO Renombrado Por Bot',
        link_to: USER_COURSE_ID,
        schedule: [{ weekday: 2, start: '14:00', end: '16:00', location: 'A1' }],
      },
    ],
  });
  assert.equal(linked.json.courses[0].result, 'linked');
  assert.equal(linked.json.courses[0].owner, 'user');
  assert.equal(linked.json.courses[0].schedule, 'kept_yours');
  assert.equal(linked.json.courses[0].schedule_differs, true);

  const userCourse = db.tables.contexts.find((c) => c.id === USER_COURSE_ID)!;
  assert.equal(userCourse.name, 'Sistemas Operativos'); // nombre intacto
  assert.equal(userCourse.source, 'manual'); // sigue siendo del usuario
  assert.equal(db.tables.schedule_templates.length, 1); // horario intacto
  assert.equal(db.tables.schedule_templates[0].weekday, 1);
  assert.ok(db.tables.bot_events.some((e) => e.kind === 'schedule_differs'));

  /* 3. Intentar cambiar fecha, título y cancelar un reminder del usuario ya enlazado → kept_yours, fila intacta */
  const tryEditUserRem = await callTool(db, 'upsert_reminders', {
    reminders: [
      {
        key: 'm7:assignment:user-owned-1',
        course_key: 'm7:course:so',
        title: 'Título pisado por bot',
        date: '2027-01-30',
        time: '14:00',
        status: 'cancelled',
      },
    ],
  });
  assert.equal(tryEditUserRem.isError, false);
  assert.equal(tryEditUserRem.json.reminders[0].result, 'kept_yours');
  assert.equal(tryEditUserRem.json.reminders[0].owner, 'user');
  assert.ok(tryEditUserRem.json.reminders[0].differences.date);
  assert.ok(tryEditUserRem.json.reminders[0].differences.status);

  const userRem = db.tables.reminders.find((r) => r.id === USER_LINKED_REMINDER_ID)!;
  assert.equal(userRem.title, 'Defensa Final (hecha a mano)');
  assert.equal(userRem.occurs_on, '2027-01-25');
  assert.equal(userRem.notes, 'No tocar mis notas');
  assert.equal(userRem.cancelled_at, null);
  assert.equal(userRem.source, 'manual');
  assert.ok(db.tables.bot_events.some((e) => e.kind === 'external_moved'));
  assert.ok(db.tables.bot_events.some((e) => e.kind === 'external_cancelled'));

  /* 4. Reminder parecido a uno del usuario sin enlazar (±14 días) → needs_link, no crea nada */
  const remCountBefore = db.tables.reminders.length;
  const nearUser = await callTool(db, 'upsert_reminders', {
    reminders: [
      {
        key: 'm7:assignment:near-parcial-1',
        course_key: 'm7:course:so',
        title: 'Parcial 1 SO',
        date: '2027-01-14',
      },
    ],
  });
  assert.equal(nearUser.json.reminders[0].result, 'needs_link');
  assert.equal(db.tables.reminders.length, remCountBefore);
});

/* ═══════════════════════════ 5 · no se pueden crear tareas ni borrar nada ══ */

test('regla de restricciones: no puede crear tareas, no puede borrar, ni recrear dismissed', async () => {
  const db = createSeededDb(hashBotToken(generateBotToken()));
  const itemsBefore = structuredClone(db.tables.items);

  /* Llamar herramientas prohibidas o inexistentes → isError y 0 escrituras */
  for (const forbidden of ['create_task', 'delete_reminder', 'delete_course', 'delete_task']) {
    const res = await callTool(db, forbidden, { title: 'Intento prohibido', id: USER_REMINDER_ID });
    assert.equal(res.isError, true);
  }
  assert.equal(db.writes.length, 0);

  /* Intentar colar tareas/notas libres/source dentro de sync_bot_batch */
  const batch = await callTool(db, 'sync_bot_batch', {
    courses: [
      {
        key: 'm7:course:calculo',
        name: 'Cálculo III',
        create: true,
        schedule: [{ weekday: 3, start: '10:00', end: '11:50', location: 'B201' }],
        active_from: '2027-01-04',
        active_until: '2027-01-25',
      },
    ],
    reminders: [
      {
        key: 'm7:assignment:calc-p1',
        course_key: 'm7:course:calculo',
        title: 'Parcial 1 · Cálculo III (20%)',
        date: '2027-01-20',
        time: '10:00',
        weight_pct: 20,
        points: 4,
        mode: 'individual',
        details: 'Integrales múltiples',
        notes: 'INYECCIÓN DE NOTAS LIBRES',
        source: 'manual',
      },
      {
        key: 'm7:assignment:dismissed-by-user',
        course_key: 'm7:course:calculo',
        title: 'Evaluación borrada por Sebastián',
        date: '2027-01-22',
      },
    ],
    tasks: [{ title: 'Tarea que el bot intenta colar' }],
  });

  assert.equal(batch.isError, false);
  assert.equal(batch.json.courses[0].result, 'created');
  assert.equal(batch.json.reminders[0].result, 'created');
  assert.equal(batch.json.reminders[1].result, 'dismissed');

  /* La tabla items NO recibió ninguna escritura */
  assert.deepEqual(db.tables.items, itemsBefore);
  assert.equal(db.writes.some((w) => w.table === 'items'), false);

  /* El reminder creado es del bot y sus notas las armó el servidor (sin texto inyectado) */
  const createdRem = db.tables.reminders.find((r) => r.external_id === 'm7:assignment:calc-p1')!;
  assert.equal(createdRem.source, 'bot');
  assert.equal(String(createdRem.notes).includes('INYECCIÓN'), false);
  assert.match(String(createdRem.notes), /Vale 20%/);

  /* Cancelar un reminder del bot marca cancelled_at y NO borra la fila */
  const cancelled = await callTool(db, 'upsert_reminders', {
    reminders: [
      {
        key: 'm7:assignment:calc-p1',
        course_key: 'm7:course:calculo',
        title: 'Parcial 1 · Cálculo III (20%)',
        date: '2027-01-20',
        time: '10:00',
        status: 'cancelled',
      },
    ],
  });
  assert.equal(cancelled.json.reminders[0].result, 'updated');
  const stillThere = db.tables.reminders.find((r) => r.external_id === 'm7:assignment:calc-p1');
  assert.ok(stillThere);
  assert.ok(stillThere.cancelled_at);
  assert.equal(db.writes.some((w) => w.table === 'reminders' && w.op === 'delete'), false);
});

/* ══════════════════════════════════ 6 · idempotencia (no duplica al repetir) ══ */

test('idempotencia: cargar dos veces las mismas materias, horario y reminders no duplica', async () => {
  const db = createSeededDb(hashBotToken(generateBotToken()));

  const payload = {
    courses: [
      {
        key: 'm7:course:redes',
        name: 'Redes de Computadores',
        create: true,
        schedule: [
          { weekday: 2, start: '08:00', end: '09:50', location: 'L102' },
          { weekday: 4, start: '08:00', end: '09:50', location: 'L102' },
        ],
        active_from: '2027-01-05',
        active_until: '2027-01-19',
      },
    ],
    reminders: [
      {
        key: 'm7:assignment:redes-lab1',
        course_key: 'm7:course:redes',
        title: 'Laboratorio 1 · Redes (10%)',
        date: '2027-01-18',
        time: '14:00',
        weight_pct: 10,
      },
    ],
  };

  const first = await callTool(db, 'sync_bot_batch', payload);
  assert.equal(first.isError, false);
  assert.equal(first.json.courses[0].result, 'created');
  assert.equal(first.json.courses[0].schedule, 'created');
  assert.equal(first.json.reminders[0].result, 'created');

  const coursesAfterFirst = db.tables.contexts.length;
  const templatesAfterFirst = db.tables.schedule_templates.length;
  const remindersAfterFirst = db.tables.reminders.length;
  const blocksAfterFirst = db.tables.blocks.length;

  const second = await callTool(db, 'sync_bot_batch', payload);
  assert.equal(second.isError, false);
  assert.equal(second.json.courses[0].result, 'unchanged');
  assert.equal(second.json.courses[0].schedule, 'unchanged');
  assert.equal(second.json.reminders[0].result, 'unchanged');

  assert.equal(db.tables.contexts.length, coursesAfterFirst);
  assert.equal(db.tables.schedule_templates.length, templatesAfterFirst);
  assert.equal(db.tables.reminders.length, remindersAfterFirst);
  assert.equal(db.tables.blocks.length, blocksAfterFirst);
});

/* ═══════════════════════════ 7 · puente local stdio (organizer-mcp.mjs) ══ */

test('lanzador stdio: lee ORGANIZER_BOT_TOKEN, reenvía Bearer al servidor y nunca filtra el token', async () => {
  const token = generateBotToken();
  const db = createSeededDb(hashBotToken(token));
  let seenAuthHeader = '';

  const server = http.createServer(async (req, res) => {
    seenAuthHeader = String(req.headers.authorization ?? '');
    const owner = await authenticateBotHeader(db.asAdmin(), seenAuthHeader);
    if (!owner) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Token inválido' }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const reply = await handleMcpPayload(body, { admin: db.asAdmin(), owner });
    if (reply === null) {
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const url = `http://127.0.0.1:${addr.port}/api/mcp`;

  const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../mcp/organizer-mcp.mjs');

  try {
    /* Caso A: flujo completo initialize → notifications/initialized → tools/list → tools/call */
    const child = spawn(process.execPath, [scriptPath, '--url', url], {
      env: { ...process.env, ORGANIZER_BOT_TOKEN: token },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_courses', arguments: {} } }) + '\n');
    child.stdin.end();

    const exitCode = await new Promise<number | null>((resolve) => child.on('close', resolve));
    assert.equal(exitCode, 0, `stderr inesperado: ${stderr}`);
    assert.equal(seenAuthHeader, `Bearer ${token}`);
    assert.equal(stdout.includes(token), false, 'el token nunca debe salir por stdout');
    assert.equal(stderr.includes(token), false, 'el token nunca debe salir por stderr');

    const lines = stdout.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 3); // 3 respuestas (la notificación 202 no emite salida)
    assert.equal(lines[0].id, 1);
    assert.equal(lines[0].result.serverInfo.name, 'organizer');
    assert.equal(lines[1].id, 2);
    assert.equal(lines[1].result.tools.length, MCP_TOOLS.length);
    assert.equal(lines[2].id, 3);
    const coursesPayload = JSON.parse(lines[2].result.content[0].text);
    assert.equal(coursesPayload.courses[0].name, 'Sistemas Operativos');

    /* Caso B: sin ORGANIZER_BOT_TOKEN falla al arrancar con mensaje claro en stderr */
    const envWithoutToken = { ...process.env };
    delete envWithoutToken.ORGANIZER_BOT_TOKEN;
    const missingChild = spawn(process.execPath, [scriptPath, '--url', url], {
      env: envWithoutToken,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let missingStderr = '';
    missingChild.stderr.on('data', (d) => { missingStderr += d.toString('utf8'); });
    const missingCode = await new Promise<number | null>((resolve) => missingChild.on('close', resolve));
    assert.equal(missingCode, 1);
    assert.match(missingStderr, /ORGANIZER_BOT_TOKEN/);

    /* Caso C: rechaza URL remota por HTTP sin cifrar */
    const insecureChild = spawn(process.execPath, [scriptPath, '--url', 'http://example.com/api/mcp'], {
      env: { ...process.env, ORGANIZER_BOT_TOKEN: token },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let insecureStderr = '';
    insecureChild.stderr.on('data', (d) => { insecureStderr += d.toString('utf8'); });
    const insecureCode = await new Promise<number | null>((resolve) => insecureChild.on('close', resolve));
    assert.equal(insecureCode, 1);
    assert.match(insecureStderr, /HTTPS/);

    /* Caso D: token inválido/revocado (401) devuelve error JSON-RPC -32001 sin filtrar el token */
    const wrongToken = generateBotToken();
    const unauthChild = spawn(process.execPath, [scriptPath, '--url', url], {
      env: { ...process.env, ORGANIZER_BOT_TOKEN: wrongToken },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let unauthStdout = '';
    let unauthStderr = '';
    unauthChild.stdout.on('data', (d) => { unauthStdout += d.toString('utf8'); });
    unauthChild.stderr.on('data', (d) => { unauthStderr += d.toString('utf8'); });
    unauthChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }) + '\n');
    unauthChild.stdin.end();
    const unauthCode = await new Promise<number | null>((resolve) => unauthChild.on('close', resolve));
    assert.equal(unauthCode, 0);
    assert.equal(unauthStdout.includes(wrongToken), false);
    assert.equal(unauthStderr.includes(wrongToken), false);
    const unauthRpc = JSON.parse(unauthStdout.trim());
    assert.equal(unauthRpc.id, 9);
    assert.equal(unauthRpc.error.code, -32001);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
