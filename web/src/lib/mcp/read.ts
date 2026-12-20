/* ============================================================================
   Organizer · Consultas de solo lectura para el servidor MCP

   Permite leer todo el estado del usuario (resumen, materias y horario,
   reminders, tareas, calendario/bloques y recursos) con filtros por fecha,
   materia, estado y búsqueda. Nunca modifica ni borra ninguna fila y nunca
   expone secretos (hashes de tokens o claves de push).
   ========================================================================= */

import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, ItemStatus, ResourceKind } from '@/lib/supabase/database.types';
import type { BotOwner } from '@/lib/bot/sync';
import { addDays, getDayOfWeek, getTodayString, isOccurrenceOn, type ReminderRecurrence } from '@/lib/date-utils';
import { dayRangeUtc, localDateOf, localTimeOf } from '@/lib/tz';

type Admin = SupabaseClient<Database>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LIMIT = 200;
const MAX_CALENDAR_SPAN_DAYS = 62;

const RESOURCE_KINDS: ReadonlySet<string> = new Set(['tool', 'skill', 'article', 'video', 'repo', 'other']);
const ITEM_STATUSES: ReadonlySet<string> = new Set(['inbox', 'someday', 'planned', 'done', 'dropped']);

export class McpInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpInputError';
  }
}

function asRecord(args: unknown): Record<string, unknown> {
  if (args === undefined || args === null) return {};
  if (typeof args !== 'object' || Array.isArray(args)) {
    throw new McpInputError('Los argumentos deben ser un objeto JSON');
  }
  return args as Record<string, unknown>;
}

function isRealDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function optDate(args: Record<string, unknown>, key: string): string | null {
  const v = args[key];
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !isRealDate(v)) {
    throw new McpInputError(`${key} debe ser una fecha válida AAAA-MM-DD`);
  }
  return v;
}

function optUuid(args: Record<string, unknown>, key: string): string | null {
  const v = args[key];
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !UUID_RE.test(v)) {
    throw new McpInputError(`${key} debe ser un UUID válido`);
  }
  return v.toLowerCase();
}

