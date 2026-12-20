/* ============================================================================
   Organizer · Lo que hace la entrada del bot con lo que recibe

   Las reglas del encargo (docs/09-bot-academico.md), puestas donde no
   dependen de que el bot se porte bien:

   · Lo del usuario es intocable. Solo se escribe en filas con
     `source = 'bot'`. Una fila del usuario se puede ENLAZAR (se le pone
     `external_id`, invisible, para no duplicarla) pero nunca se le cambia
     nada que se vea. Si Módulo 7 dice otra cosa, se cuenta en una
     notificación (`bot_events`) y el usuario decide.
   · Si el usuario edita un reminder del bot, pasa a ser suyo
     (`updateReminder` lo marca `manual`) y desde ahí aplica lo anterior.
   · Si el usuario lo borra, el trigger lo apunta en `bot_dismissed` y el bot
     no lo vuelve a crear.
   · El bot no crea tareas: aquí no hay ni un insert en `items`.
   · Cancelar no borra: marca `cancelled_at`. Sale de los avisos y queda a la
     vista como "Cancelada", con las tareas que tuviera colgadas intactas.
   · Sin duplicados: la clave estable (`external_id`) es única por usuario.
     Crear algo nuevo cuando ya hay uno del usuario que se le parece exige que
     el bot diga cuál es (`link_to`) o que confirme que es otro (`create`).
   · Sin spam: cada cambio es una fila en `bot_events`; el despachador los
     cuenta juntos en UNA notificación, mañana o noche.
   ========================================================================= */

import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { BotEventKind, Database } from '@/lib/supabase/database.types';
import { materializeScheduleTemplates } from '@/lib/calendar';
import { addDays } from '@/lib/date-utils';
import { dayRangeUtc, timeToMinutes, zonedIso } from '@/lib/tz';
import { composeNotes, scheduleSignature, type CourseIn, type ParsedPayload, type ReminderIn } from './contract';

type Admin = SupabaseClient<Database>;

export type BotOwner = { id: string; timezone: string };

/** Cuántos días alrededor de la fecha se buscan reminders tuyos parecidos. */
const CANDIDATE_WINDOW_DAYS = 14;
/** Un semestre, si el bot no dice cuándo termina el horario. */
const DEFAULT_SCHEDULE_DAYS = 150;

export type Candidate = { id: string; title: string; date?: string; time?: string | null; course?: string | null };

export type CourseResult = {
  key: string;
  result: 'created' | 'updated' | 'unchanged' | 'linked' | 'needs_link' | 'error';
  id?: string;
  owner?: 'bot' | 'user';
  schedule?: 'created' | 'updated' | 'unchanged' | 'kept_yours' | 'not_sent';
  schedule_differs?: boolean;
  candidates?: Candidate[];
  error?: string;
};

export type ReminderResult = {
  key: string;
  result:
    | 'created'
    | 'updated'
    | 'unchanged'
    | 'linked'
    | 'kept_yours'
    | 'needs_link'
    | 'dismissed'
    | 'skipped'
    | 'error';
  id?: string;
  owner?: 'bot' | 'user';
  /** En `kept_yours`: lo que Módulo 7 dice distinto de lo que tiene el usuario. */
  differences?: Record<string, { yours: unknown; module7: unknown }>;
  candidates?: Candidate[];
  error?: string;
};

/* ═════════════════════════════════════════════════════════════ materias ══ */

async function courseCandidates(admin: Admin, owner: BotOwner): Promise<Candidate[]> {
  const { data } = await admin
    .from('contexts')
    .select('id, name')
    .eq('user_id', owner.id)
    .eq('kind', 'course')
    .is('archived_at', null)
    .is('external_id', null)
    .order('name');
  return (data ?? []).map((c) => ({ id: c.id, title: c.name }));
}

