# Firestore Schema Reference

Last updated: 2026-10-06 (spec 011: email notifications)

---

## Overview

CITL uses a single Firebase project (`citl-baed2`). All application data lives in
Firestore. This document is the canonical reference for collection/document structure,
field types, access patterns, and key operational patterns.

**Data access layer:**

| Layer | File | Responsibility |
|-------|------|---------------|
| Repository | `src/repositories/score-repository.ts` | Raw Firestore ops; returns `Result<T>`; no business logic |
| Service | `src/services/score-service.ts` | Validation + business logic; 1-hr cache (5-min for latest week) |
| Repository | `src/repositories/user-repository.ts`, `profile-repository.ts` | `users/{uid}` reads + `lastSignInAt`; `profiles/{uid}` reads/writes (throw on error) |
| Service | `src/services/account-service.ts` | Profile validation + writes, account callables (`setAccountStatus`, `deleteAccount`) |
| Repository | `src/repositories/league-repository.ts`, `dependent-repository.ts` | Spec 009 league teams, proposals (read), registrations, link requests; dependents (throw on error) |
| Service | `src/services/member-league-service.ts` | Spec 009 validation + writes, `teamProposal` callable (lazy-loaded, not in app-services) |
| Repository / Service | `src/repositories/notification-repository.ts`, `src/services/notification-service.ts` | Spec 011 email topics: offered topics, defaults, save (lazy-loaded with `/account`) |

Cache is invalidated on every write. No exceptions are thrown across module boundaries.

---

## Collections

### `users/{uid}` — RBAC mirror

Document ID: Firebase Auth `uid`. Seeded server-side by the `ensureUserDoc` callable (on first sign-in) and
mutated by the `setUserRole` callable / `scripts/set-role.js` CLI (both use the Admin SDK,
which bypasses rules).

| Field | Type | Notes |
|-------|------|-------|
| `uid` | `string` | Same as document ID |
| `email` | `string \| null` | Server-managed identity mirror |
| `displayName` | `string \| null` | Server-managed identity mirror |
| `photoURL` | `string \| null` | Server-managed identity mirror |
| `role` | `'owner' \| 'admin' \| 'user'` | Server-managed; the source of truth for role checks is the `request.auth.token.role` custom claim, which this doc mirrors |
| `createdAt` | `Timestamp` | Set by `ensureUserDoc` |
| `updatedAt` | `Timestamp` | Bumped on any server or self-update |
| `lastSignInAt` | `Timestamp \| null` | Self-updated on sign-in via `touchLastSignIn` |
| `roleChangedAt` | `Timestamp` | Set when `setUserRole` changes the role |
| `status` | `'active' \| 'deactivated'` | Spec 008. Server-only (`setAccountStatus`); seeded `'active'` by `ensureUserDoc`. **Missing means active** (no backfill) |
| `deactivatedAt` | `Timestamp \| null` | Spec 008. Set on deactivate, `null` on reactivate |
| `statusChangedAt` | `Timestamp` | Spec 008. Set on every status change |

The doc is **deleted** (not scrubbed) by `deleteAccount`; the uid then survives only in
`audit/`.

**Access:** Read — self (`request.auth.uid == uid`) or owner/admin. Create/delete —
disallowed for clients (`if false`); only the Admin SDK seeds/removes docs. Update — a
client may update **only** its own doc and **only** the `lastSignInAt` / `updatedAt` keys
(`affectedKeys().hasOnly(['lastSignInAt', 'updatedAt'])`). Role and identity fields
(`email`, `displayName`, `photoURL`, `role`) are server-only; a client-mutable identity
mirror would allow impersonation in the admin Users tab, the exact UI used to grant roles.
The spec 008 status fields are outside the self-update allowlist, so they are server-only
with no rules change.

**TypeScript interface:** `UserDoc`, `Role`, `AccountStatus` — `src/types/user.ts`

---

### `profiles/{uid}` — member profile (spec 008)

Document ID: Firebase Auth `uid`. Created by the member at first sign-in (profile
completion) and edited on `/account`. This is the **member-supplied** name;
`users/{uid}.displayName` stays the provider-supplied identity mirror. Private.

