/* ============================================================================
   Organizer · El token del bot académico

   Se genera en el servidor (32 bytes aleatorios), se muestra UNA vez al
   usuario y solo se guarda su SHA-256. Con el prefijo `orgbot_` se reconoce a
   simple vista y no se confunde con el token del Atajo de Siri.
   ========================================================================= */

import crypto from 'node:crypto';

export const BOT_TOKEN_PREFIX = 'orgbot_';

export function generateBotToken(): string {
  return BOT_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
}

export function hashBotToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}
