/* Pruebas del contrato del bot académico: lo que entra lo decide el código. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeNotes, parsePayload, scheduleSignature, MAX_REMINDERS } from './contract.ts';

const reminder = (extra: Record<string, unknown> = {}) => ({
  key: 'm7:assignment:98765',
  course_key: 'm7:course:12345',
  title: 'Parcial 2 · Sistemas Operativos (15%)',
  date: '2027-01-07',
  time: '08:00',
  ...extra,
});

test('un reminder completo pasa con sus campos limpios', () => {
  const out = parsePayload({ reminders: [reminder({ weight_pct: 15, points: 3, mode: 'individual', url: 'https://m7.ucab.edu.ve/courses/1/assignments/2' })] });
  assert.equal(typeof out, 'object');
  if (typeof out === 'string') return;
  assert.equal(out.rejected.length, 0);
  const r = out.reminders[0];
  assert.equal(r.time, '08:00');
  assert.equal(r.estimated, null);
  assert.equal(r.cancelled, false);
  assert.equal(r.create, false);
});

test('fecha inventada, hora mal escrita o url http: rechazados uno a uno, el resto entra', () => {
  const out = parsePayload({
    reminders: [
      reminder({ key: 'a', date: '2027-02-30' }),
      reminder({ key: 'b', time: '8am' }),
      reminder({ key: 'c', url: 'http://inseguro.com' }),
      reminder({ key: 'd', url: 'javascript:alert(1)' }),
      reminder({ key: 'e' }),
    ],
  });
  if (typeof out === 'string') throw new Error(out);
  assert.deepEqual(out.rejected.map((r) => r.key), ['a', 'b', 'c', 'd']);
  assert.deepEqual(out.reminders.map((r) => r.key), ['e']);
});

test('fecha estimada: el texto se guarda como etiqueta; true pone una genérica', () => {
  const out = parsePayload({ reminders: [reminder({ key: 'a', estimated: 'Semana 5' }), reminder({ key: 'b', estimated: true }), reminder({ key: 'c', estimated: false })] });
  if (typeof out === 'string') throw new Error(out);
  assert.deepEqual(out.reminders.map((r) => r.estimated), ['Semana 5', 'Fecha estimada', null]);
});

test('status cancelled se entiende; cualquier otro valor no', () => {
  const out = parsePayload({ reminders: [reminder({ key: 'a', status: 'cancelled' }), reminder({ key: 'b', status: 'deleted' })] });
  if (typeof out === 'string') throw new Error(out);
  assert.equal(out.reminders[0].cancelled, true);
  assert.equal(out.rejected[0].key, 'b');
});

test('claves repetidas en la misma llamada: la segunda se rechaza', () => {
  const out = parsePayload({ reminders: [reminder({ key: 'x' }), reminder({ key: 'x' })] });
  if (typeof out === 'string') throw new Error(out);
  assert.equal(out.reminders.length, 1);
  assert.match(out.rejected[0].error, /repetida/);
});

test('campos desconocidos no llegan a ningún sitio (ni notas libres ni source)', () => {
  const out = parsePayload({ reminders: [reminder({ notes: 'mis apuntes privados', source: 'manual', user_id: 'otro' })] });
  if (typeof out === 'string') throw new Error(out);
  const r = out.reminders[0] as unknown as Record<string, unknown>;
  assert.equal(r.notes, undefined);
  assert.equal(r.source, undefined);
  assert.equal(r.user_id, undefined);
});

test('link_to tiene que ser un uuid', () => {
  const out = parsePayload({ reminders: [reminder({ link_to: "1' or 1=1" })] });
  if (typeof out === 'string') throw new Error(out);
  assert.match(out.rejected[0].error, /link_to/);
});

test('topes: lista vacía, demasiados reminders, cuerpo que no es objeto', () => {
  assert.equal(typeof parsePayload({}), 'string');
  assert.equal(typeof parsePayload([]), 'string');
  assert.equal(typeof parsePayload({ reminders: Array.from({ length: MAX_REMINDERS + 1 }, (_, i) => reminder({ key: 'k' + i })) }), 'string');
});

test('materia con horario: valida días y horas', () => {
  const ok = parsePayload({ courses: [{ key: 'm7:course:1', name: 'Sistemas Operativos', schedule: [{ weekday: 1, start: '08:00', end: '09:50', location: 'L2304' }] }] });
  if (typeof ok === 'string') throw new Error(ok);
  assert.equal(ok.courses[0].schedule?.[0].location, 'L2304');

  const bad = parsePayload({
    courses: [
      { key: 'a', name: 'X', schedule: [{ weekday: 7, start: '08:00', end: '09:00' }] },
      { key: 'b', name: 'X', schedule: [{ weekday: 1, start: '10:00', end: '09:00' }] },
      { key: 'c', name: 'X', schedule: [] },
      { key: 'd', name: '' },
    ],
  });
  if (typeof bad === 'string') throw new Error(bad);
  assert.equal(bad.courses.length, 0);
  assert.equal(bad.rejected.length, 4);
});

test('las notas las arma el servidor: peso, puntos, modalidad, detalle y enlace', () => {
  const notes = composeNotes({ weightPct: 7.5, points: 1.5, mode: 'group', details: 'Capítulos 4 a 6', url: 'https://m7.ucab.edu.ve/x' });
  assert.equal(notes, 'Vale 7,5% · 1,5 de 20 puntos · En grupo\nCapítulos 4 a 6\nMódulo 7: https://m7.ucab.edu.ve/x');
  assert.equal(composeNotes({ weightPct: null, points: null, mode: null, details: null, url: null }), null);
});

test('la firma del horario no depende del orden ni de los segundos', () => {
  assert.equal(
    scheduleSignature([{ weekday: 4, start: '08:00:00', end: '09:50:00' }, { weekday: 1, start: '08:00', end: '09:50' }]),
    scheduleSignature([{ weekday: 1, start: '08:00', end: '09:50' }, { weekday: 4, start: '08:00', end: '09:50' }])
  );
});

test('texto con la codificación rota (U+FFFD) se rechaza con un motivo claro', () => {
  const out = parsePayload({ reminders: [reminder({ title: 'Oral � Ingl�s' })] });
  if (typeof out === 'string') throw new Error(out);
  assert.match(out.rejected[0].error, /UTF-8/);
});
