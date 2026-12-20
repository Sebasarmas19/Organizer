# Decisiones cerradas

Resultado de 4 rondas de entrevista con el usuario el **2026-09-12**.
**No re-preguntes nada de esta tabla.** Si algo aquí bloquea el trabajo,
discútelo señalando la decisión concreta, no reabras el tema desde cero.

## Producto

| # | Decisión | Valor | Razón / advertencia |
|---|---|---|---|
| 1 | Dispositivo principal | **iPhone** | Obliga a PWA instalada en pantalla de inicio y a push desde servidor |
| 2 | Usuarios | **Solo él** | Auth mínima con magic link. Sin registro ni onboarding multiusuario |
| 3 | Vista del plan semanal | **Calendario con bloques horarios** | Elegido con advertencia explícita (ver Riesgos) |
| 4 | Horario de clases | **Plantilla semanal fija** | Se carga una vez y se materializa cada semana |
| 5 | Tarea no cumplida | **La app pregunta qué hacer** | Evita listas zombie. Opciones: hoy / otro día / borrar |
| 6 | Notificaciones activas | Mañana, noche, domingo, y por tarea con hora | Las 4 |
| 7 | Ideas sin fecha | **Biblioteca "algún día"** que se ofrece el domingo | Libros, cursos, proyectos, "probar Hermes" |
| 8 | Racha | **Con perdón automático** (1–2 comodines/mes) | Racha estricta + ADHD = abandono al primer fallo |
| 9 | Captura rápida | **Atajo de Siri + endpoint API** | Sin esto el problema original no se resuelve |
| 10 | Alcance v1 | Inbox, plan semanal, vista Hoy, notificaciones, contextos, biblioteca | Confirmado completo |

## Técnicas

| # | Decisión | Valor | Razón |
|---|---|---|---|
| 11 | Framework | **Next.js (App Router) + Vercel** | HTTPS gratis (obligatorio para push), deploy simple, Server Actions |
| 12 | Backend | **Supabase** | Postgres + Auth + Edge Functions + `pg_cron` en free tier |
| 13 | Notificaciones | **Web Push (VAPID) disparado por cron del servidor** | iOS no permite programar notificaciones locales |
| 14 | Zona horaria | **`America/Caracas`** (UTC−4, Venezuela) | Confirmado por el usuario. **No usar `America/New_York`**: también es UTC−4 hoy, pero tiene horario de verano y en noviembre correría las notificaciones una hora |
| 15 | Horas de notificación | **Pendiente, se resuelve después** | El usuario lo pospuso. No bloquea: es configuración |
| 16 | Idioma | UI en español, código en inglés | — |

## Restricción de calendario

**El semestre empieza el 2026-09-15 (3 días desde el snapshot).**

Instrucción textual del usuario:

> "Empieza en 3 días, pero que esto no sea una implicación, haz el plan igual
> para que sea una PWA a la altura."

Lectura correcta: **no recortar calidad ni alcance — recortar el orden.**
El núcleo usable sale antes del día 3; el resto se construye encima sin
rehacer nada. Ver `docs/04-plan-fases.md`.

## Decisiones descartadas y por qué

| Opción | Por qué se descartó |
|---|---|
| Solo almacenamiento local (IndexedDB) | Sin backend no hay notificaciones programadas en iOS |
| Firebase | Más acoplado a Google y más verboso que Supabase para este caso |
| Sincronizar con Google Calendar | Suma OAuth, cuotas y un punto de falla. Reevaluable en v2 |
| Vite + React SPA | Habría que resolver hosting y HTTPS por separado |
| Arrastrar tareas no cumplidas automáticamente | Llena la vista Hoy de deuda vieja hasta que dejas de abrirla |
| Widget nativo de iOS | Requiere una app real en Swift, no una PWA |
| Multiusuario desde el día 1 | Días de trabajo para un solo usuario |

## Riesgo aceptado conscientemente

