/**
 * Function unit tests for the ensureUserDoc callable, which replaced the
 * 1st-gen onUserCreate auth trigger.
 *
 * Each test uses a unique uid so we don't need to clear emulator state
 * between tests — sidesteps fragile clearAuth/clearFirestore behavior.
 */

import { beforeAll, expect, it } from 'vitest';
import { adminAuth, adminDb, callableRequest, loadEnsureUserDoc } from './_helpers.js';

let mod: Awaited<ReturnType<typeof loadEnsureUserDoc>>;

beforeAll(async () => {
  mod = await loadEnsureUserDoc();
});

let counter = 0;
const newUid = (): string => `eud-${Date.now()}-${++counter}`;
const call = (uid: string | null) => mod.handleEnsureUserDoc(callableRequest({ uid, data: null }));

it('rejects an unauthenticated caller', async () => {
  await expect(call(null)).rejects.toMatchObject({ code: 'unauthenticated' });
});

it('seeds the mirror and the role claim for a new user', async () => {
  const uid = newUid();
  await adminAuth().createUser({ uid, email: `${uid}@example.com`, displayName: 'New Member' });

  await expect(call(uid)).resolves.toEqual({ ok: true, created: true });

  const mirror = (await adminDb().doc(`users/${uid}`).get()).data();
  expect(mirror).toMatchObject({
    uid,
    email: `${uid}@example.com`,
    displayName: 'New Member',
    photoURL: null,
    role: 'user',
    status: 'active',
  });
  expect(mirror?.['createdAt']).toBeDefined();
  expect((await adminAuth().getUser(uid)).customClaims).toEqual({ role: 'user' });
});

it('handles missing email/displayName/photoURL gracefully', async () => {
  const uid = newUid();
  await adminAuth().createUser({ uid });
  await call(uid);

  const mirror = (await adminDb().doc(`users/${uid}`).get()).data();
  expect(mirror?.['role']).toBe('user');
  expect(mirror?.['email']).toBeNull();
  expect(mirror?.['displayName']).toBeNull();
  expect(mirror?.['photoURL']).toBeNull();
});

it('is idempotent — does not overwrite an existing mirror or its claim', async () => {
  const uid = newUid();
  await adminAuth().createUser({ uid, email: `${uid}@example.com` });
  await adminAuth().setCustomUserClaims(uid, { role: 'admin' });
  await adminDb().doc(`users/${uid}`).set({ uid, role: 'admin', displayName: 'Existing' });

  await expect(call(uid)).resolves.toEqual({ ok: true, created: false });

  const mirror = (await adminDb().doc(`users/${uid}`).get()).data();
  expect(mirror?.['role']).toBe('admin');
  expect(mirror?.['displayName']).toBe('Existing');
  expect((await adminAuth().getUser(uid)).customClaims).toEqual({ role: 'admin' });
});

it('creates one mirror when two calls race', async () => {
  const uid = newUid();
  await adminAuth().createUser({ uid });

  const results = await Promise.all([call(uid), call(uid)]);

  expect(results.every((r) => r.ok)).toBe(true);
  expect((await adminDb().doc(`users/${uid}`).get()).data()?.['role']).toBe('user');
});

it('refuses to recreate the mirror of a deleted account', async () => {
  const uid = newUid();
  await adminAuth().createUser({ uid });
  await adminDb().collection('audit').add({
    kind: 'account-status', actorUid: uid, targetUid: uid, fromStatus: 'active', toStatus: 'deleted',
  });

  await expect(call(uid)).rejects.toMatchObject({
    code: 'failed-precondition',
    details: { reason: mod.DELETED_ACCOUNT_REASON },
  });
  expect((await adminDb().doc(`users/${uid}`).get()).exists).toBe(false);
});
