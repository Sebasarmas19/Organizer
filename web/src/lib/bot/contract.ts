/* ============================================================================
   Organizer · Contrato de la entrada del bot académico (POST /api/bot)

   El bot corre en la computadora del usuario, lee Módulo 7 y Zona U, y manda
   aquí materias y evaluaciones. Este archivo decide QUÉ se acepta; lo que se
   hace con ello está en `sync.ts`. Decisiones #84–#95, contrato completo en
   `docs/09-bot-academico.md`.

   Reglas que se cumplen por código, no por confiar en el bot:
   · Solo campos conocidos y con tope de tamaño. Lo demás se ignora.
   · Sin texto libre largo: las notas las arma el servidor con los datos de
     la evaluación (peso, puntos, modalidad, enlace, detalle corto). Las notas
     personales del usuario no tienen por dónde entrar.
   · El enlace solo puede ser https.
   · Fechas y horas con formato estricto y que existan de verdad.

   Sin dependencias de Next ni de red: se prueba con `node --test`.
   ========================================================================= */

export const MAX_COURSES = 30;
export const MAX_REMINDERS = 200;
export const MAX_SCHEDULE_ROWS = 12;

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9:._\-/]{0,199}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export type ScheduleRow = { weekday: number; start: string; end: string; location: string | null };

export type CourseIn = {
  key: string;
  name: string;
  linkTo: string | null;
  create: boolean;
  /** `null` = el bot no dice nada del horario; `[]` no se acepta. */
  schedule: ScheduleRow[] | null;
  activeFrom: string | null;
  activeUntil: string | null;
};

export type ReminderMode = 'individual' | 'group';

export type ReminderIn = {
  key: string;
  courseKey: string | null;
  title: string;
  date: string;
  time: string | null;
  /** "Semana 5". `null` = la fecha es exacta. */
  estimated: string | null;
  weightPct: number | null;
  points: number | null;
  mode: ReminderMode | null;
  url: string | null;
  details: string | null;
  cancelled: boolean;
  linkTo: string | null;
  create: boolean;
};

export type ParsedPayload = {
  courses: CourseIn[];
  reminders: ReminderIn[];
  /** Un error por elemento rechazado; el resto sigue adelante. */
  rejected: { kind: 'course' | 'reminder'; index: number; key: string | null; error: string }[];
};

/* ─────────────────────────────────────────────────────────── primitivas ── */

function isRealDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** U+FFFD: el texto llegó en otra codificación y ya se perdieron letras. */
const BROKEN_ENCODING = '\uFFFD';

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.includes(BROKEN_ENCODING)) return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, max) : null;
}

function cleanUrl(value: unknown): string | null | 'invalid' {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 500) return 'invalid';
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url.toString() : 'invalid';
  } catch {
    return 'invalid';
  }
}

function optionalNumber(value: unknown, min: number, max: number): number | null | 'invalid' {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return 'invalid';
  return Math.round(value * 100) / 100;
}

function key(value: unknown): string | null {
  return typeof value === 'string' && KEY_RE.test(value) ? value : null;
}

function uuid(value: unknown): string | null | 'invalid' {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && UUID_RE.test(value) ? value.toLowerCase() : 'invalid';
}

/* ──────────────────────────────────────────────────────────── materias ── */

function parseSchedule(value: unknown): ScheduleRow[] | null | string {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length === 0) return 'schedule tiene que ser una lista no vacía';
  if (value.length > MAX_SCHEDULE_ROWS) return 'schedule tiene más de ' + MAX_SCHEDULE_ROWS + ' filas';
  const rows: ScheduleRow[] = [];
  for (const raw of value) {
    const r = raw as Record<string, unknown>;
    if (!Number.isInteger(r?.weekday) || (r.weekday as number) < 0 || (r.weekday as number) > 6) {
      return 'weekday va de 0 (domingo) a 6 (sábado)';
    }
    if (typeof r.start !== 'string' || typeof r.end !== 'string' || !TIME_RE.test(r.start) || !TIME_RE.test(r.end)) {
      return 'start y end van como HH:MM';
    }
    if (r.end <= r.start) return 'end tiene que ser después de start';
    rows.push({
      weekday: r.weekday as number,
      start: r.start,
      end: r.end,
      location: cleanText(r.location, 60),
    });
  }
  return rows;
}