function optString(args: Record<string, unknown>, key: string, max = 200): string | null {
  const v = args[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new McpInputError(`${key} debe ser texto`);
  const clean = v.trim();
  return clean ? clean.slice(0, max) : null;
}

function optBool(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = args[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'boolean') throw new McpInputError(`${key} debe ser true o false`);
  return v;
}

function optInt(args: Record<string, unknown>, key: string, min: number, max: number, fallback: number): number {
  const v = args[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new McpInputError(`${key} debe ser un entero entre ${min} y ${max}`);
  }
  return v;
}

function optOwner(args: Record<string, unknown>): 'all' | 'user' | 'bot' {
  const v = args.owner;
  if (v === undefined || v === null || v === 'all') return 'all';
  if (v === 'user' || v === 'bot') return v;
  throw new McpInputError('owner debe ser "all", "user" o "bot"');
}

function ownerOf(source: string): 'bot' | 'user' {
  return source === 'bot' ? 'bot' : 'user';
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(from + 'T00:00:00Z');
  const b = Date.parse(to + 'T00:00:00Z');
  return Math.round((b - a) / 86400000);
}

function templateActiveOn(
  t: { weekday: number; active_from: string; active_until: string | null },
  dateStr: string
): boolean {
  if (t.weekday !== getDayOfWeek(dateStr)) return false;
  if (t.active_from && dateStr < t.active_from) return false;
  if (t.active_until && dateStr > t.active_until) return false;
  return true;
}

function expandDates(from: string, to: string): string[] {
  const count = daysBetween(from, to);
  const dates: string[] = [];
  for (let i = 0; i <= count; i++) {
    dates.push(addDays(from, i));
  }
  return dates;
}

function reminderOccurrencesInRange(
  occursOn: string,
  recurrence: ReminderRecurrence | null,
  from: string,
  to: string
): string[] {
  if (!recurrence) {
    return occursOn >= from && occursOn <= to ? [occursOn] : [];
  }
  const dates = expandDates(from, to);
  return dates.filter((d) => isOccurrenceOn(occursOn, recurrence, d));
}

/* ═════════════════════════════════════════════════════════════ overview ══ */

export async function getOverview(admin: Admin, owner: BotOwner, rawArgs?: unknown) {
  const args = asRecord(rawArgs);
  const today = getTodayString(owner.timezone);
  const date = optDate(args, 'date') ?? today;
  const upcomingDays = optInt(args, 'upcoming_days', 1, 60, 7);
  const upcomingEnd = addDays(date, upcomingDays);

  const [profileRes, coursesRes, templatesRes, itemsRes, remindersRes, resourcesRes, reviewsRes] = await Promise.all([
    admin
      .from('profiles')
      .select(
        'timezone, notify_morning, notify_evening, notify_weekly_dow, notify_weekly_time, notify_resources, streak_current, streak_best, grace_remaining, last_review_at'
      )
      .eq('id', owner.id)
      .maybeSingle(),
    admin
      .from('contexts')
      .select('id, name, kind, source, external_id')
      .eq('user_id', owner.id)
      .is('archived_at', null),
    admin
      .from('schedule_templates')
      .select('id, title, context_id, weekday, start_time, end_time, location, source, active_from, active_until')
      .eq('user_id', owner.id),
    admin
      .from('items')
      .select('id, title, status, due_on, context_id, reminder_id, completed_at')
      .eq('user_id', owner.id)
      .in('status', ['inbox', 'someday', 'planned', 'done']),
    admin
      .from('reminders')
      .select('id, title, occurs_on, occurs_at, date_estimated, date_label, cancelled_at, recurrence, source, external_id, context_id')
      .eq('user_id', owner.id)
      .order('occurs_on', { ascending: true }),
    admin
      .from('resources')
      .select('id, open_count')
      .eq('user_id', owner.id)
      .is('archived_at', null),
    admin
      .from('weekly_reviews')
      .select('week_start, completed_at, items_planned, items_carried, items_dropped, ideas_promoted')
      .eq('user_id', owner.id)
      .order('week_start', { ascending: false })
      .limit(4),
  ]);

  for (const res of [profileRes, coursesRes, templatesRes, itemsRes, remindersRes, resourcesRes, reviewsRes]) {
    if (res.error) throw new Error(res.error.message);
  }

  const contexts = coursesRes.data ?? [];
  const contextById = new Map(contexts.map((c) => [c.id, c]));
  const items = itemsRes.data ?? [];
  const reminders = remindersRes.data ?? [];

  const tasksByReminder = new Map<string, { total: number; done: number; open: number }>();
  for (const item of items) {
    if (!item.reminder_id) continue;
    const stats = tasksByReminder.get(item.reminder_id) ?? { total: 0, done: 0, open: 0 };
    stats.total++;
    if (item.status === 'done') stats.done++;
    else stats.open++;
    tasksByReminder.set(item.reminder_id, stats);
  }

  const todayClasses = (templatesRes.data ?? [])
    .filter((t) => templateActiveOn(t, date))
    .sort((a, b) => a.start_time.localeCompare(b.start_time))
    .map((t) => ({
      course_id: t.context_id,
      course_name: (t.context_id ? contextById.get(t.context_id)?.name : null) ?? t.title,
      course_key: t.context_id ? (contextById.get(t.context_id)?.external_id ?? null) : null,
      weekday: t.weekday,
      start: t.start_time.slice(0, 5),
      end: t.end_time.slice(0, 5),
      location: t.location,
      owner: ownerOf(t.source),
    }));

  const reminderTitleById = new Map(reminders.map((r) => [r.id, r.title]));
  const mapTask = (t: (typeof items)[number]) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    due_on: t.due_on,
    context_name: t.context_id ? (contextById.get(t.context_id)?.name ?? null) : null,
    reminder_id: t.reminder_id,
    reminder_title: t.reminder_id ? (reminderTitleById.get(t.reminder_id) ?? null) : null,
  });

  const todayTasks = items
    .filter(
      (t) =>
        t.due_on === date &&
        (t.status !== 'done' || (t.completed_at ? localDateOf(t.completed_at, owner.timezone) === date : false))
    )
    .map(mapTask);

  const overdueTasks = items
    .filter((t) => t.status !== 'done' && t.due_on !== null && t.due_on < date)
    .map(mapTask);

  const upcomingReminders = reminders
    .filter((r) => !r.cancelled_at)
    .flatMap((r) =>
      reminderOccurrencesInRange(r.occurs_on, r.recurrence, date, upcomingEnd).map((occDate) => ({
        id: r.id,
        key: r.external_id,
        owner: ownerOf(r.source),
        title: r.title,
        date: occDate,
        time: r.occurs_at?.slice(0, 5) ?? null,
        estimated: r.date_estimated ? (r.date_label ?? true) : null,
        course_name: r.context_id ? (contextById.get(r.context_id)?.name ?? null) : null,
        course_key: r.context_id ? (contextById.get(r.context_id)?.external_id ?? null) : null,
        tasks_summary: tasksByReminder.get(r.id) ?? { total: 0, done: 0, open: 0 },
      }))
    )
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '99:99').localeCompare(b.time ?? '99:99'));

  const openItems = items.filter((t) => t.status !== 'done');
  const resources = resourcesRes.data ?? [];

  return {
    date,
    today,
    timezone: owner.timezone,
    profile: profileRes.data
      ? {
          timezone: profileRes.data.timezone,
          notify_morning: profileRes.data.notify_morning?.slice(0, 5) ?? null,
          notify_evening: profileRes.data.notify_evening?.slice(0, 5) ?? null,
          notify_weekly_dow: profileRes.data.notify_weekly_dow,
          notify_weekly_time: profileRes.data.notify_weekly_time?.slice(0, 5) ?? null,
          notify_resources: profileRes.data.notify_resources,
          streak_current: profileRes.data.streak_current,
          streak_best: profileRes.data.streak_best,
          grace_remaining: profileRes.data.grace_remaining,
          last_review_at: profileRes.data.last_review_at,
        }
      : null,
    today_classes: todayClasses,
    today_tasks: todayTasks,
    overdue_tasks: overdueTasks,
    upcoming_reminders: upcomingReminders,
    counts: {
      courses: contexts.filter((c) => c.kind === 'course').length,
      inbox_tasks: openItems.filter((t) => t.status === 'inbox').length,
      open_tasks: openItems.length,
      active_upcoming_reminders: upcomingReminders.length,
      resources_total: resources.length,
      resources_unopened: resources.filter((r) => r.open_count === 0).length,
    },
    recent_weekly_reviews: reviewsRes.data ?? [],
  };
}

