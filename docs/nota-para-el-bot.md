# Nota para el bot académico: cómo alimentar Organizer

## Entrada

`https://organizer-sebas-projects1901.vercel.app/api/bot`

- Cabecera: `Authorization: Bearer $ORGANIZER_BOT_TOKEN`
- Cuerpo y respuestas en JSON, **UTF-8**.
- El token lo lees de la variable de entorno **`ORGANIZER_BOT_TOKEN`**. Nunca lo
  escribas en un log, un archivo del repo ni un chat. Si recibes `401`, el
  token se revocó o se cambió: para y avisa a Sebastián.

## 1 · Consultar: `GET /api/bot`

Devuelve lo que necesitas para comparar y no duplicar:

```json
{
  "today": "2026-12-13",
  "timezone": "America/Caracas",
  "courses": [
    { "id": "b36bfc02-…", "key": null, "name": "Electricidad y Magnetismo", "owner": "user",
      "schedule": [{ "weekday": 1, "start": "11:00", "end": "12:50", "location": "L027", "owner": "user",
                     "active_from": "2026-09-14", "active_until": "2027-01-09" }] }
  ],
  "reminders": [
    { "id": "…", "key": "m7:assignment:98765", "owner": "bot", "course_key": "m7:course:12345",
      "title": "Parcial 2 · Sistemas Operativos (15%)", "date": "2027-01-07", "time": "08:00",
      "estimated": null, "status": "active", "notes": "Vale 15% · 3 de 20 puntos · Individual\n…" }
  ],
  "unlinked_yours": [
    { "id": "f81aeaf1-…", "course_id": "09e70407-…", "title": "Parcial #1 · Sistemas Operativos (15%)",
      "date": "2026-11-02", "time": "08:00" }
  ],
  "dismissed": ["m7:assignment:111"]
}
```

- `courses`: todas las materias. `key: null` = todavía no enlazada contigo.
- `reminders`: lo enlazado o cargado por ti. `owner: "user"` = es de Sebastián: **no lo vas a poder cambiar**.
- `unlinked_yours`: evaluaciones que Sebastián cargó a mano y aún no enlazaste.
- `dismissed`: claves que Sebastián borró. No las mandes más.

## 2 · Cargar: `POST /api/bot`

Un lote con `courses` y/o `reminders` (hasta 30 materias y 200 reminders, 256 KB).
Las materias se procesan primero, así un reminder puede usar el `course_key` de
una materia de la misma llamada. Mandar lo mismo otra vez no crea nada.

### Materia

```json
{ "courses": [{
    "key": "m7:course:12345",
    "name": "Sistemas Operativos",
    "link_to": "09e70407-8e25-43f5-a8e9-0eeb096c9fa2",
    "schedule": [
      { "weekday": 1, "start": "08:00", "end": "09:50", "location": "L2304" },
      { "weekday": 4, "start": "08:00", "end": "09:50", "location": "A4-12" }
    ],
    "active_from": "2027-02-01",
    "active_until": "2027-06-15"
}]}
```

| Campo | Obligatorio | Notas |
|---|---|---|
| `key` | sí | Estable. Letras, números y `: . _ - /`, hasta 200 |
| `name` | sí | Hasta 120 |
| `link_to` | — | Id de una materia de Sebastián (`courses[].id` con `key: null`) que es esta misma |
| `create` | — | `true` = confirmo que es nueva aunque haya materias sin enlazar |
| `schedule` | — | `weekday` 0 = domingo … 6 = sábado; horas `HH:MM` |
| `active_from` / `active_until` | — | `AAAA-MM-DD`. Por defecto hoy y +150 días |

### Evaluación o entrega (reminder)

```json
{ "reminders": [{
    "key": "m7:assignment:98765",
    "course_key": "m7:course:12345",
    "title": "Parcial 2 · Sistemas Operativos (15%)",
    "date": "2027-01-07",
    "time": "08:00",
    "estimated": null,
    "weight_pct": 15,
    "points": 3,
    "mode": "individual",
    "details": "Capítulos 4 a 6",
    "url": "https://…/courses/12345/assignments/98765",
    "status": "active"
}]}
```