| Field | Type | Notes |
|-------|------|-------|
| `firstName` | `string` | Required on create (added 2026-10-02); 1–30 chars, trimmed; starts with a letter, then letters/spaces/`'`/`.`/`-` (`\p{L}`, so accents are allowed) |
| `lastName` | `string` | Same rules as `firstName`. Both or neither: profiles created before 2026-10-02 have neither until the member saves an edit; once set they can't be removed |
| `displayName` | `string` | Required; 1–60 chars, trimmed. When `firstName`/`lastName` exist it must equal `firstName + ' ' + lastName` |
| `phone` | `string` (optional) | `^[0-9+() .-]{7,20}$`; omitted when not given; never public |
| `acceptedTermsAt` | `Timestamp` | Must equal `request.time` whenever written |
| `termsVersion` | `string` | 1–20 chars; compared with `TERMS_VERSION` (`src/utils/legal.ts`) to trigger re-acceptance |
| `adultAttested` | `true` | 18+ attestation; must be `true` |
| `createdAt` | `Timestamp` | `== request.time` on create; immutable |
| `updatedAt` | `Timestamp` | `== request.time` on every write |

**Access:** Read — self or owner/admin. Create — self, only with an existing and
active `users/{uid}` mirror (`isActiveMember`, the only rules `get()`), key allowlist +
required keys, field validation, server timestamps. Update — self + active mirror;
`affectedKeys().hasOnly(['firstName','lastName','displayName','phone','acceptedTermsAt','termsVersion','updatedAt'])`;
same validation. Delete — disallowed for clients; `deleteAccount` removes it recursively.

**Subcollection** `profiles/{uid}/dependents/{depId}` — see below (spec 009).

**TypeScript interface:** `ProfileDoc`, `ProfileInput` — `src/types/account.ts`

---

### `profiles/{uid}/dependents/{depId}` — under-18 shooters (spec 009)

Auto-ID. Minors have no accounts (spec 009 DD-4); a member registers them here and brings
them onto a roster or registration. Removed with the profile by `deleteAccount`.

| Field | Type | Notes |
|-------|------|-------|
| `firstName`, `lastName` | `string` | `isValidNamePart` (spec 008). Shown publicly as `First L.` only |
| `birthYear` | `int` | Under 18: `>= year − 18` and `<= year` (`request.time.year()`); birth year only |
| `createdAt`, `updatedAt` | `Timestamp` | `== request.time` |

**Access:** self (active member) read/create/update/delete, owner/admin read. Key allowlist
on create and update. The client caps the list at 6.

---

### `leagueTeams/{teamId}` — persistent team identity (spec 009)

Doc ID = the season team doc id (name slug: `name.trim().toLowerCase()` with whitespace
runs → `-`), so a team keeps one id across years. Written only by the Admin SDK:
`scripts/backfill-league-teams.js` (from `seasons/*/teams`), and the `reviewRequest` and
`captainHandoff` callables (spec 010).

| Field | Type | Notes |
|-------|------|-------|
| `name` | `string` | Latest season's display name |
| `captainUid` | `string \| null` | One captain per team; set by proposal approval or an approved handoff, cleared by the coordinator |
| `seasons` | `number[]` | Years the team played, ascending |
| `formerIds` | `string[]` (optional) | Season team ids the team used before a rename (backfill `--merge old=new`); those seasons' docs keep the old id |
| `createdAt`, `updatedAt` | `Timestamp` | Server timestamps |

**Access:** Read — signed in. Write — disallowed for clients.

---

### `teamProposals/{year}_{uid}` — captain's proposed team (spec 009)

One per member per season. Written only by the `teamProposal` callable (rules can't
iterate the roster list), and by the `reviewRequest` callable (spec 010).

| Field | Type | Notes |
|-------|------|-------|
| `captainUid`, `year` | `string`, `number` | Match the doc id |
| `purpose` | `'initial' \| 'change'` | `change`: an approved captain's roster change (`reopen`); team fields stay fixed |
| `teamSource` | `'returning' \| 'new'` | `returning` requires `leagueTeamId` with `captainUid == null`; `new` requires the slug to be unused |
| `leagueTeamId` | `string \| null` | Set on approval of a new team |
| `teamName` | `string` | 2–40 chars |
| `shooters` | `RosterEntry[]` | `{kind: 'self'\|'dependent'\|'named', name, rookie, minor, dependentId?, guardianName?}`; 5–15 to submit, ≤15 to save; minors named `First L.` and need an adult guardian on the roster |
| `status` | `ProposalStatus` | `draft \| submitted \| changes-requested \| approved \| rejected`; review sets the last three. A rejected or discarded change returns to `approved` with the published roster |
| `reviewNote`, `reviewedBy`, `reviewedAt` | `string \| null`, `string \| null`, `Timestamp \| null` | Set by review; `reviewNote` required for `changes-requested` |
| `createdAt`, `updatedAt`, `submittedAt` | `Timestamp` (`submittedAt` nullable) | Server timestamps |