/* ═════════════════════════════════════════════════════════════ materias ══ */

export async function listCourses(admin: Admin, owner: BotOwner, rawArgs?: unknown) {
  const args = asRecord(rawArgs);
  const includeOther = optBool(args, 'include_other_contexts', false);
  const includeArchived = optBool(args, 'include_archived', false);
  const ownerFilter = optOwner(args);
  const weekday = args.weekday === undefined || args.weekday === null ? null : optInt(args, 'weekday', 0, 6, 0);

  let ctxQuery = admin
    .from('contexts')
    .select('id, name, kind, source, external_id, archived_at')
    .eq('user_id', owner.id)
    .order('name');
  if (!includeOther) ctxQuery = ctxQuery.eq('kind', 'course');
  if (!includeArchived) ctxQuery = ctxQuery.is('archived_at', null);

  const [ctxRes, tplRes] = await Promise.all([
    ctxQuery,
    admin
      .from('schedule_templates')
      .select('id, title, context_id, weekday, start_time, end_time, location, source, active_from, active_until')
      .eq('user_id', owner.id)
      .order('weekday')
      .order('start_time'),
  ]);
  if (ctxRes.error) throw new Error(ctxRes.error.message);
  if (tplRes.error) throw new Error(tplRes.error.message);

  const templates = tplRes.data ?? [];
  let courses = (ctxRes.data ?? [])
    .filter((c) => ownerFilter === 'all' || ownerOf(c.source) === ownerFilter)
    .map((c) => {
      const schedule = templates
        .filter((t) => t.context_id === c.id && (weekday === null || t.weekday === weekday))
        .map((t) => ({
          weekday: t.weekday,
          start: t.start_time.slice(0, 5),
          end: t.end_time.slice(0, 5),
          location: t.location,
          owner: ownerOf(t.source),
          active_from: t.active_from,
          active_until: t.active_until,
        }));
      return {
        id: c.id,
        key: c.external_id,
        name: c.name,
        kind: c.kind,
        owner: ownerOf(c.source),
        archived_at: c.archived_at,
        schedule,
      };
    });

  if (weekday !== null) {
    courses = courses.filter((c) => c.schedule.length > 0);
  }

  return {
    timezone: owner.timezone,
    total: courses.length,
    courses,
  };
}

