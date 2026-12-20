/* ============================================================================
   Organizer · Autenticación del bot (compartida por /api/bot y /api/mcp)

   Valida `Authorization: Bearer <token>` contra `profiles.bot_token_hash`
   (SHA-256). El token lo genera y revoca el usuario en Ajustes → Bot
   académico (`orgbot_…`) y nunca se guarda en claro.
   ========================================================================= */

import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/supabase/database.types';
import type { BotOwner } from '@/lib/bot/sync';
import { BOT_TOKEN_PREFIX, hashBotToken } from '@/lib/bot/token';
import { DEFAULT_TIMEZONE } from '@/lib/profile';

/** Extrae el Bearer token si cumple el formato esperado; `null` si falta o no cuadra. */
export function extractBotBearerToken(authorizationHeader: string | null | undefined): string | null {
  const header = authorizationHeader ?? '';
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token.startsWith(BOT_TOKEN_PREFIX) || token.length < 40 || token.length > 200) return null;
  return token;
}

/** Valida el token contra `profiles.bot_token_hash` y devuelve el dueño. */
export async function authenticateBotHeader(
  admin: SupabaseClient<Database>,
  authorizationHeader: string | null | undefined
): Promise<BotOwner | null> {
  const token = extractBotBearerToken(authorizationHeader);
  if (!token) return null;

  const { data } = await admin
    .from('profiles')
    .select('id, timezone')
    .eq('bot_token_hash', hashBotToken(token))
    .maybeSingle();

  return data ? { id: data.id, timezone: data.timezone || DEFAULT_TIMEZONE } : null;
}