**Access:** Read — the captain or owner/admin. Write — disallowed for clients. Submit,
withdraw, delete, reopen, discard, and every review decision append an `audit` entry
(`kind: 'proposal'`). Approval writes `seasons/{year}` (merge), the season team doc
(adds `leagueTeamId`, `captainUid`, `sourceProposalId`), and `leagueTeams` in one transaction.

---

### `registrations/{year}_{uid}` — individual join request (spec 009)

One per member per season; refused while `teamProposals/{year}_{uid}` exists.

| Field | Type | Notes |
|-------|------|-------|
| `uid`, `year` | `string`, `number` | Match the doc id; year is this UTC year or next |
| `dependentIds` | `string[]` | ≤6 ids from the member's `dependents` |
| `preferredLeagueTeamId` | `string \| null` | 1–100 chars |
| `note` | `string \| null` | ≤280 chars |
| `status` | `'submitted' \| 'placed' \| 'declined'` | Review adds `placedLeagueTeamId`, `reviewNote`, `reviewedBy`, `reviewedAt` |
| `createdAt`, `updatedAt` | `Timestamp` | `== request.time` |

**Access:** Read — self or owner/admin. Create — active member with a profile, key
allowlist, `status == 'submitted'`. Update — self while `submitted`, only
`dependentIds`/`preferredLeagueTeamId`/`note`/`updatedAt`. Delete — self while `submitted`
or `declined`. Placement adds the member and their dependents to the season team in one
transaction (spec 010).

---

### `shooterLinkRequests/{uid}` and `shooterLinks/{uid}` — scorecard name link (spec 009)

A request asks the coordinator to link the account to a name on past scorecards.

| Field | Type | Notes |
|-------|------|-------|
| `shooterName` | `string` | 1–60 chars, trimmed |
| `note` | `string` (optional) | ≤280 chars |
| `status` | `'submitted' \| 'approved' \| 'declined'` | Review adds `reviewNote`, `reviewedBy`, `reviewedAt` |
| `createdAt`, `updatedAt` | `Timestamp` | `== request.time` |

**Access:** Read — self or owner/admin. Create — active member, `status == 'submitted'`.
Update — self while `submitted` (`shooterName`, `note`, `updatedAt`). Delete — self while
`submitted` or `declined` (a re-send after a decline deletes then creates).