/* ═════════════════════════════════════════════════════════════ reminders ══ */

export async function listReminders(admin: Admin, owner: BotOwner, rawArgs?: unknown) {
  const args = asRecord(rawArgs);
  const today = getTodayString(owner.timezone);
  const from = optDate(args, 'from');
  const to = optDate(args, 'to');
  if (from && to && to < from) throw new McpInputError('to no puede ser anterior a from');
  const courseIdArg = optUuid(args, 'course_id');
  const courseKey = optString(args, 'course_key');
  const ownerFilter = optOwner(args);
  const includeCancelled = optBool(args, 'include_cancelled', true);
  const includePast = optBool(args, 'include_past', false);
  const search = optString(args, 'search')?.toLowerCase() ?? null;
  const limit = optInt(args, 'limit', 1, MAX_LIMIT, 100);

  const [ctxRes, itemsRes] = await Promise.all([
    admin.from('contexts').select('id, name, external_id').eq('user_id', owner.id),
    admin.from('items').select('reminder_id, status').eq('user_id', owner.id).not('reminder_id', 'is', null),
  ]);
  if (ctxRes.error) throw new Error(ctxRes.error.message);
  if (itemsRes.error) throw new Error(itemsRes.error.message);

  const contexts = ctxRes.data ?? [];
  const contextById = new Map(contexts.map((c) => [c.id, c]));

  let resolvedCourseId = courseIdArg;
  if (courseKey) {
    const match = contexts.find((c) => c.external_id === courseKey);
    if (!match) {
      return { today, timezone: owner.timezone, total: 0, reminders: [] };
    }
    if (resolvedCourseId && resolvedCourseId !== match.id) {
      return { today, timezone: owner.timezone, total: 0, reminders: [] };
    }
    resolvedCourseId = match.id;
  }

  let query = admin
    .from('reminders')
    .select(
      'id, title, notes, context_id, occurs_on, occurs_at, notice_days, recurrence, date_estimated, date_label, cancelled_at, source, external_id, created_at'
    )
    .eq('user_id', owner.id)
    .order('occurs_on', { ascending: true });

  if (from) query = query.gte('occurs_on', from);
  else if (!includePast) query = query.gte('occurs_on', today);
  if (to) query = query.lte('occurs_on', to);
  if (resolvedCourseId) query = query.eq('context_id', resolvedCourseId);
  if (!includeCancelled) query = query.is('cancelled_at', null);

  const remRes = await query;
  if (remRes.error) throw new Error(remRes.error.message);

  const taskStats = new Map<string, { total: number; done: number; open: number }>();
  for (const item of itemsRes.data ?? []) {
    if (!item.reminder_id || item.status === 'dropped') continue;
    const stats = taskStats.get(item.reminder_id) ?? { total: 0, done: 0, open: 0 };
    stats.total++;
    if (item.status === 'done') stats.done++;
    else stats.open++;
    taskStats.set(item.reminder_id, stats);
  }

  let rows = (remRes.data ?? []).filter((r) => ownerFilter === 'all' || ownerOf(r.source) === ownerFilter);
  if (search) {
    rows = rows.filter((r) => {
      const courseName = r.context_id ? (contextById.get(r.context_id)?.name ?? '') : '';
      return (
        r.title.toLowerCase().includes(search) ||
        (r.notes?.toLowerCase().includes(search) ?? false) ||
        courseName.toLowerCase().includes(search)
      );
    });
  }

  const total = rows.length;
  const reminders = rows.slice(0, limit).map((r) => {
    const ctx = r.context_id ? contextById.get(r.context_id) : undefined;
    return {
      id: r.id,
      key: r.external_id,
      owner: ownerOf(r.source),
      title: r.title,
      date: r.occurs_on,
      time: r.occurs_at?.slice(0, 5) ?? null,
      estimated: r.date_estimated ? (r.date_label ?? true) : null,
      status: r.cancelled_at ? 'cancelled' : 'active',
      cancelled_at: r.cancelled_at,
      notes: r.notes,
      recurrence: r.recurrence,
      notice_days: r.notice_days,
      course_id: r.context_id,
      course_name: ctx?.name ?? null,
      course_key: ctx?.external_id ?? null,
      tasks_summary: taskStats.get(r.id) ?? { total: 0, done: 0, open: 0 },
    };
  });

  return { today, timezone: owner.timezone, total, reminders };
}

