/* El resumen de cambios del bot y los avisos agrupados: una notificación, con
   el contenido dentro, sin pasarse de 38/88 caracteres. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BODY_MAX,
  TITLE_MAX,
  botWhenText,
  composeBotDigest,
  composePrepAlert,
  composePrepAlerts,
  joinWithBudget,
  type BotChange,
  type NotificationText,
} from '../compose.ts';

const TODAY = '2026-12-13';

function fits(text: NotificationText) {
  assert.ok(text.title.length <= TITLE_MAX, 'título largo: ' + text.title);
  assert.ok(text.body.length <= BODY_MAX, 'cuerpo largo (' + text.body.length + '): ' + text.body);
}

test('fechas: mañana con hora, otra con día y mes, aproximada', () => {
  assert.equal(botWhenText({ date: '2026-12-14', time: '08:00', estimated: false }, TODAY), 'mañana 8:00');
  assert.equal(botWhenText({ date: '2027-01-14', time: null, estimated: false }, TODAY), 'jue 14 ene');
  assert.equal(botWhenText({ date: '2027-02-08', time: null, estimated: true }, TODAY), 'lun 8 feb aprox.');
});

test('un cambio de fecha dice cuál y a cuándo', () => {
  const text = composeBotDigest(
    [{ kind: 'moved', title: 'Parcial 2 · SO', when: { date: '2027-01-14', time: '08:00', estimated: false } }],
    TODAY
  );
  assert.equal(text.title, 'Cambió de fecha');
  assert.equal(text.body, 'Parcial 2 · SO → jue 14 ene 8:00');
  fits(text);
});

test('cancelada con tareas: dice que siguen ahí (regla 5)', () => {
  const text = composeBotDigest([{ kind: 'cancelled', title: 'Quiz 3 · Sistemas Operativos (3.75%)', openTasks: 2 }], TODAY);
  assert.match(text.body, /Tus 2 tareas siguen ahí/);
  fits(text);
});

test('una tuya que Módulo 7 mueve: las dos fechas, la tuya intacta', () => {
  const text = composeBotDigest(
    [
      {
        kind: 'external_moved',
        title: 'Segundo Examen Parcial · Bases de Datos (35% · 7 pts)',
        when: { date: '2026-12-18', time: '12:00', estimated: false },
        yours: { date: '2026-12-17', time: '12:00', estimated: false },
      },
    ],
    TODAY
  );
  assert.match(text.body, /vie 18 dic 12:00\. La tuya: jue 17 dic 12:00$/);
  fits(text);
});

test('carga del semestre: 30 nuevas en UNA notificación, la más cercana primero', () => {
  const changes: BotChange[] = Array.from({ length: 30 }, (_, i) => ({
    kind: 'created' as const,
    title: 'Evaluación número ' + (30 - i) + ' de una materia larga',
    when: { date: '2027-01-' + String(30 - i).padStart(2, '0'), time: null, estimated: i % 2 === 0 },
  }));
  const text = composeBotDigest(changes, TODAY);
  assert.equal(text.title, '30 evaluaciones nuevas');
  assert.ok(text.body.startsWith('Próximas: Evaluación número 1 '));
  assert.match(text.body, /\+\d+ más$/);
  fits(text);
});

test('mezcla: cancelaciones primero, lo nuevo al final y nada se pierde sin decirlo', () => {
  const text = composeBotDigest(
    [
      { kind: 'created', title: 'Taller 4 · Tópicos', when: { date: '2026-12-20', time: null, estimated: false } },
      { kind: 'moved', title: 'Parcial 2 · SO', when: { date: '2027-01-14', time: null, estimated: false } },
      { kind: 'cancelled', title: 'Quiz 3 · SO' },
      { kind: 'schedule_differs', title: 'Inglés' },
    ],
    TODAY
  );
  assert.equal(text.title, 'Módulo 7: 4 cambios');
  assert.ok(text.body.startsWith('Cancelada: Quiz 3 · SO · Parcial 2 · SO → jue 14 ene'));
  fits(text);
});

test('todos los textos de un solo cambio caben, aun con títulos enormes', () => {
  const long = 'Presentación y defensa final del proyecto integrador de la materia con jurado externo';
  const when = { date: '2027-01-11', time: '14:00', estimated: true };
  for (const kind of ['created', 'moved', 'cancelled', 'restored', 'external_moved', 'external_cancelled', 'schedule_differs'] as const) {
    fits(composeBotDigest([{ kind, title: long, when, yours: when, openTasks: 3 }], TODAY));
  }
});

test('sin preparar: uno solo usa el aviso de siempre; varios van juntos', () => {
  assert.deepEqual(
    composePrepAlerts([{ title: 'Entrega Proyecto 1 BD', daysAway: 3 }]),
    composePrepAlert({ title: 'Entrega Proyecto 1 BD', daysAway: 3 })
  );
  const text = composePrepAlerts([
    { title: 'Quiz 3 · SO', daysAway: 7 },
    { title: 'Parcial 2 · EyM', daysAway: 1 },
    { title: 'Taller 3 · Tópicos', daysAway: 3, estimated: true },
  ]);
  assert.equal(text.title, '3 sin tareas de preparación');
  assert.ok(text.body.startsWith('Parcial 2 · EyM (mañana)'));
  assert.match(text.body, /aprox\./);
  fits(text);
});

test('aprox. en el aviso de uno solo', () => {
  assert.equal(composePrepAlert({ title: 'Parcial', daysAway: 7, estimated: true }).title, 'En 7 días aprox.: Parcial');
});

test('joinWithBudget: corta por partes enteras y cuenta lo que falta', () => {
  assert.equal(joinWithBudget(['aaa', 'bbb', 'ccc'], 30), 'aaa · bbb · ccc');
  assert.equal(joinWithBudget(['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc'], 30), 'aaaaaaaaaa · +2 más');
  const one = joinWithBudget(['x'.repeat(100), 'y'], 40);
  assert.ok(one.length <= 40 && one.endsWith('+1 más'));
});