`shooterLinks/{uid}` is written when the coordinator approves (`shooterName`, `nameKey`,
`linkedAt`, `linkedBy`). The name must be on a season roster (stored with the latest
season's spelling); a `nameKey` already linked to another account is refused. Read — self or owner/admin. Write — disallowed for clients. When present,
`teamProposal` uses its `shooterName` for the captain's roster entry.

---

### `captainChanges/{leagueTeamId}` — captain handoff (spec 010)

One per league team. Written only by `captainHandoff` (nominate, cancel, accept, decline)
and `reviewRequest` (approve, reject, clear).

| Field | Type | Notes |
|-------|------|-------|
| `leagueTeamId`, `teamName` | `string` | |
| `fromUid`, `fromName` | `string` | Nominating captain |
| `toUid`, `toName` | `string` | Nominee, found by account email |
| `status` | `HandoffStatus` | `nominated → accepted → approved`; or `cancelled`, `declined` (nominee), `rejected` (coordinator) |
| `reviewNote` | `string \| null` | Coordinator's note |
| `createdAt`, `updatedAt` | `Timestamp` | Server timestamps |

Approval sets `leagueTeams.captainUid` to the nominee; season docs keep the captain who
played that season. `deleteAccount` deletes docs where the member is the nominee.

**Access:** Read — `fromUid`, `toUid`, or owner/admin. Write — disallowed for clients.

---

### `notificationSettings/{uid}` — email topics (spec 011)

Written by the member from `/account` and at profile completion; the `unsubscribe` function
sets one topic to `false` (Admin SDK, merge).

| Field | Type | Notes |
|-------|------|-------|
| `topics` | `{ news?, scores?, schedule?, requests?: boolean }` | Missing means off. `requests` (admin digest) is offered to admins and owners only; the digest re-checks the role |
| `updatedAt` | `Timestamp` | Must equal `request.time` |

Members who completed their profile before M4 have no doc (no topics) until they save once.
`deleteAccount` deletes the doc. Fan-out queries `where('topics.{topic}', '==', true)` use
the automatic single-field index.

**Access:** Read — self. Create/update — self while active; keys exactly `topics` and
`updatedAt`; booleans only. Delete — disallowed for clients.

**TypeScript interface:** `NotificationSettingsDoc`, `NotificationTopics` — `src/types/notifications.ts`.

---

### `mail/{id}` — outbound email queue (spec 011)

Auto-ID. Written by the Admin SDK only: topic fan-out (`lib/fanout.ts`), decision
transactions (`lib/mailQueue.ts`, so a status email exists only if its decision committed),
and `requestDigest`. Each create triggers `sendMail`, which claims the doc, re-checks the
recipient, renders, and sends through SES.

| Field | Type | Notes |
|-------|------|-------|
| `uid` | `string` | Recipient; the address is read from `users/{uid}.email` at send time |
| `kind` | `'news' \| 'scores' \| 'schedule' \| 'status' \| 'digest'` | |
| `topic` | `'news' \| 'scores' \| 'schedule'` | Topic mail only: re-checked at send, adds the unsubscribe footer and headers |
| `subject`, `paragraphs`, `link?` | `string`, `string[]`, `{ label, path }` | Content; rendered to text and HTML at send |
| `status` | `'pending' \| 'sending' \| 'sent' \| 'skipped' \| 'failed'` | `skipped` with `error` `no-account`, `deactivated`, `no-email`, or `topic-off` |
| `attempts` | `number` | Claims so far; a retryable SES error re-queues until 5 |
| `to` | `string` | Set when sent |
| `error` | `string` | Last error or skip reason |
| `createdAt`, `sentAt` | `Timestamp` | |
| `expireAt` | `Timestamp` | `createdAt` + 30 days; the TTL policy in `firestore.indexes.json` deletes the doc |

**Access:** Read and write — disallowed for all clients.

---

### `notifications/{key}` — fan-out dedupe (spec 011)

One per topic event, claimed with `create()` before fan-out so a retried trigger sends
nothing twice. Keys: `news_{announcementId}`, `scores_{year}_{week}`,
`schedule_{year}_{eventId}`.

| Field | Type | Notes |
|-------|------|-------|
| `topic` | `string` | |
| `recipients` | `number \| null` | Set after the mail docs are written |
| `createdAt` | `Timestamp` | |

**Access:** Read and write — disallowed for all clients.

---

### `audit/{id}` — append-only audit log

Auto-ID. Written server-side (Admin SDK) via `queueAuditEntry` in the same transaction or
batch as the change it records. Entries carry uids only, never email or name, so an entry
can outlive a deleted account without holding PII.

| Field | Type | Notes |
|-------|------|-------|
| `kind` | `'role-change' \| 'account-status' \| 'proposal' \| 'registration' \| 'shooter-link' \| 'captain'` | Spec 008; `proposal` spec 009; the last three spec 010. **Missing means `'role-change'`** (entries written before spec 008) |
| `actorUid` | `string` | uid of the caller (owner for role changes; the member for status changes) |
| `targetUid` | `string` | uid affected |
| `fromRole` / `toRole` | `'owner' \| 'admin' \| 'user'` | `role-change` only |
| `fromStatus` | `'active' \| 'deactivated'` | `account-status` only |
| `toStatus` | `'active' \| 'deactivated' \| 'deleted'` | `account-status` only |
| `subjectId` | `string` | Request kinds: the `teamProposals` or `registrations` doc id, the member uid (`shooter-link`), or the league team id (`captain`) |
| `action` | `string` | Request kinds only: `proposal` `submitted \| withdrawn \| deleted \| reopened \| discarded \| approved \| rejected \| changes-requested`; `registration` `placed \| declined`; `shooter-link` `approved \| declined`; `captain` `nominated \| cancelled \| accepted \| declined \| approved \| rejected \| cleared` (`targetUid` is the nominee or removed captain) |
| `at` | `Timestamp` | Server timestamp of the change |

Writers: `setUserRole` (role-change), `setAccountStatus` (deactivate/reactivate),
`teamProposal` (submit/withdraw/delete/reopen/discard), `reviewRequest` and `captainHandoff`
(spec 010), `deleteAccount` (`toStatus: 'deleted'`; a retry after a
partial failure may write a second entry).

**Access:** Read — owner only. Write — disallowed for all clients (`if false`); only the
Admin SDK appends. Append-only by convention (no update/delete path exists).

**TypeScript interface:** `AuditEntry` (functions-internal) — `functions/src/lib/audit.ts`.

---

### `rateLimits/{path}` — function-internal counters

Function-internal sliding-window rate-limit counters at `rateLimits/{name}/actors/{uid}`:
`setUserRole` (20/hr per actor), `setAccountStatus` (10/hr per uid, spec 008), and
`teamProposal` (60/hr per uid, spec 009). The rules
match the whole subtree via `rateLimits/{path=**}`.

| Field | Type | Notes |
|-------|------|-------|
| `windowStart` | `number` | ms epoch marking the start of the current 1-hour window |
| `count` | `number` | Calls in the current window (limit per counter, above) |

**Access:** Read — owner only. Write — disallowed for all clients (`if false`); counters are
read and bumped only inside the guarded callable's transaction via the Admin SDK.

**TypeScript interface:** `RateCounter`, `RATE_LIMITS` (functions-internal) — `functions/src/lib/rateLimit.ts`.

---

### `config/{doc}` — banner + site config

Keyed by config document name: `config/banner` (below) and `config/mailDigest`
(`{ lastRunAt: Timestamp }`, written by `requestDigest`; clients denied).

| Field | Type | Notes |
|-------|------|-------|
| `message` | `string \| null` | Site-wide banner text; `null` (or absent doc) means no banner |

**Access:** Read — public. Create/update — owner/admin only. (No delete rule; the banner is
cleared by writing `{ message: null }`.)

**TypeScript interface:** none (read/written inline via `getBanner` / `setBanner` in
`src/repositories/score-repository.ts` as `{ message?: string | null }`).

---

### `announcements/{docId}`

Auto-ID via `addDoc`.

| Field | Type | Notes |
|-------|------|-------|
| `year` | `number` | Season year (e.g. `2025`) |
| `title` | `string` | Announcement headline |
| `body` | `string` | Announcement body text |
| `postedAt` | `Timestamp` | Firestore server timestamp |
| `lastEditedAt` | `Timestamp \| null` | Set on edits; null on initial post |
| `email` | `boolean` | Spec 011: "Email subscribers" at posting; `onAnnouncementCreated` emails `news` subscribers when true and the year is current. Missing on older posts |

**Access:** Read — public. Write — admin only.

**Query:** `where('year', '==', year)` + `orderBy('postedAt', 'desc')` + `limit(20)`
(`getAnnouncements` in `src/repositories/score-repository.ts`). Backed by the
`year ASC, postedAt DESC` composite index declared in `firestore.indexes.json` — the only
composite index in the project. That file is the source of truth: CI deploys it with
`--force`, which deletes any console-created index absent from it.

**TypeScript interface:** `Announcement` — `src/types/announcement.ts`

---

### `seasons/{year}`

Document ID: string year (e.g. `"2025"`).

| Field | Type | Notes |
|-------|------|-------|
| `id` | `string` | Same as document ID |
| `year` | `number` | Season year |
| `status` | `'active' \| 'complete'` | |
| `currentWeek` | `number` | 1–15; reflects last published week |
| `standings` | `SeasonStandings[]` | Denormalized array — see note below |
| `awards` | `SeasonAwards \| null` | End-of-season awards, flat ten-field shape (`src/types/season.ts`); null/absent mid-season. Written by the admin Season End finalize flow (spec 004); verified against prod 2026-07-12 — all seven historical seasons (2019–2025) populated |
| `weekDateOverrides` | `Partial<Record<string, string \| null>>` | Optional; overrides computed shoot dates per week number |

**Denormalized standings:** The `standings` array is written on every publish so the
home page can read a single document instead of aggregating across all week docs. It is
*defined* as `computeStandingsFromWeeks(published week docs)` (spec 005): publish rewrites
every ledger-covered week doc from one engine pass **together with** this array in a single
batch, and team deletion re-derives it from the patched docs with the same function — so
the stored aggregate can never disagree with the stored week docs.

**Access:** Read — public. Write — admin only.

**TypeScript interfaces:** `Season`, `SeasonAwards`, `SeasonStandings`, `AwardShooterInput` — `src/types/season.ts`

---

### `seasons/{year}/teams/{teamId}`

Document ID: slugified team name — lowercase, hyphens (e.g. `crazy-guns`).

| Field | Type | Notes |
|-------|------|-------|
| `id` | `string` | Same as document ID |
| `name` | `string` | Display name |
| `captain` | `string` | May be empty string at creation time |
| `leagueTeamId`, `captainUid`, `sourceProposalId` | `string` (optional) | Written by proposal approval (spec 010); the captain who played that season |
| `shooters` | `Shooter[]` | See sub-type below |
| `totals` | `TeamTotals` | See sub-type below |

**`Shooter`**

| Field | Type | Notes |
|-------|------|-------|
| `id` | `string` | |
| `name` | `string` | |
| `rookie` | `boolean` | |
| `startingAvg` | `number` | Going-in baseline; default 35 |
| `finalAvg` | `number \| null` | Set at season close |
| `weeksShot` | `number \| null` | Populated after first score entry |
| `scores` | `(number \| null)[]` | 15-element parallel array; index 0 = W1, index 14 = W15 |

**`TeamTotals`**

| Field | Type | Notes |
|-------|------|-------|
| `targets` | `number[]` | 15-element parallel array |
| `rankPoints` | `number[]` | 15-element parallel array |
| `bonusPoints` | `number[]` | 15-element parallel array |

**Access:** Read — public. Write — admin only.

**TypeScript interfaces:** `Shooter` — `src/types/shooter.ts`; `Team`, `TeamTotals` — `src/types/score.ts`

---

### `seasons/{year}/weeks/{weekNumber}`

Document ID: string week number (e.g. `"1"`, `"15"`).

| Field | Type | Notes |
|-------|------|-------|
| `weekNumber` | `number` | 1–15 |
| `publishedAt` | `string` | ISO 8601 timestamp of **first publication** — preserved when a later publish rewrites the doc (spec 005 DD-3) |
| `teamResults` | `TeamResult[]` | See sub-type below |
| `accolades` | `Accolade[]` | Optional; omitted if none |

**`TeamResult`**

| Field | Type | Notes |
|-------|------|-------|
| `teamId` | `string` | Matches `teams/{teamId}` document ID |
| `teamName` | `string` | Denormalized display name |
| `targets` | `number` | Team target total for the week |
| `rankPoints` | `number` | Rank points awarded |
| `bonusPoints` | `number` | Bonus points awarded |
| `shooterScores` | `ShooterScore[]` | See sub-type below |

**`ShooterScore`**

| Field | Type | Notes |
|-------|------|-------|
| `name` | `string` | |
| `score1` | `number \| null` | First round; null in historical imports |
| `score2` | `number \| null` | Second round; null in historical imports |
| `total` | `number` | Authoritative score used for all calculations |

**`Accolade`**

| Field | Type | Notes |
|-------|------|-------|
| `shooterName` | `string` | |
| `teamName` | `string` | |
| `streak` | `number` | Consecutive-week streak count |

**Access:** Read — public. Write — admin only.

**TypeScript interfaces:** `WeekResult`, `TeamResult`, `ShooterScore` — `src/types/score.ts`; `Accolade` — `src/types/shooter.ts`

---

### `seasons/{year}/entries/{entryId}`

Document ID: `"{weekNumber}_{teamId}"` (e.g. `"1_crazy-guns"`).

Admin audit trail written when an admin saves scores before publishing. May be
overwritten any number of times before the week is published.

| Field | Type | Notes |
|-------|------|-------|
| `year` | `number` | |
| `weekNumber` | `number` | |
| `teamId` | `string` | |
| `teamName` | `string` | Denormalized display name |
| `savedAt` | `string` | ISO 8601 timestamp of last save |
| `shooters` | `ShooterScore[]` | Same shape as `weeks/{n}.teamResults[].shooterScores` |

**Access:** Read — admin only. Write — admin only.

**Composite ID rationale:** `"{weekNumber}_{teamId}"` enables batch deletion and range
queries by week number (`weekNumber <= maxWeekNumber`) without a composite index.

**No composite index needed:** range queries on `weekNumber` rely on Firestore's automatic
single-field index. (The only composite index in `firestore.indexes.json` belongs to
`announcements` — see above.)

**TypeScript interface:** `SeasonEntry` — `src/types/score.ts`

---

## Key Patterns

### Parallel arrays

`Shooter.scores` and all three `TeamTotals` fields (`targets`, `rankPoints`,
`bonusPoints`) are fixed-length 15-element arrays. Index 0 = W1, index 14 = W15.
This avoids sub-collection overhead for per-week shooter data and simplifies
cumulative aggregation.

### Composite entry IDs

Entry document IDs follow the pattern `"{weekNumber}_{teamId}"`. This allows the
repository to construct any entry's document reference directly from known fields
(no query needed) and supports batch deletion of all entries for a team by
constructing the 15 possible IDs (`1_{teamId}` through `15_{teamId}`).

### Denormalized standings

`seasons/{year}.standings` is rewritten on every publish **together with all
ledger-covered published week docs, from one engine pass, in one atomic batch**
(spec 005): the array equals `computeStandingsFromWeeks(stored week docs)` by
construction. Published week docs with no corresponding `entries` (pre-ledger imports —
the migrated 2019–2025 seasons) are never rewritten; they are preserved verbatim and
summed. Any operation that changes the scoring outcome (publish, delete team) derives
this array from the stored week docs via the same single function.

### Cascading operations

**Team deletion** (2 batches):
1. Delete `teams/{teamId}` document + all 15 `entries/{n}_{teamId}` documents.
2. Filter `teamId` from `teamResults` in every `weeks/{n}` document and from the
   `standings` array in the `seasons/{year}` document.

**Team rename:**
Update `teamName` in all matching `entries` documents, all `weeks/{n}.teamResults`
entries, and any `accolades` entries that reference the team.

**Shooter removal:**
Filter the shooter from `team.shooters`, from all `entries/{n}.shooters` arrays,
and from `accolades` in any published week.

---

## Composite Indexes Required

**One**, declared in `firestore.indexes.json` (the source of truth — CI deploys it with
`--force`, which deletes any console-created index absent from the file):

- `announcements` — `year ASC, postedAt DESC`, backing
  `where('year', '==', year) + orderBy('postedAt', 'desc') + limit(20)`
  (`getAnnouncements` in `src/repositories/score-repository.ts`, F-24).

Every other query is served by a direct document-ID lookup or an automatic single-field
index:

- `leagueTeams where captainUid ==` (captain guard), `teamProposals where captainUid ==`
  and `registrations where uid ==` (`deleteAccount` cascade) — single-field equality.

- `seasons/{year}/entries` — range queries on `weekNumber` use the automatic single-field
  index; the `"{weekNumber}_{teamId}"` composite ID also lets the repository build entry
  references directly with no query at all.

`firestore.indexes.json` also holds one field override: a TTL policy on `mail.expireAt`
(spec 011).

If a future query needs a composite index, add it to `firestore.indexes.json` and update
this section — the two must always match.

---

## TypeScript Type Locations

| Interface | File |
|-----------|------|
| `Shooter`, `Accolade` | `src/types/shooter.ts` |
| `Team`, `TeamTotals`, `ShooterScore`, `TeamResult`, `WeekResult`, `SeasonEntry`, `StandingRow` | `src/types/score.ts` |
| `Season`, `SeasonAwards`, `SeasonStandings`, `AwardShooterInput` | `src/types/season.ts` |
| `ScorecardShooter` (display layer only) | `src/types/scorecard.ts` |
| `Announcement` | `src/types/announcement.ts` |
| `UserDoc`, `Role`, `AccountStatus` | `src/types/user.ts` |
| `LeagueTeam`, `TeamProposal`, `RosterEntry`, `Registration`, `ShooterLinkRequest`, `Dependent` | `src/types/league.ts` |
| `ProfileDoc`, `ProfileInput`, `AuthProviderId`, account callable I/O | `src/types/account.ts` |
| `NotificationSettingsDoc`, `NotificationTopics`, `NotificationTopic` | `src/types/notifications.ts` |
| `QueuedMail`, `MailContent`, `MailKind` (functions-internal) | `functions/src/mail/types.ts` |