**Calendario con bloques horarios + ADHD.** Un calendario rígido se rompe el
primer día que se atrasa, y ahí se abandona la app. El usuario lo eligió
igual, con la advertencia sobre la mesa. Mitigaciones comprometidas:

1. Botón **"se me corrió el día"** que empuja todos los bloques pendientes N horas de una vez.
2. Re-agendar arrastrando, sin formularios ni diálogos.
3. El modelo de datos permite degradar a "lista por día" sin migración, si
   después resulta que la rigidez no le sirve.

## Ampliaciones (ronda 2 de entrevista, 2026-09-12)

| # | Decisión | Valor | Razón |
|---|---|---|---|
| 17 | Dispositivo de planificación | **Ambos, pero el teléfono manda** | Responsive real. El móvil es el uso principal; el escritorio es cómodo para la revisión del domingo, no obligatorio |
| 18 | Límite de tareas por día | **Sin límite duro** | El usuario prefiere probarlo con la app en la mano y ajustar. No imponer un tope; sí ordenar por prioridad y que la vista Hoy no obligue a hacer scroll |
| 19 | Biblioteca de recursos | **Sí, en el alcance** | Skills, herramientas y artículos. Cuarta fuente fragmentada que la app debe absorber. Ver `docs/06-recursos.md` |
| 20 | Biblioteca de recursos | **Módulo independiente**, no una parte del planificador | Palabras del usuario: *"es otro módulo aparte que no tiene que ver con lo de la planificación"*. Navegación propia, tabla propia, no aparece en Hoy ni en el inbox de tareas |
| 21 | Backlog de Notion y WhatsApp | **Migración manual** en la primera revisión dominical | ~20 min una sola vez. No se construye importador |
| 22 | Si se salta la revisión dominical | La semana **se arma sola con las tareas fijas** (clases) más lo que quedó pendiente, y se avisa el lunes | Nunca una semana vacía. Nunca un reproche |
| 23 | iOS 16.4+ | **Asumido**, pendiente de verificar | Si resulta menor, plan B: bot de Telegram como canal de entrega |
| 24 | Revisión dominical ofrece pendientes | **Sí, 1–2 tareas anotadas sin planificar**, nunca la lista entera | Es el problema original: cosas anotadas que jamás se convierten en plan. Una lista larga el domingo se cierra sin leer |
| 25 | Horas de notificación | **Editables dentro de la app**, no hardcodeadas | Cierra la decisión #15 |
| 26 | Recordatorio por bloque | Opcional y por bloque, incluidas las clases si el usuario lo activa | Por defecto las clases no notifican, pero puede activarlas una a una |
| 27 | Horizonte de planificación | **Multi-semana.** Se puede planificar con fecha tope a 2+ semanas | La semana actual deja de ser el límite del sistema |
| 28 | Categoría de tarea | Tarea de un día vs tarea larga (varias sesiones) | Determina con cuánta anticipación avisa y si necesita varios bloques |
| 29 | Hábitos | Sin sistema de hábitos. Gym y similares se cargan como **plantilla fija opcional** | El usuario elige si los anota; no hay racha por hábito |
| 30 | Navegación | 4 módulos: **`Hoy · Semana · Tareas · Recursos`** | "Tareas" (no "Pendientes") son las anotadas sin planificar; "Recursos" es el módulo aparte |
| 31 | Categorías de tarea | **No existen.** El usuario pone la fecha tope donde crea conveniente | Palabras del usuario: *"que sea a criterio del usuario, que el sistema no se meta con eso"*. No se infiere duración ni se pide categoría |
| 32 | Horizonte multi-semana | Dentro del módulo **Semana**, navegar hacia semanas futuras | Sin vista mensual: ilegible en teléfono |
| 33 | Modelo de notificaciones | **Una notificación diaria con las tareas del día.** No una por tarea | Única excepción: tareas con `advance_notice_days`, que el usuario activa a mano |
| 34 | Nombre del módulo principal | **`Inicio`** (no "Hoy") | 4 módulos: `Inicio · Semana · Tareas · Recursos` |
| 35 | Contenido de Inicio | Tareas **no fijas** del día (las clases no ocupan espacio) + tareas de semanas futuras en curso | Las clases viven en Semana; Inicio es para lo que decides hacer |
| 36 | Organización de Tareas | El usuario puede crear **carpetas** y personalizar el módulo | No es una lista plana |
| 37 | Orquestación | Vía **Orca**, desde la sesión de lógica, sin trabajo manual del usuario | Ver `docs/07-metodologia.md` |
| 38 | Agentes ejecutores | **Antigravity (`agy`) hace el grueso**, Claude Opus solo lo crítico, Sonnet lo sensible, Haiku lo mecánico | Antigravity SÍ es orquestable: el binario es `agy`, no `antigravity`. Orca lo detecta y lo lanza |
| 39 | Capa de orquestación | **`orca orchestration`** (Run / Task / Dispatch), no terminales sueltas | Registra propiedad del trabajo, intento autoritativo y cierre formal con `worker_done` |
| 40 | Profundidad de workers | **1** — los workers no lanzan workers | Árbol plano: un coordinador, N ejecutores |
| 41 | Contenido de Inicio | Tareas no fijas del día · lo que quedó de ayer (triage 1 toque) · banda de entregas próximas · racha | **Sin** campo de captura: ya se captura por Siri. Debe caber en una pantalla sin scroll |
| 42 | Estructura del repo | **Un solo repo** con `docs/` (decisiones), `briefs/` (encargos) y `app/` (código) | Duplicar contexto en carpetas hermanas garantiza divergencia — y repetiría el problema de fragmentación que la app existe para resolver. La separación la da la propiedad de cada carpeta |
| 43 | Control de versiones | **Git + worktrees de Orca** | Con agentes escribiendo código, sin historial no hay diffs revisables ni rollback. Los worktrees permiten workers en paralelo sin pisarse |
| 44 | Archivo de contexto de Antigravity | **`AGENTS.md`** (no `AGENT.md`), con skills en `.agents/` | Verificado en el binario `agy`: lee `AGENTS.md` y `GEMINI.md`, **no** `CLAUDE.md` |
| 45 | Validación del diseño | **Doble puerta: coordinador primero, usuario después** | El coordinador verifica que no viole decisiones; el usuario valida la sensación. Ninguna decisión escrita captura "no me gusta y por eso no la abro" |
| 46 | Cómo revisa el usuario los comps | **Publicados como página web**, abiertos desde su iPhone | Son comps de 390px para una app de iPhone: validarlos en el dispositivo real, no en una pantalla de escritorio |

