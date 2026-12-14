'use client';

/* ============================================================================
   Organizer · El token del bot, a la vista una sola vez

   Se muestra al generarlo y no se vuelve a poder ver: la base solo guarda su
   huella. Por eso el botón de copiar está al lado y el aviso lo dice claro.
   ========================================================================= */

import { useState, useTransition } from 'react';
import { generateBotTokenAction, revokeBotTokenAction, type BotTokenResult } from './actions';

export function TokenPanel({ active, createdLabel }: { active: boolean; createdLabel: string | null }) {
  const [result, setResult] = useState<BotTokenResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const [isActive, setActive] = useState(active);

  const run = (action: () => Promise<BotTokenResult>, activeAfter: boolean) =>
    start(async () => {
      setCopied(false);
      const next = await action();
      setResult(next);
      if (next.ok) setActive(activeAfter);
    });

  const copy = async () => {
    if (!result?.token) return;
    try {
      await navigator.clipboard.writeText(result.token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="io-group">
        <div className="io-field io-field--row">
          <span className="io-field__label">Estado</span>
          <span style={{ fontSize: 15, color: 'var(--io-label-2)' }}>
            {isActive ? (result?.token ? 'Activo · recién creado' : 'Activo' + (createdLabel ? ' · desde ' + createdLabel : '')) : 'Sin token'}
          </span>
        </div>
      </div>

      {result?.token ? (
        <div className="io-group" style={{ padding: 14 }}>
          <p style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--io-label-2)', lineHeight: 1.4 }}>
            Cópialo ahora: no se vuelve a mostrar. Guárdalo en tu computadora en la variable{' '}
            <code>ORGANIZER_BOT_TOKEN</code>. No lo pegues en ningún chat.
          </p>
          <code
            style={{
              display: 'block',
              wordBreak: 'break-all',
              fontSize: 13,
              padding: '10px 12px',
              borderRadius: 10,
              background: 'var(--io-fill, rgb(120 120 128 / .12))',
              userSelect: 'all',
              WebkitUserSelect: 'all',
            }}
          >
            {result.token}
          </code>
          <button
            type="button"
            onClick={copy}
            className="in-btn io-press"
            style={{ width: '100%', minHeight: 44, borderRadius: 12, marginTop: 10, fontWeight: 600 }}
          >
            {copied ? 'Copiado' : 'Copiar'}
          </button>
        </div>
      ) : null}

      <button
        type="button"
        disabled={pending}
        onClick={() => run(generateBotTokenAction, true)}
        className="in-btn in-btn--pri io-press"
        style={{ width: '100%', minHeight: 46, borderRadius: 14, fontWeight: 600, fontSize: 16 }}
      >
        {pending ? 'Un momento…' : isActive ? 'Cambiar el token' : 'Generar token'}
      </button>

      {isActive ? (
        <button
          type="button"
          disabled={pending}
          onClick={() => run(revokeBotTokenAction, false)}
          className="in-btn io-press"
          style={{ width: '100%', minHeight: 44, borderRadius: 14, fontWeight: 600, color: 'var(--io-danger, #FF3B30)' }}
        >
          Revocar
        </button>
      ) : null}

      {result && !result.token ? (
        <p aria-live="polite" style={{ fontSize: 13, textAlign: 'center', margin: 0, color: 'var(--io-label-2)' }}>
          {result.message}
        </p>
      ) : null}
    </div>
  );
}