/* ════════════════════════════════════════════════════════════════ tareas ══ */

export async function listTasks(admin: Admin, owner: BotOwner, rawArgs?: unknown) {
  const args = asRecord(rawArgs);
  const today = getTodayString(owner.timezone);
  const statusArg = optString(args, 'status', 20) ?? 'open';
  if (statusArg !== 'open' && statusArg !== 'all' && !ITEM_STATUSES.has(statusArg)) {
    throw new McpInputError('status debe ser "open", "all", "inbox", "someday", "planned", "done" o "dropped"');
  }
  const from = optDate(args, 'from');
  const to = optDate(args, 'to');
  if (from && to && to < from) throw new McpInputError('to no puede ser anterior a from');
  const contextIdArg = optUuid(args, 'context_id');
  const courseKey = optString(args, 'course_key');
  const reminderId = optUuid(args, 'reminder_id');
  const overdueOnly = optBool(args, 'overdue_only', false);
  const unscheduledOnly = optBool(args, 'unscheduled_only', false);
  const search = optString(args, 'search')?.toLowerCase() ?? null;
  const limit = optInt(args, 'limit', 1, MAX_LIMIT, 100);

  const [ctxRes, remRes] = await Promise.all([
    admin.from('contexts').select('id, name, external_id').eq('user_id', owner.id),
    admin.from('reminders').select('id, title, occurs_on').eq('user_id', owner.id),
  ]);
  if (ctxRes.error) throw new Error(ctxRes.error.message);
  if (remRes.error) throw new Error(remRes.error.message);

  const contexts = ctxRes.data ?? [];
  const contextById = new Map(contexts.map((c) => [c.id, c]));
  const reminderById = new Map((remRes.data ?? []).map((r) => [r.id, r]));

  let resolvedContextId = contextIdArg;
  if (courseKey) {
    const match = contexts.find((c) => c.external_id === courseKey);
    if (!match) return { today, timezone: owner.timezone, total: 0, tasks: [] };
    if (resolvedContextId && resolvedContextId !== match.id) {
      return { today, timezone: owner.timezone, total: 0, tasks: [] };
    }
    resolvedContextId = match.id;
  }

  let query = admin
    .from('items')
    .select(
      'id, title, notes, status, context_id, reminder_id, estimate_min, due_on, advance_notice_days, created_at, completed_at, dropped_at'
    )
    .eq('user_id', owner.id)
    .order('due_on', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false });

  if (statusArg === 'open') query = query.in('status', ['inbox', 'someday', 'planned']);
  else if (statusArg !== 'all') query = query.eq('status', statusArg as ItemStatus);

  if (resolvedContextId) query = query.eq('context_id', resolvedContextId);
  if (reminderId) query = query.eq('reminder_id', reminderId);
  if (from) query = query.gte('due_on', from);
  if (to) query = query.lte('due_on', to);
  if (unscheduledOnly) query = query.is('due_on', null);

  const itemsRes = await query;
  if (itemsRes.error) throw new Error(itemsRes.error.message);

  let rows = itemsRes.data ?? [];
  if (overdueOnly) {
    rows = rows.filter(
      (t) => t.status !== 'done' && t.status !== 'dropped' && t.due_on !== null && t.due_on < today
    );
  }
  if (search) {
    rows = rows.filter(
      (t) =>
        t.title.toLowerCase().includes(search) ||
        (t.notes?.toLowerCase().includes(search) ?? false)
    );
  }

  const total = rows.length;
  const tasks = rows.slice(0, limit).map((t) => {
    const ctx = t.context_id ? contextById.get(t.context_id) : undefined;
    const rem = t.reminder_id ? reminderById.get(t.reminder_id) : undefined;
    const isOpen = t.status === 'inbox' || t.status === 'someday' || t.status === 'planned';
    return {
      id: t.id,
      title: t.title,
      notes: t.notes,
      status: t.status,
      due_on: t.due_on,
      overdue: Boolean(isOpen && t.due_on && t.due_on < today),
      estimate_min: t.estimate_min,
      advance_notice_days: t.advance_notice_days,
      context_id: t.context_id,
      context_name: ctx?.name ?? null,
      course_key: ctx?.external_id ?? null,
      reminder_id: t.reminder_id,
      reminder_title: rem?.title ?? null,
      reminder_date: rem?.occurs_on ?? null,
      created_at: t.created_at,
      completed_at: t.completed_at,
      dropped_at: t.dropped_at,
    };
  });

  return { today, timezone: owner.timezone, total, tasks };
}

