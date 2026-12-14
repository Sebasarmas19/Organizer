'use server';

/* ============================================================================
   Organizer · Ajustes · Token del bot académico

   Generar: crea un token nuevo, guarda solo su SHA-256 y lo devuelve UNA vez.
   El anterior deja de servir en ese mismo instante (cambiarlo = generar otro).
   Revocar: borra el hash; el bot recibe 401 desde la siguiente llamada.

   Con el cliente CON SESIÓN: RLS (`own profile`) impide tocar otro perfil.
   ========================================================================= */

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { generateBotToken, hashBotToken } from '@/lib/bot/token';

export type BotTokenResult = { ok: boolean; token?: string; message: string };

export async function generateBotTokenAction(): Promise<BotTokenResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: 'Tu sesión caducó. Vuelve a entrar.' };

  const token = generateBotToken();
  const { error } = await supabase
    .from('profiles')
    .update({ bot_token_hash: hashBotToken(token), bot_token_created_at: new Date().toISOString() })
    .eq('id', user.id);
  if (error) return { ok: false, message: 'No se pudo guardar el token.' };

  revalidatePath('/ajustes/bot');
  return { ok: true, token, message: 'Token nuevo. El anterior ya no sirve.' };
}

export async function revokeBotTokenAction(): Promise<BotTokenResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: 'Tu sesión caducó. Vuelve a entrar.' };

  const { error } = await supabase
    .from('profiles')
    .update({ bot_token_hash: null, bot_token_created_at: null })
    .eq('id', user.id);
  if (error) return { ok: false, message: 'No se pudo revocar.' };

  revalidatePath('/ajustes/bot');
  return { ok: true, message: 'Revocado. El bot ya no puede entrar.' };
}
