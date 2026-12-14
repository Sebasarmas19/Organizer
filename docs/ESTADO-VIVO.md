# Estado vivo

> **Para una sesión nueva.** Qué hay corriendo *ahora mismo*.

Última actualización: 2026-12-13

## No hay workers activos

Los workers de F1, F2 y F3 (run `run_93b5e4d5ebc5`) están cerrados y fusionados
en `main`. No hay worktrees en uso.

El 2026-09-27 una sesión de Claude Code revisó el proyecto entero e implementó
lo que faltaba para usarlo a diario (detalle en `docs/PENDIENTES.md`). Está
en `main` (PR #1) y desplegado en https://organizer-sebas-projects1901.vercel.app.

## Despliegue

Detalle en `docs/PENDIENTES.md` § 2.

## Bot académico (2026-12-13)

Una sesión de Claude Code implementó la entrada del bot académico
(`/api/bot`, decisiones #84–#96, `docs/09-bot-academico.md`). La migración
`academic_bot_entry` ya está aplicada en Supabase (columnas nuevas con valor
por defecto). Desplegado en producción el 2026-12-13 (commit `b56e6bc`).
Falta: generar el token en Ajustes → Bot académico y pasarle al bot
`docs/nota-para-el-bot.md`.