| Campo | Obligatorio | Notas |
|---|---|---|
| `key` | sí | El id de Módulo 7; si no hay, `materia:evaluación` estable |
| `course_key` | — | La `key` de su materia (ya cargada o en la misma llamada) |
| `title` | sí | Hasta 120. Formato: `<Evaluación> · <Materia> (<peso>%)` |
| `date` | sí | `AAAA-MM-DD` |
| `time` | — | `HH:MM`, solo si se sabe |
| `estimated` | — | Si el plan dice "semana 5": pon la fecha probable (el día de clase de esa semana) en `date` y aquí `"Semana 5"`. Omitir o `null` = fecha exacta |
| `weight_pct` | — | 0–100 |
| `points` | — | 0–20 (puntos sobre 20) |
| `mode` | — | `"individual"` o `"group"` |
| `details` | — | Hasta 200. Solo datos de la evaluación (temas, formato) |
| `url` | — | Solo `https` |
| `status` | — | `"active"` o `"cancelled"` |
| `link_to` | — | Id de un reminder de Sebastián (`unlinked_yours[].id`) que es este |
| `create` | — | `true` = confirmo que es otro, aunque haya parecidos |

Las notas del reminder las arma Organizer con `weight_pct`, `points`, `mode`,
`details` y `url`. No hay campo de notas libres.

### Respuesta

```json
{ "courses":   [{ "key": "m7:course:12345", "result": "linked", "id": "…", "owner": "user",
                  "schedule": "kept_yours", "schedule_differs": false }],
  "reminders": [{ "key": "m7:assignment:98765", "result": "created", "id": "…", "owner": "bot" }] }
```

| `result` | Qué significa | Qué haces |
|---|---|---|
| `created` / `updated` / `unchanged` | Hecho | Nada |
| `linked` | Enlazado con uno de Sebastián | Nada; desde ahora es `kept_yours` |
| `kept_yours` | Es de Sebastián: no se cambió. `differences` dice qué difiere | Nada: Organizer ya le avisó a él |
| `needs_link` | Hay parecidos suyos (`candidates`) y no se creó nada | Compara y reenvía con `link_to: <id>` o `create: true` |
| `dismissed` | Sebastián lo borró | No lo mandes más |
| `skipped` | Cancelada y nunca cargada | Nada |
| `error` | Inválido (`error` dice por qué) o fallo del servidor | Corrige o reintenta después |

`schedule`: `created` · `updated` · `unchanged` · `kept_yours` (tiene clases
suyas: no se tocan; `schedule_differs: true` si no coinciden, y él recibe
un aviso) · `not_sent`.

## Ejemplos

```bash
# Consultar
curl -s -H "Authorization: Bearer $ORGANIZER_BOT_TOKEN" \
  https://organizer-sebas-projects1901.vercel.app/api/bot

# Cargar (desde un archivo en UTF-8)
curl -s -X POST -H "Authorization: Bearer $ORGANIZER_BOT_TOKEN" \
  -H "Content-Type: application/json" --data-binary @lote.json \
  https://organizer-sebas-projects1901.vercel.app/api/bot
```

En Windows, manda siempre el cuerpo desde un archivo UTF-8 (`--data-binary @…`):
un `-d '…'` con tildes en la consola llega roto y Organizer lo rechaza.

## Reglas

1. **Empieza cada pasada con `GET`.** Enlaza antes de crear: si una materia o
   evaluación ya está en `courses` (con `key: null`) o en `unlinked_yours`,
   mándala con `link_to`. Usa `create: true` solo si de verdad es otra.
2. **La `key` nunca cambia** para la misma cosa. Es lo que evita duplicados.
3. **Lo de Sebastián es intocable** (`owner: "user"`). No intentes corregirlo:
   Organizer le avisa de la diferencia y él decide.
4. **No crees tareas** ni las pidas: las tareas de preparación las decide él.
5. **Nada de sus notas personales.** Solo fecha, hora, peso, puntos,
   modalidad, un detalle corto de la evaluación y el enlace a Módulo 7.
6. **Si una evaluación se cancela o desaparece de Módulo 7**, mándala con
   `"status": "cancelled"`. Nunca dejes de mandarla en silencio: Organizer no
   la borra, la marca cancelada y le avisa.
7. **Fecha estimada**: fecha probable + `estimated: "Semana N"`. Cuando
   Módulo 7 publique la fecha exacta, reenvía con la fecha real y sin
   `estimated`.
8. **Horario**: mándalo con cada materia. Si él ya tiene clases suyas en esa
   materia, no se tocan.
9. **Sin prisa**: puedes cargar 30 de golpe. Organizer las cuenta en una sola
   notificación (mañana o noche); no hace falta espaciar las llamadas. Una
   pasada al día basta; más no da notificaciones extra por lo mismo.
10. Si recibes `401`, detente: el token fue revocado.