async function syncSchedule(
  admin: Admin,
  owner: BotOwner,
  today: string,
  contextId: string,
  title: string,
  course: CourseIn
): Promise<Pick<CourseResult, 'schedule' | 'schedule_differs'>> {
  if (!course.schedule) return { schedule: 'not_sent' };

  const { data: existing, error } = await admin
    .from('schedule_templates')
    .select('id, weekday, start_time, end_time, source')
    .eq('user_id', owner.id)
    .eq('context_id', contextId);
  if (error) throw new Error(error.message);

  const wanted = scheduleSignature(course.schedule);
  const mine = (existing ?? []).filter((t) => t.source === 'manual');

  /* Decisión #89: el horario del usuario no se toca. Si no coincide, se cuenta. */
  if (mine.length > 0) {
    const differs = scheduleSignature(mine.map((t) => ({ weekday: t.weekday, start: t.start_time, end: t.end_time }))) !== wanted;
    if (differs) {
      await recordEventOnce(admin, owner.id, null, 'schedule_differs', { course: title, schedule: wanted });
    }
    return { schedule: 'kept_yours', schedule_differs: differs };
  }

  const botRows = existing ?? [];
  const current = scheduleSignature(botRows.map((t) => ({ weekday: t.weekday, start: t.start_time, end: t.end_time })));
  if (botRows.length > 0 && current === wanted) return { schedule: 'unchanged' };

  const activeFrom = course.activeFrom ?? today;
  const activeUntil = course.activeUntil ?? addDays(activeFrom, DEFAULT_SCHEDULE_DAYS);

  if (botRows.length > 0) {
    const ids = botRows.map((t) => t.id);
    /* Las clases futuras de las plantillas viejas se van; las pasadas son historia. */
    await admin
      .from('blocks')
      .delete()
      .eq('user_id', owner.id)
      .in('template_id', ids)
      .gte('starts_at', dayRangeUtc(today, owner.timezone).start);
    const { error: delErr } = await admin.from('schedule_templates').delete().in('id', ids).eq('source', 'bot');
    if (delErr) throw new Error(delErr.message);
  }

  const { error: insErr } = await admin.from('schedule_templates').insert(
    course.schedule.map((row) => ({
      user_id: owner.id,
      title,
      context_id: contextId,
      weekday: row.weekday,
      start_time: row.start + ':00',
      end_time: row.end + ':00',
      location: row.location,
      active_from: activeFrom,
      active_until: activeUntil,
      source: 'bot' as const,
    }))
  );
  if (insErr) throw new Error(insErr.message);

  const from = activeFrom > today ? activeFrom : today;
  if (activeUntil >= from) {
    await materializeScheduleTemplates(admin, owner.id, from, activeUntil, owner.timezone);
  }
  return { schedule: botRows.length > 0 ? 'updated' : 'created' };
}

export async function syncCourse(admin: Admin, owner: BotOwner, today: string, course: CourseIn): Promise<CourseResult> {
  const { data: found, error } = await admin
    .from('contexts')
    .select('id, name, source, external_id, archived_at')
    .eq('user_id', owner.id)
    .eq('external_id', course.key)
    .maybeSingle();
  if (error) throw new Error(error.message);

  let contextId: string;
  let name: string;
  let result: CourseResult['result'];
  let owned: 'bot' | 'user';

  if (found) {
    contextId = found.id;
    owned = found.source === 'bot' ? 'bot' : 'user';
    if (found.source === 'bot' && found.name !== course.name) {
      const { error: upErr } = await admin.from('contexts').update({ name: course.name }).eq('id', found.id).eq('source', 'bot');
      if (upErr) throw new Error(upErr.message);
      await admin.from('schedule_templates').update({ title: course.name }).eq('context_id', found.id).eq('source', 'bot');
      name = course.name;
      result = 'updated';
    } else {
      name = found.name;
      result = 'unchanged';
    }
  } else if (course.linkTo) {
    const { data: target } = await admin
      .from('contexts')
      .select('id, name, external_id')
      .eq('user_id', owner.id)
      .eq('id', course.linkTo)
      .maybeSingle();
    if (!target) return { key: course.key, result: 'error', error: 'link_to no es una materia tuya' };
    if (target.external_id) return { key: course.key, result: 'error', error: 'esa materia ya está enlazada a ' + target.external_id };
    const { error: linkErr } = await admin.from('contexts').update({ external_id: course.key }).eq('id', target.id).is('external_id', null);
    if (linkErr) throw new Error(linkErr.message);
    contextId = target.id;
    name = target.name;
    result = 'linked';
    owned = 'user';
  } else {
    const candidates = await courseCandidates(admin, owner);
    if (candidates.length > 0 && !course.create) {
      return { key: course.key, result: 'needs_link', candidates };
    }
    const { data: created, error: insErr } = await admin
      .from('contexts')
      .insert({ user_id: owner.id, name: course.name, kind: 'course', source: 'bot', external_id: course.key })
      .select('id')
      .single();
    if (insErr || !created) throw new Error(insErr?.message ?? 'no se pudo crear la materia');
    contextId = created.id;
    name = course.name;
    result = 'created';
    owned = 'bot';
  }

  const schedule = await syncSchedule(admin, owner, today, contextId, name, course);
  return { key: course.key, result, id: contextId, owner: owned, ...schedule };
}

