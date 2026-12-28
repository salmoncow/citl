/**
 * User seed service — calls the ensureUserDoc callable, which creates the
 * caller's users/{uid} mirror and `role: 'user'` claim on first sign-in.
 *
 * Imported dynamically by modules/auth.ts only when a signed-in user's
 * mirror is missing, so firebase/functions stays out of the main bundle.
 */

import { callable } from '@/infrastructure/functions';

interface EnsureUserDocResult {
  ok: true;
  created: boolean;
}

/** Returns true when the server created the mirror (so the claim is new). */
export async function ensureUserDoc(): Promise<boolean> {
  const fn = callable<null, EnsureUserDocResult>('ensureUserDoc');
  const { data } = await fn(null);
  return data.created;
}