function parseCourse(raw: unknown): CourseIn | string {
  const c = raw as Record<string, unknown>;
  const k = key(c?.key);
  if (!k) return 'key falta o no es válida (letras, números y : . _ - /, hasta 200)';
  if (typeof c.name === 'string' && c.name.includes(BROKEN_ENCODING)) return 'name llegó con la codificación rota: manda UTF-8';
  const name = cleanText(c.name, 120);
  if (!name) return 'name es obligatorio';
  const linkTo = uuid(c.link_to);
  if (linkTo === 'invalid') return 'link_to tiene que ser un id de Organizer';
  const schedule = parseSchedule(c.schedule);
  if (typeof schedule === 'string') return schedule;
  for (const field of ['active_from', 'active_until'] as const) {
    if (c[field] !== undefined && c[field] !== null && !(typeof c[field] === 'string' && isRealDate(c[field] as string))) {
      return field + ' va como AAAA-MM-DD';
    }
  }
  const activeFrom = (c.active_from as string | undefined) ?? null;
  const activeUntil = (c.active_until as string | undefined) ?? null;
  if (activeFrom && activeUntil && activeUntil < activeFrom) return 'active_until es anterior a active_from';
  return { key: k, name, linkTo, create: c.create === true, schedule, activeFrom, activeUntil };
}

/* ─────────────────────────────────────────────────────────── reminders ── */

function parseReminder(raw: unknown): ReminderIn | string {
  const r = raw as Record<string, unknown>;
  const k = key(r?.key);
  if (!k) return 'key falta o no es válida (letras, números y : . _ - /, hasta 200)';
  const courseKey = r.course_key === undefined || r.course_key === null ? null : key(r.course_key);
  if (r.course_key !== undefined && r.course_key !== null && !courseKey) return 'course_key no es válida';
  if (typeof r.title === 'string' && r.title.includes(BROKEN_ENCODING)) return 'title llegó con la codificación rota: manda UTF-8';
  const title = cleanText(r.title, 120);
  if (!title) return 'title es obligatorio';
  if (typeof r.date !== 'string' || !isRealDate(r.date)) return 'date es obligatoria, como AAAA-MM-DD';
  let time: string | null = null;
  if (r.time !== undefined && r.time !== null) {
    if (typeof r.time !== 'string' || !TIME_RE.test(r.time.slice(0, 5)) || (r.time.length !== 5 && r.time.length !== 8)) {
      return 'time va como HH:MM';
    }
    time = r.time.slice(0, 5);
  }
  let estimated: string | null = null;
  if (r.estimated !== undefined && r.estimated !== null && r.estimated !== false) {
    estimated = r.estimated === true ? 'Fecha estimada' : cleanText(r.estimated, 40);
    if (!estimated) return 'estimated va como texto corto ("Semana 5") o se omite';
  }
  const weightPct = optionalNumber(r.weight_pct, 0, 100);
  if (weightPct === 'invalid') return 'weight_pct va de 0 a 100';
  const points = optionalNumber(r.points, 0, 20);
  if (points === 'invalid') return 'points va de 0 a 20';
  let mode: ReminderMode | null = null;
  if (r.mode !== undefined && r.mode !== null) {
    if (r.mode !== 'individual' && r.mode !== 'group') return 'mode es "individual" o "group"';
    mode = r.mode;
  }
  const url = cleanUrl(r.url);
  if (url === 'invalid') return 'url tiene que ser https';
  let cancelled = false;
  if (r.status !== undefined && r.status !== null) {
    if (r.status !== 'active' && r.status !== 'cancelled') return 'status es "active" o "cancelled"';
    cancelled = r.status === 'cancelled';
  }
  const linkTo = uuid(r.link_to);
  if (linkTo === 'invalid') return 'link_to tiene que ser un id de Organizer';
  return {
    key: k,
    courseKey,
    title,
    date: r.date,
    time,
    estimated,
    weightPct,
    points,
    mode,
    url,
    details: cleanText(r.details, 200),
    cancelled,
    linkTo,
    create: r.create === true,
  };
}