## Reestructuración a tres entidades (2026-09-12, tras ver los comps de FD)

Detalle completo en `docs/08-modelo-tareas-reminders.md`.

| # | Decisión | Valor | Razón |
|---|---|---|---|
| 47 | Tres entidades | **Materias · Reminders · Tareas** | Un parcial no se "hace", ocurre. Meterlo junto a "comprar cuadernos" era un error de modelo |
| 48 | El tipo lo determina la entrada | Siri → tarea · tocar el calendario → reminder · formulario → materia | **El usuario nunca elige el tipo.** Preguntarlo sería la fricción que mató Notion |
| 49 | Reminders sin completado | **No se marcan como hechos.** Pasa la fecha y quedan listos | Elimina un estado y la pregunta "¿lo marqué?". Un reminder vencido no es deuda: baja al histórico sin rojo |
| 50 | Relación tarea → reminder | Opcional, nunca obligatoria | Es donde está el valor: "este parcial es en 6 días y no tiene ninguna tarea planificada" |
| 51 | Tareas sin reminder | **Ciudadanas de primera** | La mayoría de capturas por Siri no tendrán reminder. Su vista nunca debe verse como cajón de sobras |
| 52 | Materias = reservar espacio | Fondo gris, con interruptor para ocultarlas al planificar | No son contenido: son ausencia de tiempo disponible |
| 53 | Vista de mes | **Solo reminders.** Sin tareas ni materias | Responde "¿qué se me viene encima?", que es para lo que usaba el Calendar del iPhone |
| 54 | Carga del horario | Formulario de **una semana** que se replica **mínimo 5 meses** | Ya soportado por `schedule_templates` con `active_from`/`active_until` |
| 55 | Orden de Inicio | ~~Hoy · De ayer · Esta semana · racha~~ → **sustituida por la 74** | Lo primero que ves debe ser lo que puedes hacer ahora, no la deuda |
| 56 | Triage de "de ayer" | Hoy → sube a hoy · Otro día → selector · **Quitar → vuelve a Tareas, no se borra** | Sostiene "nada se pierde en silencio" |
| 57 | Reminder en la notificación | El reminder manda: las tareas se recortan para que quepa, nunca al revés | Con 88 caracteres, un parcial mañana es lo más importante del día |
| 58 | Nombres de las vistas | `dia.html` · `semana.html` · `mes.html`, un archivo por vista | El `semana.html` de FD era en realidad la vista Día. Mapear archivo↔vista hace el sistema legible |
| 59 | Semana en el teléfono | **Siete filas, una por día**, con reminders y títulos de tareas. Sin rejilla de horas | La vista Semana no responde "¿qué hago a las 3?" sino "¿cómo reparto el trabajo?", y eso no necesita horas. La rejilla por horas vive en Día y en escritorio |
| 60 | Anticipación del aviso | **1 día por defecto**, editable por reminder | Con 6 días, el mismo parcial encabeza seis notificaciones seguidas y a partir de la tercera es ruido |
| 61 | Reminder preparado no avisa | Si todas sus tareas están hechas, **no encabeza la notificación** | Estar preparado es la señal de que no hace falta avisar. Gratis en código, y es la diferencia entre un aviso útil y una alarma repetida |
| 62 | Reminders fuera del triage dominical | No se posponen ni se quitan. En el paso 2 aparecen **solo de lectura** | Un parcial no se pospone. Con botones "Otro día / Quitar", el domingo volvería a ser una factura |