/* ═════════════════════════════════════════════════════════════ reminders ══ */

type ReminderRow = Database['public']['Tables']['reminders']['Row'];

/** Lo que se ve del reminder. Comparar esto decide si hubo cambio. */
function visible(r: { title: string; occurs_on: string; occurs_at: string | null; date_estimated: boolean; date_label: string | null; notes: string | null; context_id: string | null; cancelled: boolean }) {
  return JSON.stringify([r.title, r.occurs_on, r.occurs_at?.slice(0, 5) ?? null, r.date_estimated, r.date_label, r.notes, r.context_id, r.cancelled]);
}

function when(date: string, time: string | null, estimated: boolean) {
  return { date, time: time ? time.slice(0, 5) : null, estimated };
}

/** JSON con las claves ordenadas: `jsonb` no conserva el orden en que se escribieron. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return '{' + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
  }
  return JSON.stringify(value ?? null);
}

/**
 * Un evento por cambio, sin repetir: si ya se contó este mismo cambio (mismo
 * tipo y mismo detalle) para este reminder, no se vuelve a contar. Así el bot
 * puede mandar lo mismo cada hora sin que el usuario reciba nada nuevo.
 */
async function recordEventOnce(
  admin: Admin,
  userId: string,
  reminderId: string | null,
  kind: BotEventKind,
  detail: Record<string, unknown>
): Promise<void> {
  let query = admin
    .from('bot_events')
    .select('detail')
    .eq('user_id', userId)
    .eq('kind', kind)
    .order('created_at', { ascending: false })
    .limit(1);
  query = reminderId ? query.eq('reminder_id', reminderId) : query.is('reminder_id', null).eq('detail->>course', String(detail.course ?? ''));
  const { data } = await query;
  const last = data?.[0]?.detail;
  if (last && canonical(last) === canonical(detail)) return;
  await admin.from('bot_events').insert({ user_id: userId, reminder_id: reminderId, kind, detail });
}

async function recordEvent(admin: Admin, userId: string, reminderId: string, kind: BotEventKind, detail: Record<string, unknown>) {
  await admin.from('bot_events').insert({ user_id: userId, reminder_id: reminderId, kind, detail });
}

async function openTaskCount(admin: Admin, userId: string, reminderId: string): Promise<number> {
  const { count } = await admin
    .from('items')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('reminder_id', reminderId)
    .in('status', ['inbox', 'someday', 'planned']);
  return count ?? 0;
}

/**
 * El bloque del calendario para un reminder con hora, como hace la app al
 * crearlo a mano (`syncReminderBlock`). Sin aviso de minutos antes: eso lo
 * decide el usuario. Cancelado = sin bloque.
 */
async function syncBlock(admin: Admin, owner: BotOwner, row: Pick<ReminderRow, 'id' | 'title' | 'context_id' | 'occurs_on' | 'occurs_at' | 'cancelled_at'>) {
  await admin.from('blocks').delete().eq('user_id', owner.id).eq('reminder_id', row.id);
  if (!row.occurs_at || row.cancelled_at) return;
  const time = row.occurs_at.slice(0, 5);
  const endTotal = timeToMinutes(time) + 60;
  const endDate = endTotal >= 24 * 60 ? addDays(row.occurs_on, 1) : row.occurs_on;
  const endMin = endTotal % (24 * 60);
  const endTime = String(Math.floor(endMin / 60)).padStart(2, '0') + ':' + String(endMin % 60).padStart(2, '0');
  await admin.from('blocks').insert({
    user_id: owner.id,
    reminder_id: row.id,
    item_id: null,
    title: row.title,
    context_id: row.context_id,
    starts_at: zonedIso(row.occurs_on, time, owner.timezone),
    ends_at: zonedIso(endDate, endTime, owner.timezone),
    status: 'pending',
    source: 'manual',
    reminder_min: null,
  });
}

