# Servidor MCP de Organizer — guía para el bot

> Decisiones #97–#99 en `docs/01-decisiones.md`. Reutiliza la lógica y reglas
> de propiedad de `/api/bot` (`docs/09-bot-academico.md`).

## Cómo funciona

Organizer expone un servidor MCP en dos piezas:

1. **Endpoint remoto (Vercel):** `POST https://organizer-sebas-projects1901.vercel.app/api/mcp`
   (Streamable HTTP sin estado sobre JSON-RPC 2.0, autenticado con `Authorization: Bearer`).
   La clave de servicio de Supabase solo existe en Vercel.
2. **Lanzador local por stdio:** `web/mcp/organizer-mcp.mjs` (Node.js puro, sin
   dependencias npm). Lee `ORGANIZER_BOT_TOKEN` de las variables de entorno del
   usuario en Windows y reenvía cada mensaje JSON-RPC por HTTPS al endpoint remoto.

## Variable de entorno y token

- **`ORGANIZER_BOT_TOKEN`** (obligatoria en Windows): el mismo token revocable
  (`orgbot_…`) que se genera, rota y revoca en **Organizer → Ajustes → Bot académico**.
  - **Por qué se reutiliza:** evita mantener dos tokens distintos para el mismo
    bot, no requiere nuevas variables en Vercel ni cambios en la base de datos, y
    revocarlo en Ajustes corta de inmediato tanto `/api/bot` como `/api/mcp`.
  - Nunca escribas el token en código, logs, commits ni chats. Si el servidor
    devuelve error `401` (`-32001`), el token fue revocado o cambiado: detente y
    avisa a Sebastián.
- **`ORGANIZER_URL`** (opcional): URL base o endpoint `/api/mcp` si quieres
  apuntar a otro despliegue o a pruebas locales (`http://127.0.0.1:3000/api/mcp`).
  Para cualquier host que no sea local, el lanzador exige HTTPS.

## Cómo conectarlo en Orca

Desde la terminal (o desde el chat del bot):

```powershell
orca bot tools add "node C:\Users\sebastian\Desktop\Proyectos\Personales\Organizer\web\mcp\organizer-mcp.mjs" --name organizer
```

Si ejecutas el comando fuera del chat del bot, añade `--bot PanaUcab` (o el nombre
exacto del bot en Orca).

## Herramientas expuestas

### Solo lectura (todo Organizer)

| Herramienta | Qué consulta | Filtros principales |
|---|---|---|
| `get_overview` | Resumen de hoy: perfil (zona horaria, racha, horas de aviso), clases del día, tareas de hoy y atrasadas, próximos reminders con avance de preparación, conteos globales y revisiones semanales | `date`, `upcoming_days` (1–60, defecto 7) |
| `list_courses` | Materias y sus horarios semanales (y opcionalmente otros contextos como proyectos/personal) | `include_other_contexts`, `include_archived`, `weekday` (0–6), `owner` (`all`/`user`/`bot`) |
| `list_reminders` | Reminders (evaluaciones, entregas, eventos) con `owner`, `key`, notas y `tasks_summary` | `from`, `to`, `course_id`, `course_key`, `owner`, `include_cancelled`, `include_past`, `search`, `limit` |
| `list_tasks` | Tareas (`items`) con estado, fecha, materia y reminder asociado | `status` (`open`/`all`/`inbox`/`someday`/`planned`/`done`/`dropped`), `from`, `to`, `context_id`, `course_key`, `reminder_id`, `overdue_only`, `unscheduled_only`, `search`, `limit` |
| `get_calendar` | Agenda de un rango (hasta 62 días): bloques en hora local, reminders (incluye recurrentes), tareas con fecha y clases por día | `from`, `to`, `include_classes`, `include_cancelled_reminders` |
| `list_resources` | Biblioteca de recursos (herramientas, skills, artículos, videos, repos, otros) | `kind`, `tag`, `unopened_only`, `include_archived`, `search`, `limit` |
| `get_bot_sync_state` | Estado exacto de sincronización equivalente a `GET /api/bot`: `courses`, `reminders`, `unlinked_yours` y `dismissed` | *(ninguno)* |

### Escritura (solo datos del bot, idempotente por `key`)

| Herramienta | Qué hace |
|---|---|
| `upsert_courses` | Crea, actualiza o enlaza materias y su horario semanal en lote (1–30) por clave estable `key` |
| `upsert_reminders` | Crea, actualiza, enlaza o cancela reminders del bot en lote (1–200) por clave estable `key` |
| `sync_bot_batch` | Equivalente a `POST /api/bot`: procesa `courses` primero y luego `reminders` en un mismo lote |

## Reglas que el servidor impone por código

1. **Lo de Sebastián (`owner: "user"`) es intocable:** el servidor nunca modifica
   ni borra materias, horarios ni reminders creados o editados por él. Si el bot
   reporta una fecha distinta o una cancelación sobre un item del usuario, el
   servidor responde `kept_yours` con `differences` y registra un aviso para que
   Sebastián decida.
2. **El bot no crea tareas ni borra nada:** no existen herramientas para escribir
   en `items` ni para borrar registros. Cancelar un reminder del bot usa
   `status: "cancelled"` (marca `cancelled_at` y conserva las tareas colgadas).
3. **Sin duplicados (idempotente):** usa siempre la misma `key` estable. Antes de
   cargar materias o reminders nuevos, llama a `get_bot_sync_state`: si ya existe
   uno de Sebastián, enlázalo con `link_to`; si el servidor detecta candidatos
   parecidos devuelve `needs_link` sin crear nada hasta recibir `link_to` o
   `create: true`.
4. **Lo borrado por Sebastián no vuelve:** cualquier clave en `dismissed`
   responde `dismissed` y no se recrea.
5. **Sin notas libres en escritura:** las notas de los reminders del bot las arma
   el servidor con `weight_pct`, `points`, `mode`, `details` (≤200) y `url` (`https`).