## Color y calendario (2026-09-12, tras revisar los comps de FD2)

El usuario aportó ocho referencias visuales, guardadas en `briefs/ref/`.
Detalle del encargo en `briefs/FD3-calendario-color.md`.

| # | Decisión | Valor | Razón |
|---|---|---|---|
| 63 | Color por entidad | **Tareas azul marino · Materias verde · Reminders ámbar.** El color vive en la barra, el punto, el banderín o el fondo tintado — **nunca en el texto** | Petición explícita del usuario: "que estén ligadas a colores, no solo el texto que representa". Texto amarillo sobre blanco no llega a 2:1, así que el color no puede ser el texto |
| 64 | Color **y** forma, no color solo | La casilla (tarea) y el banderín (reminder) se mantienen. El color refuerza | Funciona para daltonismo y funciona de reojo, que es como se usa esta app |
| 65 | El acento cambia | **El acento del sistema pasa a ser el azul marino de tareas.** El petróleo `#0E6F66` desaparece | Si materias son verdes, verde deja de significar "esto se toca". La acción principal en esta app es una tarea. Cuatro colores pasan a tres |
| 66 | Los contextos pierden el color | Quedan como texto (`Cursos`, `Personal`), sin punto de color | Tres colores de entidad + seis de contexto = cada fila un arcoíris y ninguno significa nada. **Un solo sistema de color por pantalla** |
| 67 | Navegación del calendario | **Tres niveles: Mes → Semana → Día**, con botón de subir nivel al estilo iOS (`‹ Septiembre`) y flechas para moverse dentro del nivel | Referencias 10 y 11. El mismo gesto en los tres niveles: la etiqueta cambia, la cabecera no |
| 68 | Vista Día | Tira de 7 días arriba + **riel de horas a la izquierda**, bloques a la derecha | Referencias 08 y 09. La tira navega la semana sin salir del día |
| 69 | Vista Semana | ~~**El plan semanal completo**: tareas, reminders y materias juntos, en siete filas~~ **Sustituida por la #79** (2026-10-05) | Matiza la #59, que dejaba las materias fuera. Palabras del usuario: "que se muestre el plan semanal completo" |
| 70 | El "+" del calendario **sí** pregunta | Al añadir desde el calendario se elige entre tarea y reminder | Matiza la #48. Esa regla protege **la captura** (Siri, módulo Tareas), donde la fricción mata. Planificar sobre el calendario es un momento deliberado: ahí preguntar cuesta un toque y evita ambigüedad |
| 71 | Planificar = elegir de lo ya capturado | Al añadir una tarea en el calendario, lo primero que se ve es **la lista de tareas capturadas y nunca planificadas**. Crear una nueva también se puede, en el mismo sitio | Es el puente que le faltaba al producto: lo que capturaste por Siri vuelve a aparecer justo cuando estás decidiendo la semana |
| 72 | "Se me corrió el día" se elimina | Fuera de `inicio.html` | El usuario no entendió el botón, y al preguntarlo dio la razón correcta: "al final del día es que uno ve qué tareas hizo y cuáles no". El balance ya lo hace el repaso de la noche y el triage de "De ayer" |
| 73 | "Lo que viene" sale del calendario | Vive en el módulo Tareas, junto a la lista de reminders | El calendario responde "cuándo"; la lista responde "qué sigue". Mezclarlas duplicaba la información en dos sitios |

