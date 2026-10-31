'use client';

/* ============================================================================
   Organizer · Límite de error global para la aplicación
   Regla 5 ("la app nunca regaña") y regla 6 ("nada se pierde en silencio").
   Si Supabase no responde, falla la red o hay desfase de caché tras un
   despliegue, limpia las cachés obsoletas del Service Worker y se recupera
   automáticamente o permite reintentar de verdad.
   ========================================================================= */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

async function purgeStaleCaches() {
  if (typeof window === 'undefined') return;
  try {
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.update().catch(() => {})));
    }
  } catch {
    // Ignorar errores de limpieza de caché
  }
}

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    console.error('Error boundary capturó un fallo no controlado:', error);

    // Si es un fallo de chunk tras despliegue o primer fallo en esta ruta,
    // limpiar caché del Service Worker y recargar limpiamente una sola vez.
    if (typeof window !== 'undefined' && navigator.onLine !== false) {
      const key = `organizer:err-recover:${window.location.pathname}`;
      const lastRecover = Number(sessionStorage.getItem(key) || '0');
      const now = Date.now();
      if (now - lastRecover > 15_000) {
        try {
          sessionStorage.setItem(key, String(now));
        } catch {}
        purgeStaleCaches().finally(() => {
          window.location.reload();
        });
      }
    }
  }, [error]);

  const handleRetry = async () => {
    setRetrying(true);
    await purgeStaleCaches();
    try {
      router.refresh();
      reset();
    } catch {
      window.location.reload();
    }
  };

  const handleGoHome = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    await purgeStaleCaches();
    try {
      router.push('/');
      reset();
    } catch {
      window.location.replace(window.location.origin);
    }
  };

  return (
    <div className="fd-app">
      <main
        className="fd-screen"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '80vh',
          textAlign: 'center',
          padding: '1.5rem',
        }}
      >
        <h1 className="fd-h1" style={{ marginBottom: '0.75rem' }}>
          Algo no fue bien
        </h1>
        <p className="fd-sub" style={{ marginBottom: '1.5rem', maxWidth: '340px' }}>
          No se pudo conectar con el servidor en este momento. Tus datos y tareas están a salvo.
        </p>
        <div style={{ display: 'flex', gap: '0.75rem' }}>
          <button
            type="button"
            onClick={handleRetry}
            disabled={retrying}
            className="fd-pill fd-pill--brand"
            style={{ cursor: 'pointer', padding: '0.5rem 1.25rem' }}
          >
            {retrying ? 'Recargando…' : 'Reintentar'}
          </button>
          <Link
            href="/"
            onClick={handleGoHome}
            className="fd-pill"
            style={{ textDecoration: 'none', padding: '0.5rem 1.25rem' }}
          >
            Volver a Inicio
          </Link>
        </div>
      </main>
    </div>
  );
}
