/* ============================================================================
   Organizer · Cómo se nombra un reminder en listas y calendario

   Dos estados que llegan con el bot académico (docs/09-bot-academico.md):
   · Fecha aproximada ("semana 5"): `Parcial 2 · Semana 5 aprox.`
   · Cancelada: `Parcial 2 · cancelada`. No se borra (regla 5): se ve.

   El origen (bot o tú) NO se muestra: decisión #86.
   Solo para mostrar. Los formularios de edición leen el título sin decorar.
   ========================================================================= */

export type LabelledReminder = {
  title: string;
  date_estimated?: boolean | null;
  date_label?: string | null;
  cancelled_at?: string | null;
};

/* Columnas que hay que pedir para poder decorar, escritas literales en cada
   `select` (si se concatenan, supabase-js pierde los tipos):
   `date_estimated, date_label, cancelled_at` */

export function reminderDisplayTitle(r: LabelledReminder): string {
  if (r.cancelled_at) return r.title + ' · cancelada';
  if (r.date_estimated) return r.title + ' · ' + (r.date_label ?? 'fecha') + ' aprox.';
  return r.title;
}

/** Devuelve la misma fila con el título listo para mostrar. */
export function withDisplayTitle<T extends LabelledReminder>(r: T): T {
  return { ...r, title: reminderDisplayTitle(r) };
}