## Corrección de coherencia (2026-09-12, encontrada al construir F0)

| # | Decisión | Valor | Razón |
|---|---|---|---|
| 74 | Orden de Inicio, definitivo | **Hoy → Esta semana (reminders) → De ayer**, con la racha en el encabezado junto a la fecha | Sustituye a la 55. Es lo que el usuario pidió, lo que se dibujó en FD3 y lo que él validó desde el iPhone. La 55 había quedado con el texto viejo y F1 la iba a leer para construir esa pantalla |
| 75 | `--line-control` | Borde de control a **3.35:1**, separado de `--line` (separación de filas, 1.25:1) | Un borde que es la única señal de que algo es un control es un indicador no textual y necesita 3:1 (WCAG 1.4.11). Toda casilla y todo campo de FD y FD2 lo incumplían. Hallazgo del worker de FD3, no del coordinador |
| 76 | El preset de Tailwind 3 se queda | Se carga con `@config` desde `globals.css`. **No se traduce a bloques `@theme` de Tailwind 4** | Traducir a mano un archivo que ya funciona, y que lleva dentro los ratios de contraste medidos, solo crea ocasiones de perder un token por el camino |

## Entrada a la app (2026-09-13, tras dos fallos reales del correo)

| # | Decisión | Valor | Razón |
|---|---|---|---|
| 77 | Cómo se entra | **Entrar con Google.** El correo queda como salida de emergencia, discreta | El correo falló dos veces por razones estructurales: el escáner de Gmail gasta el enlace de un solo uso antes de que el usuario lo abra (verificado: enviado 01:32:14, consumido 01:32:30, sin sesión), y Supabase no deja editar la plantilla para mandar un código sin montar un SMTP propio. Montar un servicio de correo entero para una app que solo lo usa para entrar era desproporcionado. En el iPhone la sesión de Google ya está abierta: entrar es un toque |
| 78 | El correo no desaparece | Botón discreto: *"Entrar con un enlace al correo"* | Si la configuración de Google se rompe, el usuario no se queda encerrado fuera de sus propios datos. Es una salida de emergencia, no una segunda opción que sopesar cada vez |
| 79 | Materias fuera del calendario (2026-10-05) | **Mes, Semana y Día muestran solo reminders y tareas.** En Día las clases son una franja gris *"En clase"*, sin nombre ni toque. El horario vive en **Inicio**: sección *"Clases de hoy"* bajo *Lo siguiente* (si hoy no hay, la próxima), con hora, aula y la clase en curso o la siguiente resaltada; *Ver horario* abre `/clases`, la semana entera, con *Editar* → `/horario`. (Primero fue una 4.ª pestaña del Calendario; el usuario la movió a Inicio el mismo día: *"como es algo esencial, sería bueno tenerlo en la parte de inicio"*.) Las notificaciones siguen contando con las clases | Con el horario real cargado, las materias tapaban lo que se planifica. Palabras del usuario: *"en esta vista simplemente se mostrarían los reminders y las tareas"*. Sustituye a la #69 y matiza la #53: el mes conserva las tareas |
| 80 | Asistente "¿Dónde lo pongo?" (2026-10-05) | **Integrado en la app, en `/planear`, con Gemini gratis** (`gemini-3.8-flash`, respaldo 3.5-flash y 3.5-flash-lite). Le dices qué quieres hacer; el **código** calcula tus huecos libres de 14 días (clases, tareas con hora y reminders con hora, con 10 min de margen) y Gemini solo elige entre ellos y propone 1–3 alternativas. Cada sesión se valida contra los huecos reales. **Nada se guarda sin tu toque**: *Ponerlo así* crea tareas planificadas con bloque y aviso 15 min antes. Acceso: botón *Planear* en Inicio y en Añadir | El usuario quería una IA con su contexto. Un chat libre es *pull* e inventa huecos; Hermes/OpenRouter exige servidor 24/7 y su cupo gratis es menor. Después: Telegram (bot propio sobre el mismo motor) y el ritual del domingo |
| 81 | Asistente: reglas por código, no solo por prompt (2026-10-05) | Cada respuesta trae `intent` (`plan`, `question`, `edit`, `off_topic`, `unclear`); **`validate.ts` borra las propuestas si no es `plan`**, y descarta sesiones fuera de huecos reales. La agenda va entre `<agenda>` como datos, no instrucciones. Conversación de hasta 8 turnos (ajustes tipo *"mejor en las mañanas"*), saneada en servidor. `npm run eval:plan`: 8 preguntas trampa contra la agenda real (8/8 el 2026-10-05); no va en `verify` porque gasta cupo | El usuario pidió que el asistente sepa cuándo le hablan de otra cosa y qué contexto tiene. Lo que importa (no inventar, no tocar lo existente) no puede depender de que el modelo obedezca |
| 82 | Asistente: visible, con lo hecho y en el domingo (2026-10-07) | **Botón *Planear* fijo** en la cabecera de Inicio y en la barra lateral (antes solo salía con el día vacío). El contexto suma **lo que cerró en los 14 días anteriores** (título, día, minutos) para seguir su ritmo y no proponer lo ya hecho. **El ritual del domingo tiene un paso 4, *Para tu semana***: el asistente pregunta solo al abrir el paso y propone hasta 3 sugerencias distintas (prioridad: preparar un parcial cercano, seguir lo que viene haciendo, avanzar un pendiente sin fecha), cada una se pone con un toque; se le puede pedir otra cosa. El servidor descarta sesiones fuera de la semana y las que se pisan entre sugerencias | El usuario: *"falta el botón para ir al chat con la IA… que intervenga en el ritual del domingo y me recomiende cosas para la semana"*. Una llamada por visita al paso cuida el cupo gratis (20/día) |
| 83 | Asistente: le da hora a lo que ya tienes (2026-10-07) | Cada tarea abierta sin hora va en el contexto con un id corto (**T1, T2…**), también las **atrasadas**. Si una sesión *es* esa tarea, el modelo pone su id; el código le pone el **título real**, una sola vez por propuesta y **nunca después del parcial del que cuelga**. *Ponerlo* **actualiza esa tarea** (fecha, minutos, bloque y aviso) en vez de crear otra: conserva su reminder. En la propuesta se ve *"Ya la tenías anotada"*. En el ritual, dos sugerencias quedan a ≥15 min (el margen de 10 redondeado) para poder ponerlas las dos | Encontrado al validar en producción: el paso 4 proponía *"Leer capítulo 3"*, que ya era un paso del parcial, y aceptarlo creaba una copia suelta sin reminder. Duplicar es perder en silencio (regla 5) |

