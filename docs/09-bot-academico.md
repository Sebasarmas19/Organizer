# Bot académico → Organizer

> Implementado el 2026-12-13. Decisiones #84–#96 en `docs/01-decisiones.md`.
> La nota corta para el bot está en `docs/nota-para-el-bot.md`.

## Qué es

Un bot en Orca, en la computadora del usuario, revisa Módulo 7 (Canvas UCAB,
por API) y Zona U. Sabe qué evaluaciones tiene cada materia, qué entregas
aparecen y cuándo cambian, y el horario. **El bot recoge; Organizer recuerda**:
está en la nube y notifica al iPhone aunque la computadora esté apagada.

## Dónde vive cada pieza

| Pieza | Archivo |
|---|---|
| Entrada `GET`/`POST /api/bot` | `web/src/app/api/bot/route.ts` |
| Qué se acepta (validación pura, con pruebas) | `web/src/lib/bot/contract.ts` · `contract.test.ts` |
| Qué se hace con ello (reglas de propiedad) | `web/src/lib/bot/sync.ts` |
| Token: generar y hashear | `web/src/lib/bot/token.ts` |
| Ajustes → Bot académico | `web/src/app/ajustes/bot/` |
| Resumen de cambios en una notificación | `buildBotDigest` en `lib/push/server/dispatch.ts`, `composeBotDigest` en `compose.ts` |
| Mostrar "aprox." / "cancelada" | `web/src/lib/reminder-label.ts`, `getReminderDetail` |
| Esquema | `docs/schema.sql`, bloque "BOT ACADÉMICO" (migración `academic_bot_entry`) |

Pruebas: `npm run test:bot` (contrato) y `npm run test:push` (textos, en
`tests/bot.test.ts`). Las dos van en `npm run verify`.

## Modelo

| Tabla | Columnas nuevas | Para qué |
|---|---|---|
| `reminders` | `source`, `external_id`, `date_estimated`, `date_label`, `cancelled_at` | Origen, clave estable (única por usuario), fecha aprox., cancelada |
| `contexts` | `source`, `external_id` | La materia y su clave de curso |
| `schedule_templates` | `source` | Clases del bot vs tuyas |
| `profiles` | `bot_token_hash`, `bot_token_created_at` | El token, solo su huella |
| `bot_dismissed` | — | Lo que borraste: no vuelve (lo llena un trigger) |
| `bot_events` | — | Cambios pendientes de contar en la notificación |

## Reglas de propiedad (por código, no por confianza)

1. Solo se escribe en filas `source = 'bot'`. Una fila tuya puede recibir
   `external_id` (invisible) al **enlazarla**, nada más.
2. Si editas un reminder del bot, `updateReminder` lo marca `manual`: es tuyo.
3. Si lo borras, `bot_dismissed` impide que vuelva.
4. Crear algo nuevo con un reminder tuyo parecido cerca (misma materia, ±14
   días) devuelve `needs_link` sin crear. El bot responde con `link_to` o
   `create: true`. Igual para materias.
5. Cancelar = `cancelled_at`. Sin bloque en el calendario, fuera de avisos,
   asistente, Inicio y ritual; visible como "cancelada". Tareas intactas.
6. Sin inserts en `items`: el bot no crea tareas.
7. Horario: si la materia tiene clases tuyas, no se toca; si difiere, evento
   `schedule_differs`.

## Notificaciones

- **Resumen del bot** (`bot_digest`): en la ventana de la mañana o de la
  noche, una sola notificación con lo que cambió. Por reminder se resume
  (creado y luego movido = nuevo con la fecha final; creado y cancelado antes
  de contarlo = nada). Lo pasado no se cuenta.
- **Sin preparar**: si varios caen el mismo día, van juntos
  (`prep_alerts:<fecha>`). Uno solo conserva su texto y su enlace.
- **Encabezado de la mañana**: ignora los cancelados; con fecha aprox. dice
  "Mañana aprox.".

## Contrato

Ver `docs/nota-para-el-bot.md`: es la referencia que usa el bot.