/* ════════════════════════════════════════════════════════════ calendario ══ */

export async function getCalendar(admin: Admin, owner: BotOwner, rawArgs?: unknown) {
  const args = asRecord(rawArgs);
  const today = getTodayString(owner.timezone);
  const from = optDate(args, 'from') ?? today;
  const to = optDate(args, 'to') ?? addDays(from, 6);
  if (to < from) throw new McpInputError('to no puede ser anterior a from');
  if (daysBetween(from, to) > MAX_CALENDAR_SPAN_DAYS) {
    throw new McpInputError(`El rango máximo es de ${MAX_CALENDAR_SPAN_DAYS} días`);
  }
  const includeClasses = optBool(args, 'include_classes', true);
  const includeCancelled = optBool(args, 'include_cancelled_reminders', false);

  const rangeStartUtc = dayRangeUtc(from, owner.timezone).start;
  const rangeEndUtc = dayRangeUtc(to, owner.timezone).end;

  const [ctxRes, blocksRes, remRes, tasksRes, tplRes] = await Promise.all([
    admin.from('contexts').select('id, name, external_id').eq('user_id', owner.id),
    admin
      .from('blocks')
      .select('id, item_id, template_id, reminder_id, title, context_id, starts_at, ends_at, status, source, reminder_min')
      .eq('user_id', owner.id)
      .gte('starts_at', rangeStartUtc)
      .lt('starts_at', rangeEndUtc)
      .order('starts_at', { ascending: true }),
    admin
      .from('reminders')
      .select('id, title, notes, context_id, occurs_on, occurs_at, recurrence, date_estimated, date_label, cancelled_at, source, external_id')
      .eq('user_id', owner.id)
      .lte('occurs_on', to)
      .order('occurs_on', { ascending: true }),
    admin
      .from('items')
      .select('id, title, status, due_on, context_id, reminder_id')
      .eq('user_id', owner.id)
      .in('status', ['inbox', 'someday', 'planned', 'done'])
      .gte('due_on', from)
      .lte('due_on', to)
      .order('due_on', { ascending: true }),
    includeClasses
      ? admin
          .from('schedule_templates')
          .select('id, title, context_id, weekday, start_time, end_time, location, source, active_from, active_until')
          .eq('user_id', owner.id)
          .order('start_time', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
  ]);

  for (const res of [ctxRes, blocksRes, remRes, tasksRes, tplRes]) {
    if (res.error) throw new Error(res.error.message);
  }

  const contextById = new Map((ctxRes.data ?? []).map((c) => [c.id, c]));

  const blocks = (blocksRes.data ?? [])
    .filter((b) => includeClasses || b.source !== 'template')
    .map((b) => ({
      id: b.id,
      kind: b.template_id ? 'class' : b.reminder_id ? 'reminder' : 'task',
      title: b.title,
      date: localDateOf(b.starts_at, owner.timezone),
      start: localTimeOf(b.starts_at, owner.timezone),
      end: localTimeOf(b.ends_at, owner.timezone),
      status: b.status,
      item_id: b.item_id,
      reminder_id: b.reminder_id,
      context_name: b.context_id ? (contextById.get(b.context_id)?.name ?? null) : null,
      reminder_min: b.reminder_min,
    }));

  const reminders = (remRes.data ?? [])
    .filter((r) => includeCancelled || !r.cancelled_at)
    .flatMap((r) =>
      reminderOccurrencesInRange(r.occurs_on, r.recurrence, from, to).map((occDate) => {
        const ctx = r.context_id ? contextById.get(r.context_id) : undefined;
        return {
          id: r.id,
          key: r.external_id,
          owner: ownerOf(r.source),
          title: r.title,
          date: occDate,
          time: r.occurs_at?.slice(0, 5) ?? null,
          estimated: r.date_estimated ? (r.date_label ?? true) : null,
          status: r.cancelled_at ? 'cancelled' : 'active',
          course_name: ctx?.name ?? null,
          course_key: ctx?.external_id ?? null,
        };
      })
    )
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '99:99').localeCompare(b.time ?? '99:99'));

  const tasksDue = (tasksRes.data ?? []).map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    due_on: t.due_on,
    context_name: t.context_id ? (contextById.get(t.context_id)?.name ?? null) : null,
    reminder_id: t.reminder_id,
  }));

  const templates = tplRes.data ?? [];
  const classesByDay = includeClasses
    ? expandDates(from, to)
        .map((d) => ({
          date: d,
          weekday: getDayOfWeek(d),
          classes: templates
            .filter((t) => templateActiveOn(t, d))
            .map((t) => ({
              course_id: t.context_id,
              course_name: (t.context_id ? contextById.get(t.context_id)?.name : null) ?? t.title,
              start: t.start_time.slice(0, 5),
              end: t.end_time.slice(0, 5),
              location: t.location,
              owner: ownerOf(t.source),
            })),
        }))
        .filter((day) => day.classes.length > 0)
    : [];

  return {
    today,
    timezone: owner.timezone,
    from,
    to,
    blocks,
    reminders,
    tasks_due: tasksDue,
    classes_by_day: classesByDay,
  };
}