## Bot académico (2026-12-13, encargo `Encargo-Organizer-Bot.md`)

Un bot en Orca, en la computadora del usuario, lee Módulo 7 y Zona U y
alimenta Organizer. Contrato completo en `docs/09-bot-academico.md`.
Las preguntas 1, 2, 3 y "ya cargadas" las respondió el usuario; el resto se
decidió con su mismo criterio.

| # | Decisión | Valor | Razón |
|---|---|---|---|
| 84 | Entrada y seguridad | **`/api/bot` en Vercel, con su propio token** (`orgbot_…`). Se genera, cambia y revoca en **Ajustes → Bot académico**; la base guarda solo su SHA-256 en `profiles.bot_token_hash`. El bot lo lee de `ORGANIZER_BOT_TOKEN` en la computadora | El bot nunca tiene la clave de servicio: la usa el servidor y solo a través de las reglas de `lib/bot/sync.ts`. Separado de `CAPTURE_TOKEN`: un token no sirve en la entrada del otro, y revocar es instantáneo, sin redeploy |
| 85 | Contrato | **Una sola dirección**: `GET` consulta, `POST` carga en lote materias y reminders. Cada cosa con una **clave estable** (`key`: id de Módulo 7, o materia + evaluación) | Idempotente: mandar lo mismo dos veces no crea nada. Un lote de 30 al inicio del semestre es una llamada |
| 86 | Origen visible | **No se distingue en la interfaz.** Internamente, `source = 'bot' \| 'manual'` | Respuesta del usuario: "No distinguir". Un solo sistema visual |
| 87 | Fechas estimadas | El bot pone la **fecha probable** (el día de clase de esa semana) y una etiqueta (`date_label`, "Semana 5"). En la app: *"Parcial 2 · Semana 5 aprox."*; los avisos dicen *"aprox."*. Cuando Módulo 7 publica la fecha exacta, el bot la corrige, se quita la marca y llega el cambio | Respuesta del usuario. Un reminder exige fecha; inventar una exacta sería mentir |
| 88 | Cómo se identifica una materia | Por `contexts.external_id` (la clave del curso). Las materias que ya existen se **enlazan** (`link_to`) sin cambiarlas; el horario cuelga de `context_id` | `contexts` es la materia; `schedule_templates` es su horario. Enlazar en vez de crear evita tener "Inglés" dos veces |
| 89 | Horario existente | **Lo completa**: el bot solo carga clases de materias que no tengan ninguna tuya. Nunca toca las tuyas; si no coinciden, te llega un aviso. Guardar `/horario` convierte todo en tuyo | Respuesta del usuario |
| 90 | Lo ya cargado a mano | El bot lo **reconoce y lo enlaza** (`external_id`, invisible) para no duplicarlo, pero **no cambia nada**: ni fecha ni notas. Si Módulo 7 dice otra fecha o la cancela, te llega un aviso con las dos fechas y decides tú | Respuesta del usuario. "Lo mío es intocable" |
| 91 | Editar algo del bot | **Pasa a ser tuyo** (`source = 'manual'`) y desde ahí aplica la 90. Editar uno cancelado lo reactiva | Si lo tocaste, es porque te importa así. El bot no puede pisar una corrección tuya |
| 92 | Borrar algo del bot | **No vuelve.** Un trigger lo apunta en `bot_dismissed` | Si el bot lo recreara, borrar no serviría de nada |
| 93 | Cancelaciones | **No se borran**: `cancelled_at`. Salen de los avisos, del asistente, de Inicio y del ritual; se ven como *"cancelada"* (tachado en el detalle) en calendario y Pendientes. **Las tareas colgadas se quedan**; el aviso dice cuántas tienes y el detalle te deja decidir | Regla 5: nada se pierde en silencio. Si desaparece de Módulo 7, el bot la manda como cancelada |
| 94 | Sin duplicados al crear | Si ya tienes un reminder parecido (misma materia, ±14 días), la entrada responde `needs_link` con los candidatos y **no crea nada**. El bot elige: `link_to` (es ese) o `create: true` (es otro) | El servidor no adivina por el título: el bot (un modelo) compara mejor, y el servidor garantiza que no se cree a ciegas |
| 95 | Sin spam | Cada cambio del bot es una fila en `bot_events`; el despachador los cuenta **juntos en una sola notificación**, en la ventana de la mañana o de la noche (*"30 evaluaciones nuevas · Próximas: …"*). **"Sin preparar" se agrupa**: varios el mismo día van en una notificación (vale también para los tuyos). Los reminders del bot no traen aviso de minutos antes | Al inicio del semestre llegan 30 de golpe. Una ráfaga se ignora, y lo que se ignora iOS lo esconde |
| 96 | Qué datos entran | **El bot no crea tareas.** Las notas las arma el servidor con peso (%), puntos sobre 20, individual/grupo, un detalle corto (≤200) y el enlace https a Módulo 7. No hay campo de notas libres | Las notas del usuario no tienen por dónde entrar, y lo que el bot no debe hacer se impide por código |

