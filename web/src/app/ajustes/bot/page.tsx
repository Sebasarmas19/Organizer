/* ============================================================================
   Organizer · Ajustes · Bot académico

   El bot que lee Módulo 7 y Zona U entra por /api/bot con su propio token.
   Aquí se genera, se cambia y se revoca. Contrato: docs/09-bot-academico.md
   ========================================================================= */

import Link from 'next/link';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Icon } from '@/components/Icon';
import { TabBar } from '@/components/fd4/TabBar';
import { DeskSidebar } from '@/components/fd4/DeskSidebar';
import { getTodayString } from '@/lib/date-utils';
import { DEFAULT_TIMEZONE } from '@/lib/profile';
import { TokenPanel } from './TokenPanel';

export const metadata: Metadata = { title: 'Bot académico · Organizer' };

export const dynamic = 'force-dynamic';

export default async function BotSettingsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/entrar');

  const { data: profile } = await supabase
    .from('profiles')
    .select('timezone, bot_token_hash, bot_token_created_at')
    .eq('id', user.id)
    .maybeSingle();

  const timezone = profile?.timezone ?? DEFAULT_TIMEZONE;
  const createdLabel = profile?.bot_token_created_at
    ? new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', timeZone: timezone }).format(
        new Date(profile.bot_token_created_at)
      )
    : null;

  return (
    <div className="fd-app">
      <DeskSidebar active="ajustes" todayStr={getTodayString(timezone)} />

      <main className="fd-screen" style={{ paddingBottom: 'calc(var(--tab-bar-h) + var(--space-6))' }}>
        <div style={{ maxWidth: 540, margin: '0 auto', width: '100%', padding: '12px 16px 40px' }}>
          <div style={{ marginBottom: 12 }}>
            <Link href="/ajustes" className="pl-back" data-back="true">
              <Icon name="chevron-left" size="sm" />
              Ajustes
            </Link>
          </div>

          <header style={{ marginBottom: 16 }}>
            <h1 className="fd-h1" style={{ fontSize: 26, fontWeight: 700, margin: '0 0 6px' }}>Bot académico</h1>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--io-label-2)', lineHeight: 1.4 }}>
              Lee Módulo 7 y Zona U desde tu computadora y carga aquí tus materias, parciales y entregas.
            </p>
          </header>

          <span className="io-form__label" style={{ margin: '20px 0 8px 4px', display: 'block' }}>
            Token de acceso
          </span>
          <TokenPanel active={Boolean(profile?.bot_token_hash)} createdLabel={createdLabel} />

          <span className="io-form__label" style={{ margin: '28px 0 8px 4px', display: 'block' }}>
            Qué puede hacer
          </span>
          <ul style={{ margin: 0, padding: '0 4px 0 22px', fontSize: 14, lineHeight: 1.5, color: 'var(--io-label-2)' }}>
            <li>Crear y actualizar materias y evaluaciones que él cargó.</li>
            <li>Nunca cambia ni borra lo que creaste tú, ni crea tareas.</li>
            <li>Si editas algo que cargó el bot, pasa a ser tuyo y ya no lo toca.</li>
            <li>Si borras algo que cargó, no lo vuelve a crear.</li>
            <li>Los cambios llegan juntos en una sola notificación.</li>
          </ul>
        </div>
      </main>

      <TabBar />
    </div>
  );
}