async function reminderCandidates(admin: Admin, owner: BotOwner, r: ReminderIn, contextId: string | null): Promise<Candidate[]> {
  let query = admin
    .from('reminders')
    .select('id, title, occurs_on, occurs_at, context_id')
    .eq('user_id', owner.id)
    .eq('source', 'manual')
    .is('external_id', null)
    .gte('occurs_on', addDays(r.date, -CANDIDATE_WINDOW_DAYS))
    .lte('occurs_on', addDays(r.date, CANDIDATE_WINDOW_DAYS))
    .order('occurs_on')
    .limit(20);
  query = contextId ? query.eq('context_id', contextId) : query.eq('occurs_on', r.date);
  const { data } = await query;
  return (data ?? []).map((c) => ({ id: c.id, title: c.title, date: c.occurs_on, time: c.occurs_at?.slice(0, 5) ?? null }));
}

/** Decisión #90: un reminder del usuario no se toca; lo distinto se cuenta. */
async function compareWithUsers(admin: Admin, owner: BotOwner, today: string, row: ReminderRow, r: ReminderIn): Promise<ReminderResult> {
  const differences: NonNullable<ReminderResult['differences']> = {};
  const yoursTime = row.occurs_at?.slice(0, 5) ?? null;
  if (row.occurs_on !== r.date || (r.time !== null && yoursTime !== r.time)) {
    differences.date = { yours: when(row.occurs_on, yoursTime, row.date_estimated), module7: when(r.date, r.time, r.estimated !== null) };
  }
  if (r.cancelled && !row.cancelled_at) differences.status = { yours: 'active', module7: 'cancelled' };

  /* Solo se avisa de lo que todavía importa: evaluaciones de hoy en adelante. */
  const upcoming = row.occurs_on >= today || r.date >= today;
  if (upcoming && differences.date && r.estimated === null) {
    await recordEventOnce(admin, owner.id, row.id, 'external_moved', {
      title: row.title,
      to: when(r.date, r.time, false),
      yours: when(row.occurs_on, yoursTime, row.date_estimated),
    });
  }
  if (upcoming && differences.status) {
    await recordEventOnce(admin, owner.id, row.id, 'external_cancelled', { title: row.title });
  }

  return {
    key: r.key,
    result: 'kept_yours',
    id: row.id,
    owner: 'user',
    ...(Object.keys(differences).length ? { differences } : {}),
  };
}

