/**
 * ensureUserDoc — self-only callable that seeds the caller's users/{uid}
 * mirror and `role: 'user'` custom claim on first sign-in.
 *
 * Replaces the 1st-gen `onUserCreate` auth trigger: Cloud Functions Gen 1
 * has no Node 24 runtime, and the only 2nd-gen auth hook
 * (`beforeUserCreated`) needs the Identity Platform upgrade, which was
 * rejected (spec 008 DD-1). The client calls this once per sign-in when
 * its users/{uid} snapshot shows no mirror (modules/auth.ts).
 *
 * Sequence:
 *   1. App Check enforced in production (relaxed under FUNCTIONS_EMULATOR).
 *   2. Caller must be authenticated. No input.
 *   3. Mirror exists → no-op. This also covers owners seeded by the
 *      bootstrap CLI, so their role is never overwritten.
 *   4. The uid has an `account-status` audit entry with toStatus
 *      'deleted' → failed-precondition. A delete that stopped part-way
 *      (mirror gone, Auth user left) must not be resurrected as a fresh
 *      account; the /account orphan panel lets the member finish it.
 *   5. Set the claim, then create the mirror. `create` fails if a
 *      concurrent call (a second tab) won the race, which is a no-op.
 *
 * Failure modes:
 *   - unauthenticated: no caller
 *   - failed-precondition: the account was deleted
 */

import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';

if (getApps().length === 0) {
  initializeApp();
}

const isEmulator = process.env['FUNCTIONS_EMULATOR'] === 'true';

/** gRPC ALREADY_EXISTS, raised by DocumentReference.create on an existing doc. */
const ALREADY_EXISTS = 6;

export const DELETED_ACCOUNT_REASON = 'account-deleted';

export interface EnsureUserDocResult {
  ok: true;
  created: boolean;
}

export async function handleEnsureUserDoc(req: CallableRequest<unknown>): Promise<EnsureUserDocResult> {
  if (!req.auth) {
    throw new HttpsError('unauthenticated', 'Sign in required.');
  }
  const uid = req.auth.uid;
  const db = getFirestore();
  const userRef = db.doc(`users/${uid}`);

  if ((await userRef.get()).exists) {
    return { ok: true, created: false };
  }

  const deleted = await db
    .collection('audit')
    .where('targetUid', '==', uid)
    .where('toStatus', '==', 'deleted')
    .limit(1)
    .get();
  if (!deleted.empty) {
    throw new HttpsError('failed-precondition', 'This account was deleted.', {
      reason: DELETED_ACCOUNT_REASON,
    });
  }

  const adminAuth = getAuth();
  const user = await adminAuth.getUser(uid);
  await adminAuth.setCustomUserClaims(uid, { role: 'user' });

  try {
    await userRef.create({
      uid,
      email: user.email ?? null,
      displayName: user.displayName ?? null,
      photoURL: user.photoURL ?? null,
      role: 'user',
      status: 'active',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      lastSignInAt: FieldValue.serverTimestamp(),
    });
  } catch (e) {
    if ((e as { code?: unknown }).code === ALREADY_EXISTS) {
      return { ok: true, created: false };
    }
    throw e;
  }
  return { ok: true, created: true };
}

export const ensureUserDoc = onCall(
  {
    enforceAppCheck: !isEmulator,
    region: 'us-central1',
  },
  handleEnsureUserDoc,
);