/* ═════════════════════════════════════════════════════════════ recursos ══ */

export async function listResources(admin: Admin, owner: BotOwner, rawArgs?: unknown) {
  const args = asRecord(rawArgs);
  const kindArg = optString(args, 'kind', 20) ?? 'all';
  if (kindArg !== 'all' && !RESOURCE_KINDS.has(kindArg)) {
    throw new McpInputError('kind debe ser "all", "tool", "skill", "article", "video", "repo" o "other"');
  }
  const tag = optString(args, 'tag', 80)?.toLowerCase() ?? null;
  const unopenedOnly = optBool(args, 'unopened_only', false);
  const includeArchived = optBool(args, 'include_archived', false);
  const search = optString(args, 'search')?.toLowerCase() ?? null;
  const limit = optInt(args, 'limit', 1, MAX_LIMIT, 100);

  let query = admin
    .from('resources')
    .select('id, title, url, kind, notes, tags, archived_at, created_at, opened_at, open_count')
    .eq('user_id', owner.id)
    .order('created_at', { ascending: false });

  if (!includeArchived) query = query.is('archived_at', null);
  if (kindArg !== 'all') query = query.eq('kind', kindArg as ResourceKind);
  if (unopenedOnly) query = query.eq('open_count', 0);

  const res = await query;
  if (res.error) throw new Error(res.error.message);

  let rows = res.data ?? [];
  if (tag) {
    rows = rows.filter((r) => (r.tags ?? []).some((t) => t.toLowerCase() === tag));
  }
  if (search) {
    rows = rows.filter(
      (r) =>
        r.title.toLowerCase().includes(search) ||
        (r.notes?.toLowerCase().includes(search) ?? false) ||
        (r.tags ?? []).some((t) => t.toLowerCase().includes(search))
    );
  }

  const total = rows.length;
  const resources = rows.slice(0, limit).map((r) => ({
    id: r.id,
    title: r.title,
    url: r.url,
    kind: r.kind,
    notes: r.notes,
    tags: r.tags ?? [],
    archived_at: r.archived_at,
    created_at: r.created_at,
    opened_at: r.opened_at,
    open_count: r.open_count,
  }));

  return { total, resources };
}