export function parsePayload(body: unknown): ParsedPayload | string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'El cuerpo tiene que ser un objeto JSON';
  const b = body as Record<string, unknown>;
  const rawCourses = b.courses ?? [];
  const rawReminders = b.reminders ?? [];
  if (!Array.isArray(rawCourses) || !Array.isArray(rawReminders)) return 'courses y reminders van como listas';
  if (rawCourses.length > MAX_COURSES) return 'Máximo ' + MAX_COURSES + ' materias por llamada';
  if (rawReminders.length > MAX_REMINDERS) return 'Máximo ' + MAX_REMINDERS + ' reminders por llamada';
  if (rawCourses.length === 0 && rawReminders.length === 0) return 'No hay nada que cargar';

  const out: ParsedPayload = { courses: [], reminders: [], rejected: [] };
  const seen = new Set<string>();
  rawCourses.forEach((raw, index) => {
    const parsed = parseCourse(raw);
    const k = key((raw as Record<string, unknown>)?.key);
    if (typeof parsed === 'string') out.rejected.push({ kind: 'course', index, key: k, error: parsed });
    else if (seen.has('c:' + parsed.key)) out.rejected.push({ kind: 'course', index, key: k, error: 'key repetida en la misma llamada' });
    else {
      seen.add('c:' + parsed.key);
      out.courses.push(parsed);
    }
  });
  rawReminders.forEach((raw, index) => {
    const parsed = parseReminder(raw);
    const k = key((raw as Record<string, unknown>)?.key);
    if (typeof parsed === 'string') out.rejected.push({ kind: 'reminder', index, key: k, error: parsed });
    else if (seen.has('r:' + parsed.key)) out.rejected.push({ kind: 'reminder', index, key: k, error: 'key repetida en la misma llamada' });
    else {
      seen.add('r:' + parsed.key);
      out.reminders.push(parsed);
    }
  });
  return out;
}

/* ──────────────────────────────────────────────────────────────── notas ── */

function formatNumber(value: number): string {
  return String(value).replace('.', ',');
}

/**
 * Las notas del reminder, armadas aquí y no por el bot:
 *
 *   Vale 15% · 3 de 20 puntos · Individual
 *   Capítulos 4 a 6
 *   Módulo 7: https://…
 */
export function composeNotes(r: Pick<ReminderIn, 'weightPct' | 'points' | 'mode' | 'details' | 'url'>): string | null {
  const first: string[] = [];
  if (r.weightPct !== null) first.push('Vale ' + formatNumber(r.weightPct) + '%');
  if (r.points !== null) first.push(formatNumber(r.points) + ' de 20 puntos');
  if (r.mode) first.push(r.mode === 'group' ? 'En grupo' : 'Individual');
  const lines: string[] = [];
  if (first.length) lines.push(first.join(' · '));
  if (r.details) lines.push(r.details);
  if (r.url) lines.push('Módulo 7: ' + r.url);
  return lines.length ? lines.join('\n') : null;
}

/* ──────────────────────────────────────────────────────────── horario ── */

/** Para comparar horarios sin que importe el orden ni los segundos. */
export function scheduleSignature(rows: { weekday: number; start: string; end: string }[]): string {
  return rows
    .map((r) => r.weekday + '@' + r.start.slice(0, 5) + '-' + r.end.slice(0, 5))
    .sort()
    .join(',');
}