export async function syncReminder(
  admin: Admin,
  owner: BotOwner,
  today: string,
  r: ReminderIn,
  courseIds: Map<string, string>
): Promise<ReminderResult> {
  /* 1 · Lo que el usuario borró no vuelve. */
  const { data: dismissed } = await admin
    .from('bot_dismissed')
    .select('external_id')
    .eq('user_id', owner.id)
    .eq('external_id', r.key)
    .maybeSingle();
  if (dismissed) return { key: r.key, result: 'dismissed' };

  let contextId: string | null = null;
  if (r.courseKey) {
    contextId = courseIds.get(r.courseKey) ?? null;
    if (!contextId) {
      const { data: ctx } = await admin
        .from('contexts')
        .select('id')
        .eq('user_id', owner.id)
        .eq('external_id', r.courseKey)
        .maybeSingle();
      if (!ctx) return { key: r.key, result: 'error', error: 'course_key no existe: carga primero la materia' };
      contextId = ctx.id;
      courseIds.set(r.courseKey, ctx.id);
    }
  }

  const notes = composeNotes(r);
  const wanted = {
    title: r.title,
    occurs_on: r.date,
    occurs_at: r.time ? r.time + ':00' : null,
    date_estimated: r.estimated !== null,
    date_label: r.estimated,
    notes,
    context_id: contextId,
  };

  const { data: found, error } = await admin
    .from('reminders')
    .select('*')
    .eq('user_id', owner.id)
    .eq('external_id', r.key)
    .maybeSingle();
  if (error) throw new Error(error.message);

  /* 2 · Ya existe. */
  if (found) {
    if (found.source !== 'bot') return compareWithUsers(admin, owner, today, found, r);

    const before = visible({ ...found, cancelled: Boolean(found.cancelled_at) });
    const after = visible({ ...wanted, cancelled: r.cancelled });
    if (before === after) return { key: r.key, result: 'unchanged', id: found.id, owner: 'bot' };

    const cancelledAt = r.cancelled ? (found.cancelled_at ?? new Date().toISOString()) : null;
    const { data: updated, error: upErr } = await admin
      .from('reminders')
      .update({ ...wanted, cancelled_at: cancelledAt })
      .eq('id', found.id)
      .eq('source', 'bot')
      .select('*')
      .single();
    if (upErr || !updated) throw new Error(upErr?.message ?? 'no se pudo actualizar');

    const upcoming = found.occurs_on >= today || r.date >= today;
    const moved =
      found.occurs_on !== wanted.occurs_on ||
      (found.occurs_at?.slice(0, 5) ?? null) !== (r.time ?? null) ||
      found.date_estimated !== wanted.date_estimated;
    if (upcoming && !r.cancelled && moved) {
      await recordEvent(admin, owner.id, found.id, 'moved', {
        title: r.title,
        from: when(found.occurs_on, found.occurs_at, found.date_estimated),
        to: when(r.date, r.time, wanted.date_estimated),
      });
    }
    if (upcoming && r.cancelled && !found.cancelled_at) {
      await recordEvent(admin, owner.id, found.id, 'cancelled', {
        title: r.title,
        open_tasks: await openTaskCount(admin, owner.id, found.id),
      });
    }
    if (upcoming && !r.cancelled && found.cancelled_at) {
      await recordEvent(admin, owner.id, found.id, 'restored', { title: r.title, to: when(r.date, r.time, wanted.date_estimated) });
    }

    await syncBlock(admin, owner, updated);
    return { key: r.key, result: 'updated', id: found.id, owner: 'bot' };
  }

  /* 3 · Enlazar uno del usuario: invisible para él, y desde ahí no se duplica. */
  if (r.linkTo) {
    const { data: target } = await admin
      .from('reminders')
      .select('*')
      .eq('user_id', owner.id)
      .eq('id', r.linkTo)
      .maybeSingle();
    if (!target) return { key: r.key, result: 'error', error: 'link_to no es un reminder tuyo' };
    if (target.external_id) return { key: r.key, result: 'error', error: 'ese reminder ya está enlazado a ' + target.external_id };
    const { error: linkErr } = await admin.from('reminders').update({ external_id: r.key }).eq('id', target.id).is('external_id', null);
    if (linkErr) throw new Error(linkErr.message);
    const compared = await compareWithUsers(admin, owner, today, { ...target, external_id: r.key }, r);
    return { ...compared, result: 'linked' };
  }

  /* 4 · Nuevo. Si se cancela algo que nunca se cargó, no hay nada que hacer. */
  if (r.cancelled) return { key: r.key, result: 'skipped', error: 'cancelada y nunca cargada' };

  const candidates = await reminderCandidates(admin, owner, r, contextId);
  if (candidates.length > 0 && !r.create) return { key: r.key, result: 'needs_link', candidates };

  const { data: created, error: insErr } = await admin
    .from('reminders')
    .insert({ user_id: owner.id, ...wanted, source: 'bot', external_id: r.key })
    .select('*')
    .single();
  if (insErr || !created) {
    /* Dos llamadas a la vez con la misma clave: la otra ganó. */
    if (insErr?.code === '23505') return { key: r.key, result: 'unchanged' };
    throw new Error(insErr?.message ?? 'no se pudo crear');
  }

  if (r.date >= today) {
    await recordEvent(admin, owner.id, created.id, 'created', { title: r.title, to: when(r.date, r.time, wanted.date_estimated) });
  }
  await syncBlock(admin, owner, created);
  return { key: r.key, result: 'created', id: created.id, owner: 'bot' };
}

/* ═════════════════════════════════════════════════════════════ consulta ══ */

/**
 * GET /api/bot. Lo que el bot necesita para comparar y no duplicar:
 * · todas las materias (para enlazar las tuyas), con su horario;
 * · los reminders enlazados o del bot, de hoy-180 días en adelante;
 * · los tuyos sin enlazar que cuelgan de una materia (solo título y fecha,
 *   nunca tus notas), para que el bot los pueda reconocer;
 * · lo que borraste, para no volver a mandarlo.
 */