## Servidor MCP de Organizer (2026-12-20)

Para que PanaUcab (y cualquier otro asistente en Orca) use herramientas claras
en vez de llamadas HTTP manuales a `/api/bot`, Organizer expone un servidor
MCP general. Guía operativa en `docs/10-mcp-organizer.md`.

| # | Decisión | Valor | Razón |
|---|---|---|---|
| 97 | Transporte y conexión desde Orca | **Endpoint Streamable HTTP sin estado en `/api/mcp` (Vercel) + lanzador local por stdio (`web/mcp/organizer-mcp.mjs`)** | `orca bot tools add <comando>` no permite pasar cabeceras `Authorization: Bearer`. El puente local (Node puro, cero dependencias npm) lee `ORGANIZER_BOT_TOKEN` del entorno de Windows y reenvía JSON-RPC 2.0 por HTTPS a Vercel. La clave de servicio de Supabase nunca sale del servidor |
| 98 | Autenticación del MCP | **Reutiliza `ORGANIZER_BOT_TOKEN`** (`profiles.bot_token_hash`, prefijo `orgbot_…`) | Mismo cliente (el bot), mismo alcance de escritura y revocación inmediata en un clic desde **Ajustes → Bot académico** para `/api/bot` y `/api/mcp` a la vez. Evita duplicar tokens, no exige variables nuevas en Vercel ni cambios de esquema o UI, y sigue aislado de `CAPTURE_TOKEN` (Siri) |
| 99 | Alcance de herramientas MCP | **Lectura completa** (resumen, materias y horario, reminders, tareas, calendario, recursos y estado de sincronización); **escritura limitada** a materias, horario y reminders del bot por clave estable (`key`) | Reutiliza `parsePayload` y `syncBotBatch` de `web/src/lib/bot/` sin duplicar reglas: el servidor impide por código tocar filas con `owner: "user"`, crear tareas (`items`) o borrar registros, y garantiza idempotencia al repetir una carga. Organizer sigue siendo una app general, sin pantallas universitarias |