export async function readState(admin: Admin, owner: BotOwner, today: string) {
  const since = addDays(today, -180);
  const [courses, templates, linked, unlinked, dismissed] = await Promise.all([
    admin.from('contexts').select('id, name, source, external_id').eq('user_id', owner.id).eq('kind', 'course').is('archived_at', null).order('name'),
    admin.from('schedule_templates').select('context_id, weekday, start_time, end_time, location, source, active_from, active_until').eq('user_id', owner.id),
    admin
      .from('reminders')
      .select('id, title, occurs_on, occurs_at, date_estimated, date_label, cancelled_at, source, external_id, context_id, notes')
      .eq('user_id', owner.id)
      .not('external_id', 'is', null)
      .gte('occurs_on', since)
      .order('occurs_on'),
    admin
      .from('reminders')
      .select('id, title, occurs_on, occurs_at, context_id')
      .eq('user_id', owner.id)
      .is('external_id', null)
      .not('context_id', 'is', null)
      .gte('occurs_on', since)
      .order('occurs_on'),
    admin.from('bot_dismissed').select('external_id').eq('user_id', owner.id),
  ]);
  for (const res of [courses, templates, linked, unlinked, dismissed]) if (res.error) throw new Error(res.error.message);

  const keyOf = new Map((courses.data ?? []).map((c) => [c.id, c.external_id]));
  const courseIds = new Set((courses.data ?? []).map((c) => c.id));
  const owner_ = (source: string) => (source === 'bot' ? 'bot' : 'user');

  return {
    today,
    timezone: owner.timezone,
    courses: (courses.data ?? []).map((c) => ({
      id: c.id,
      key: c.external_id,
      name: c.name,
      owner: owner_(c.source),
      schedule: (templates.data ?? [])
        .filter((t) => t.context_id === c.id)
        .map((t) => ({
          weekday: t.weekday,
          start: t.start_time.slice(0, 5),
          end: t.end_time.slice(0, 5),
          location: t.location,
          owner: owner_(t.source),
          active_from: t.active_from,
          active_until: t.active_until,
        })),
    })),
    reminders: (linked.data ?? []).map((r) => ({
      id: r.id,
      key: r.external_id,
      owner: owner_(r.source),
      course_key: r.context_id ? (keyOf.get(r.context_id) ?? null) : null,
      title: r.title,
      date: r.occurs_on,
      time: r.occurs_at?.slice(0, 5) ?? null,
      estimated: r.date_estimated ? (r.date_label ?? true) : null,
      status: r.cancelled_at ? 'cancelled' : 'active',
      /* Las notas del usuario no salen; las del bot sí, son suyas. */
      ...(r.source === 'bot' ? { notes: r.notes } : {}),
    })),
    unlinked_yours: (unlinked.data ?? [])
      .filter((r) => r.context_id && courseIds.has(r.context_id))
      .map((r) => ({
        id: r.id,
        course_id: r.context_id,
        title: r.title,
        date: r.occurs_on,
        time: r.occurs_at?.slice(0, 5) ?? null,
      })),
    dismissed: (dismissed.data ?? []).map((d) => d.external_id),
  };
}

export type BotBatchResult = {
  courses: CourseResult[];
  reminders: ReminderResult[];
};

/**
 * Ejecuta un lote ya validado con `parsePayload`: primero materias (para que
 * los reminders de la misma llamada resuelvan `course_key`), luego reminders,
 * y al final anexa los rechazados en la validación. Compartido por `/api/bot`
 * y las herramientas de escritura de `/api/mcp`.
 */
export async function syncBotBatch(
  admin: Admin,
  owner: BotOwner,
  today: string,
  parsed: ParsedPayload
): Promise<BotBatchResult> {
  const courseIds = new Map<string, string>();
  const courses: CourseResult[] = [];
  for (const course of parsed.courses) {
    try {
      const result = await syncCourse(admin, owner, today, course);
      if (result.id && result.result !== 'needs_link') courseIds.set(course.key, result.id);
      courses.push(result);
    } catch (error) {
      console.error('syncBotBatch (materia):', error);
      courses.push({ key: course.key, result: 'error', error: 'Error del servidor' });
    }
  }

  const reminders: ReminderResult[] = [];
  for (const reminder of parsed.reminders) {
    try {
      reminders.push(await syncReminder(admin, owner, today, reminder, courseIds));
    } catch (error) {
      console.error('syncBotBatch (reminder):', error);
      reminders.push({ key: reminder.key, result: 'error', error: 'Error del servidor' });
    }
  }

  for (const r of parsed.rejected) {
    const row = { key: r.key ?? '#' + r.index, result: 'error' as const, error: r.error };
    if (r.kind === 'course') courses.push(row);
    else reminders.push(row);
  }

  return { courses, reminders };
}
