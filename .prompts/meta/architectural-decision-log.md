# Architectural Decision Log — citl.club

Tracks key architectural decisions made during the development of citl.club.
Provides historical context for future developers and AI agents.

**How to use**: Before making a new architectural decision, review this log to understand
prior context. After making a significant decision, add an entry using the template below.

---

## How to Add a New Decision

```markdown
### ADR-NNN: [Short Title]

**Date**: YYYY-MM-DD
**Status**: Proposed | Accepted | Superseded by ADR-NNN
**Domains Affected**: UI | Security | Data | Testing | Deployment | Monitoring | Cost | Platform

**Context**
What situation or pain point prompted this decision?

**Decision**
What was decided?

**Rationale**
Why was this chosen over alternatives?

**Alternatives Considered**
- Alternative A: reason rejected
- Alternative B: reason rejected

**Consequences**
What does this decision enable? What does it constrain?

**Review Date**: YYYY-MM-DD (quarterly)
```

---

## Decision Log

---

### ADR-001: Migrate from AWS S3 + CloudFront to Firebase Hosting

**Date**: 2025-11-01 (estimated — pre-AGENTS.md)
**Status**: Accepted. Superseded in part by ADR-009 (billing: Spark → Blaze, 2026-05-03) — the "Spark free tier / no Cloud Functions" rationale below no longer holds; the Firebase Hosting migration decision itself stands and is complete (site live at citl.club, AWS decommissioned).
**Domains Affected**: Platform, Deployment, Data, Security

**Context**

citl.club was a raw HTML/CSS/JS static site hosted on AWS S3 with CloudFront CDN, managed
by Terraform. The league had no dynamic data layer — all standings and results were
hand-edited HTML. Adding live scores, admin entry, and dynamic standings required either
extending AWS (API Gateway + Lambda + DynamoDB — significant complexity) or migrating to a
simpler platform. The project has one developer and a $0 infrastructure budget.

**Decision**

Migrate to Firebase Hosting + Firestore + Firebase Auth on the Spark (free) plan.

**Rationale**

- Firebase Hosting: zero-configuration HTTPS, CDN, SPA rewrite support — replaces
  S3 + CloudFront + Terraform with a single `firebase.json`
- Firestore: document database with real-time capabilities — appropriate for weekly
  sports scores (low write volume, medium read volume)
- Firebase Auth: Google sign-in for admin-only access — no custom auth backend needed
- Spark plan is free indefinitely for low-traffic sites (CITL is a hobbyist league)
- Single platform reduces operational overhead; no Terraform to maintain
- Firebase SDK is well-supported by AI agents (high migration confidence)

**Alternatives Considered**

- **Extend AWS**: API Gateway + Lambda + DynamoDB — rejected; high complexity, ongoing cost
- **Netlify + PlanetScale**: Netlify for hosting, PlanetScale for MySQL — rejected; adds
  a third platform, more cost risk, less AI-migration-friendly
- **Vercel + Supabase**: rejected for same reasons — 2 platforms vs Firebase's 1

**Consequences**

- Enables: live Firestore standings, admin score entry, preview channel deploys, no Terraform
- Constrains: Firestore document model (not relational), Spark plan free tier limits,
  Cloud Functions unavailable on free tier (admin logic must stay client-side for now)
- Migration sequenced in phases to avoid disrupting live site during transition

**Review Date**: 2026-05-27

---

### ADR-002: Rewrite from Raw HTML to Vite 7 SPA

**Date**: 2025-11-15 (estimated — Phase 1 scaffolding)
**Status**: Accepted
**Domains Affected**: UI, Deployment, Data

**Context**

The legacy site consisted of multiple separate HTML files (`index.html`, `scorecards.html`,
`about.html`, etc.) with inline `<script>` tags, `var` globals, and `onclick=` handlers.
Migrating to Firebase required a build step (for `import.meta.env.VITE_*` env vars) and
a single-page app structure for SPA routing (`#/about`, `#/scorecards`, etc.).

**Decision**

Use Vite 7.x as the build tool. Implement a hash-based SPA router (`src/modules/router.js`)
replacing separate HTML files with JS-rendered views mounted at `<main>`.

**Rationale**

- Vite provides ES6 module bundling, `import.meta.env.*` injection, asset fingerprinting,
  HMR dev server, and Terser minification with minimal config
- Hash-based routing (`#/route`) works natively with Firebase Hosting's SPA rewrite
  (all routes → `index.html`) without any client-side history manipulation
- SPA eliminates per-page full reloads; only the view content changes on navigation
- Vite provides a consistent, well-established SPA pattern suitable for Firebase-hosted apps
- Small bundle: ~34 kB gzipped (Firebase SDK tree-shaken; only imported modules bundled)

**Alternatives Considered**

- **Multi-page Vite MPA**: keep separate HTML files but add Vite — rejected; doesn't solve
  the navigation UX and requires duplicating nav/header in each page
- **React or Vue SPA**: rejected; framework overhead not justified for a site this small;
  vanilla JS is fully sufficient and 80%+ AI-migratable to React if needed later
- **No build step (raw ES modules)**: rejected; can't inject `VITE_FIREBASE_*` at runtime
  without a backend, and no asset fingerprinting or bundling for Firebase SDK

**Consequences**

- Enables: ES6 modules, `@/` path alias, `import.meta.env.*`, Terser minification, HMR
- Constrains: all pages must be rendered client-side via JS; page content is not in HTML
  (search-engine indexability not a concern for a members-only league site)
- All legacy inline event handlers and `var` globals eliminated in migration

**Review Date**: 2026-05-27

---

### ADR-003: Static JSON Scorecard Files as Permanent Historical Data Layer

**Date**: 2025-12-01 (estimated — Phase 3 scorecards migration)
**Status**: **Superseded by ADR-010 (2026-02-28)** — scorecards are now Firestore-driven; the `src/data/` static-JSON layer described below no longer exists. The Context/Decision text is retained for historical record only.
**Domains Affected**: Data

**Context**

CITL has 7 completed seasons (2019–2025) of scorecard data — team rosters, individual
shooter scores, weekly totals (targets, rank points, bonus points), and season averages.
This data was previously encoded in static `scorecards.html` as HTML tables. The question
arose: should this data migrate to Firestore, or stay as static files?

**Decision**

Extract all 7 seasons into JSON files (`src/data/scorecards/*.json`) and keep them as
**permanent static assets** bundled with the application. Firestore is used exclusively
for *live / current season* weekly results (home page results feed).

**Rationale**

- Scorecard data is immutable once a season ends — it never changes after the final week
- Storing 7 seasons × ~10 teams × ~6 shooters × 15 weeks = thousands of rows in Firestore
  would consume significant Firestore read quota on every Scorecards page visit
- Static JSON bundled by Vite is loaded once at startup (sub-millisecond access) with zero
  Firestore reads and zero quota consumption — optimal for a free-tier project
- The JSON schema (parallel arrays for scores/targets/rankPoints/bonusPoints indexed by
  week 0–14) is compact, self-documenting, and easy for AI agents to maintain
- Historical data will never need real-time updates — no benefit to Firestore for this use case

**Alternatives Considered**

- **All data in Firestore**: rejected — excessive quota consumption for immutable data;
  adds latency; complicates the admin import process for historical data
- **All data as static HTML**: rejected — the original approach; not maintainable, hard
  to render dynamically, no structured data schema
- **External CMS**: rejected — adds a third platform, cost risk, setup complexity

**Consequences**

- Enables: zero Firestore reads for Scorecards page; data survives Firestore outages;
  dead-simple schema for AI agents to extend with new season JSON files
- Constrains: bundle size grows slightly with each new season (~20 kB per season JSON);
  scorecard data requires a git commit to update (no web-based editing)
- Clear separation: `src/data/` is historical; Firestore `seasons/{year}/weeks/` is live

**Review Date**: 2026-05-27

---

### ADR-004: Repository + Service Layer Pattern for Firestore Data Access

**Date**: 2026-02-27
**Status**: Accepted. **Addendum (2026-07-10)**: the factory is Firestore-only (`src/repositories/repository-factory.ts`) — there is no runtime backend switch, and the `standings-service.js`/localStorage backends referenced in the original text never existed in the `.ts` era.
**Domains Affected**: Data, UI

**Context**

With Firestore as the live data backend, the application needs a clean separation between
UI rendering code and Firestore SDK calls. Without an abstraction layer, components would
call `getDocs()` directly, making the code hard to test, hard to maintain, and tightly
coupled to Firestore.

**Decision**

Implement a three-layer data access architecture:

1. **Repository** (`src/repositories/`): Firestore SDK calls only; returns `Result` objects
2. **Service** (`src/services/`): Business logic, input validation, in-memory caching; wraps Repository
3. **Factory** (`src/repositories/repository-factory.js`): Creates repository instances;
   supports `firestore` and `stub` backends

**Rationale**

- Repository pattern isolates Firestore SDK from business logic — swapping backends
  (e.g., for testing) requires only changing the factory, not the service layer
- Service layer owns caching (1-hour TTL for season/team data; 5-min TTL for latest week)
  — reduces Firestore reads significantly for repeat visitors
- `stub` backend allows the app to run entirely offline during development without `.env`
  credentials — zero Firestore reads during scaffolding
- Result pattern (`{ success: true, data }` / `{ success: false, error, code }`) prevents
  unhandled exceptions from propagating to the UI — consistent error handling across all layers
- Pattern is consistent across all layers — reusable and testable across the full stack

**Alternatives Considered**

- **Direct Firestore calls in views**: rejected — untestable, mixes concerns, hard to cache
- **Single service with embedded Firestore calls**: rejected — coupling prevents backend swap,
  harder to add `stub` mode for offline dev
- **State management library (Redux, Zustand)**: rejected — overkill for a single-developer
  project at Phase 1; can be added when complexity justifies it

**Consequences**

- Enables: offline `stub` backend for dev; 1-hour cache reduces free tier quota usage;
  testable service layer (Vitest in Phase 2); clean separation of concerns
- Constrains: more files and more indirection than direct Firestore calls; requires
  discipline to keep dependency direction correct (no components importing from repositories)
- Current files: `score-repository.js`, `repository-factory.js`, `score-service.js`,
  `standings-service.js`

**Review Date**: 2026-05-27

---

### ADR-005: Admin-Only Authentication (No Public Auth)

**Date**: 2026-02-27
**Status**: Superseded by ADR-012 (2026-10-01). Public pages stay unauthenticated; sign-in is now optional for every visitor
**Domains Affected**: Security, UI

**Context**

CITL is a public-facing league website. All scoring data (standings, results) should be
publicly readable without authentication. However, score entry (writing to Firestore) needs
to be restricted to the league admin (one person).

**Decision**

Implement **admin-only authentication** using Firebase Auth (Google sign-in) with a
custom claim `admin: true` set on the admin user's account. Public users are never
prompted to sign in. Admin access is behind a hidden `#/admin` route.

**Rationale**

- Public visitors (league members, family) should see standings with zero friction — no
  sign-in wall, no account required
- One admin (league commissioner) needs to enter weekly scores — a simple Google sign-in
  popup is sufficient; no complex role system needed
- Firestore security rules enforce `admin: true` custom claim on write paths — client-side
  auth state is never trusted alone
- Delaying auth to Phase 5 is correct — auth is only needed when the admin score entry UI
  is built; implementing it earlier adds complexity with no user value

**Alternatives Considered**

- **Public auth (all users sign in)**: rejected — adds friction for a simple scoreboard site;
  no user-specific data exists to justify requiring accounts
- **Basic auth / password in firebase.json**: rejected — Firebase Hosting doesn't support
  HTTP basic auth; password would be in client code
- **Separate admin app**: rejected — unnecessary complexity; a hidden route with auth guard
  is sufficient for a single admin

**Consequences**

- Enables: zero-friction public experience; simple auth implementation (one provider, one user)
- Constrains: admin route must be guarded by auth check AND Firestore rules (defense in depth);
  admin can only use Google account linked to the `citl` Firebase project
- Implementation deferred to Phase 5; stub admin route returns 403 until implemented

**Review Date**: 2026-05-27

---

### ADR-006: Scoring Engine as Pure Computation Service

**Date**: 2026-02-27
**Status**: Accepted. **Addendum (2026-07-10)**: `csv-parser.js` and `localstorage-score-repository.js` referenced in the original text were removed in the TypeScript migration (ADR-007); the current pure utilities are `src/utils/{markdown,schedule,yardage}.ts` and the engine is `src/services/scoring-engine.ts`.
**Domains Affected**: Data, UI

**Context**

Trap league scores were previously computed in Excel. The RANK POINTS and BONUS POINTS
formula rows developed `#REF!` errors. The raw weekly shooter scores are authoritative;
all derived values (rank points, bonus points, standings, season awards) needed to be
rebuilt in code that is auditable, testable, and not locked to Excel.

**Decision**

Implement a pure computation service (`src/services/scoring-engine.js`) with no I/O,
no side effects, and no framework dependencies. CSV parsing is separated into
`src/utils/csv-parser.js`. Persistence uses the existing Repository + Factory pattern
with a new `localStorage` backend (`src/repositories/localstorage-score-repository.js`).

**Rationale**

- Pure functions are trivially testable and portable — Firestore migration requires no
  engine changes; only the factory backend reconfigures
- Separating parsing from calculation (SRP) keeps both units focused and independently
  testable
- localStorage backend fits the existing factory pattern; swapping to Firestore is a
  one-line `factory.reconfigure({ backend: 'firestore', db })` call
- Existing JSON data (7 seasons, 2019–2025) validates engine correctness without
  requiring a dedicated test framework

**Alternatives Considered**

- **Inline scoring in views**: rejected — untestable, mixes concerns, can't reuse for admin entry
- **Test-framework-first (Vitest)**: deferred — JSON validation is sufficient for Phase 1;
  Vitest added in Phase 2 when admin UI requires more rigorous coverage
- **Firestore-first (skip localStorage)**: rejected — localStorage allows offline dev and
  admin data entry before Firestore is provisioned in console

**Consequences**

- Enables: scoring logic is version-controlled and auditable; engine validates against
  7 seasons of known-good JSON data; Firestore migration path is clear
- Constrains: dummy going-in average computation is stateful (must process weeks
  sequentially; cannot parallelize weeks)
- Current files: `scoring-engine.js`, `csv-parser.js`, `localstorage-score-repository.js`

**Review Date**: 2026-08-27

---

### ADR-007: Full TypeScript Migration

**Date**: 2026-03-01
**Status**: Accepted
**Domains Affected**: UI, Data

**Context**

All source files were vanilla JavaScript with JSDoc @typedef comments for type hints.
As the codebase grew to 22 source files across 6 layers, JSDoc types provided insufficient
safety — implicit `any` propagation from Firestore snapshot casts, array index unsafe access,
and no compile-time feedback on interface mismatches. The scoring engine and repository layer
had subtle bugs caught only by cross-season JSON validation.

**Decision**

Migrate all 22 .js source files to .ts with strict TypeScript:
`allowJs: false`, `strict: true`, `noUncheckedIndexedAccess: true`.
@typedef comments replaced by exported interface/type declarations in `src/types/*.ts`.
Vite continues to strip types via esbuild — no tsc emit, no build config changes.

**Rationale**

- `noUncheckedIndexedAccess` catches array out-of-bounds at compile time (critical in scoring engine)
- Generic `Result<T>` type replaces `@typedef Result {success, data, error}` — eliminates `any` propagation
- `ScorecardShooter` vs `Shooter` disambiguation prevents accidental cross-type assignment
- `vite-env.d.ts` types `ImportMetaEnv` — eliminates implicit any on `import.meta.env.*`
- Zero new dependencies; TypeScript was already installed for IDE support

**Alternatives Considered**

- **JSDoc + checkJs**: rejected — `noUncheckedIndexedAccess` not supported in checkJs mode;
  complex generic types are poorly supported in JSDoc
- **Gradual migration (allowJs: true)**: rejected — mixed .js/.ts files create confusing import paths;
  clean cutover is simpler for a single-developer project

**Consequences**

- Enables: compile-time safety across all layers; IDE inline errors; reliable refactoring
- Constrains: all new files must be `.ts`; no `.js` source files in `src/`
- Current files: all 22 source files converted; old `.js` files deleted

**Review Date**: 2026-06-01

---

### ADR-008: CSS Design System + Visual Overhaul

**Date**: 2026-03-01
**Status**: Accepted (brand-strip and header/nav specifics superseded by ADR-011)
**Domains Affected**: UI, Platform

**Context**

The site used a flat CSS file (~180 lines) with hardcoded color values, a 400px
logo-only header, and Font Awesome icons loaded via CDN. The CDN dependency created a CSP
requirement for `cdnjs.cloudflare.com`, added a network round-trip on every page load, and
was a single-point-of-failure for icon rendering. No dark mode support existed despite
modern OS preference APIs being widely available.

**Decision**

1. Replace flat CSS with a two-layer custom property design system:
   - Layer 1: primitive palette (`--color-orange`, `--color-blue-dark`, etc.)
   - Layer 2: semantic tokens (`--c-bg`, `--c-surface`, `--c-text`, `--c-nav-bg`, etc.)
   System-aware dark mode via `@media (prefers-color-scheme: dark)` overrides semantic layer only.
2. Reduce brand strip from 400px to 80px; always-white background (logo has white bg).
3. Replace Font Awesome CDN with three inline SVGs (hamburger, home, caret-down).
4. Adopt BEM-style nav class names (`.site-nav`, `.site-nav__link`, `.is-active`, `.is-open`)
   replacing flat names (`.topnav`, `.active`, `.dropdown-show`, `.responsive`).
5. Add utility classes: `.btn-primary`, `.btn-secondary`, `.btn-danger`, `.map-container`,
   `.admin-header`, `.admin-status--success`, `.admin-status--error`.

**Rationale**

- Two-layer token system: primitive palette rarely changes; semantic layer drives dark mode
  by overriding `--c-*` tokens only — no per-component dark mode rules needed
- Brand always-white: logo asset has white background; dark mode bg does not apply to brand
- Inline SVGs: zero network dependency; zero CSP change; accessible (`aria-hidden`, `focusable=false`)
- BEM nav names: eliminate ambiguous `.active`/`.responsive` collisions with other CSS
- No new npm packages: native CSS + platform only; aligns with §I.2 Platform Simplification

**Alternatives Considered**

- **CSS framework (Tailwind)**: rejected — adds build complexity, large dependency, overkill for
  a small site; native CSS custom properties achieve the same theming capability
- **Separate dark-mode stylesheet**: rejected — two-layer token system is cleaner; single file,
  single paint; no flash-of-unstyled-content risk
- **Keep Font Awesome**: rejected — CDN dependency, CSP complexity, network risk; inline SVGs
  are smaller and zero-dependency for the three icons we use

**Consequences**

- Enables: system-aware dark mode with no JS; per-token overrides; CSP simplified (no CDN)
- Constrains: color changes must be made to token definitions, not component-level rules;
  inline SVGs must be manually updated if icons change
- `firebase.json` CSP: remove `style-src`/`font-src` `cdnjs.cloudflare.com` allowances

**Review Date**: 2026-06-01

---

### ADR-009: Adopt Blaze + Multi-User RBAC (Security Phase 1 → Phase 2)

**Date**: 2026-05-03
**Status**: Accepted
**Domains Affected**: Security · Cost · Platform · UI · Testing

**Context**

The single `admin: true` boolean custom claim that gated the legacy
admin portal made it hard to grant access to multiple league
volunteers without giving every one of them the keys to the kingdom.
Sub-admins (score keepers, content managers) needed a path to perform
content writes without being able to grant or revoke access. The
constitution's stated cost posture (Spark only, no Cloud Functions)
also drifted from reality: Blaze had been enabled on the project to
unlock the runtime needed for safe role-write semantics.

**Decision**

Replace the boolean claim with a three-role system
(`role: 'owner' | 'admin' | 'user'`). The custom claim is the
rules-engine source of truth (Firestore rules read
`request.auth.token.role`); a `users/{uid}` Firestore mirror is the
admin-UI source of truth; an append-only `audit/` collection tracks
every role change. The `setUserRole` Cloud Function is the sole writer
of the role claim — it validates input with zod, enforces a
last-owner guard, rate-limits at 20 calls/hour/owner, and orders the
auth claim write *before* the queued Firestore writes inside one TX
so a partial failure fails closed for revocations (see feature spec
§VI Design Decisions for the full failure-mode analysis). An
`onUserCreate` auth trigger seeds users/{uid} on first sign-in
(*amended 2026-12: replaced by the `ensureUserDoc` callable, which the
client calls when its mirror is missing; Gen 1 functions have no Node 24
runtime, and the Gen 2 alternative needs Identity Platform*). A CLI
(`scripts/set-role.js`) provides bootstrap (first owner) and
recovery (lockout) paths; day-to-day promote/demote happens through
an in-app role dropdown rendered for owner only on the Admin Portal
Users panel.

This advances the **Security domain from Phase 1 to Phase 2** (App
Check + custom-claim RBAC) per the architectural-evolution-strategy.

**Rationale**

- **Privilege separation**: admins do content; only owner changes
  trust boundaries. The legacy `admin: true` couldn't represent this.
- **Security-first ordering**: claim-first inside the TX guarantees
  fail-closed on revocations even if the second-system write fails —
  see feature spec §VI for the trade-table.
- **Server-authoritative writes**: all role mutations go through the
  callable (or the Admin-SDK CLI for bootstrap). Clients can never
  write the `role` field — Firestore rules deny it explicitly.
- **Audit trail**: every role change writes an audit entry with
  actor, target, from-role, to-role, timestamp. The audit collection
  is owner-readable only; no client can write it.
- **Test coverage**: 44 rules-unit-testing cases (the full
  {owner, admin, user, anon} matrix on every protected collection)
  + 15 Cloud Function unit cases against the local emulator.

**Alternatives Considered**

- **Stay on Spark, extend the CLI to handle three roles**: rejected
  because it forces all role writes through a CLI that operators run
  on their dev machines, with no rate-limiting, no in-app UX, and no
  end-state path to a self-service admin UI.
- **TX-first ordering** (set claim *after* the TX commits): rejected
  because a failed claim write after a successful TX leaves the
  user with stale privileges (mirror says new role, claim still
  old) — fail-open on revocation. Would require a scheduled
  reconciliation job to be production-safe.
- **Defer the in-app dropdown to v2, ship CLI-only v1**: rejected
  after user feedback — production-ready end state should not depend
  on operators running a script for routine role changes.

**Consequences**

- **Enables**:
  - Granular access for league volunteers (admins) without
    full owner privileges
  - Full audit trail of every role change
  - Cloud Functions runtime for any future server-side privileged
    operations (only with documented justification per §VI.1)
  - Emulator-first local dev workflow — `npm run dev` boots the
    auth+firestore+functions emulators and connects Vite via
    `VITE_USE_EMULATOR=true`, eliminating accidental writes to
    production from localhost
- **Constrains**:
  - `firestore.rules`, `setUserRole.ts`, `onUserCreate.ts`, and
    `scripts/set-role.js` are all part of the security-critical
    surface — changes require running the rules + function test
    suites and ideally an `@reviewer` pass
  - Cloud Functions are now a deployable surface; CI must include
    `firebase deploy --only functions` (see updated
    `npm run deploy`)
  - Constitution §VI.1 requires Blaze budget alerts and per-function
    justification documentation
  - `admin-panel.ts` was refactored into per-tab modules under
    `src/components/admin-tabs/` with `<admin-users-panel>` integrated
    as a tab; `admin-panel.ts` is now 232 lines (the 1781-line
    violation is resolved — completed in 50ae4c8)

**Review Date**: 2026-08-03

---

### ADR-010: Scorecards are Firestore-Driven (Supersedes ADR-003)

**Date**: 2026-02-28 (recorded 2026-07-10)
**Status**: Accepted (supersedes ADR-003)
**Domains Affected**: Data

**Context**

ADR-003 kept the 7 historical scorecard seasons (2019–2025) as permanent static JSON
under `src/data/scorecards/*.json`, separate from the Firestore-backed live results. In
practice this created a dual data layer: two schemas, two code paths, and a Scorecards page
that read from bundled JSON while the home page read from Firestore. Maintaining both — and
keeping them consistent as the scoring engine evolved — was more cost than the read-quota
savings justified.

**Decision**

Migrate all historical scorecard data into Firestore and drive the Scorecards page from it,
retiring the `src/data/` static layer entirely. Firestore becomes the single data layer for
all seasons, live and historical. (Implemented 2026-02-28 in commits `36114d0` — "scorecards
page driven by Firestore" — and `c1274e1` — post-Firestore cleanup.)

**Rationale**

- One schema and one code path for all scorecard data; no JSON/Firestore drift as the
  scoring engine changes
- The 1-hour TTL cache in `score-service.ts` keeps read volume well within free-tier
  targets even with Firestore-backed scorecards (see the cost analysis in the deep-review
  report, F-01)
- Scorecard corrections no longer require a rebuild + redeploy — they are data edits

**Consequences**

- Enables: single data model; web-editable historical data via the admin surface; smaller
  bundle (no per-season JSON)
- Supersedes: ADR-003's "permanent static JSON, never replaced by Firestore" decision and
  the `src/data/` layer described in it
- Requires: the scorecard read paths to stay cached and query-bounded (§III.4, §VI.1)

---

### ADR-011: "Range Day" Redesign and Self-Hosted Fonts

**Date**: 2026-09-24
**Status**: Accepted (supersedes ADR-008's brand-strip and header/nav specifics; keeps its token and no-CDN principles)
**Domains Affected**: UI, Platform

**Context**

The ADR-008 design system gave the site tokens and dark mode, but the look was still a
white 80px logo strip over a plain nav, and the Home page was a standings table. Spec 006
redesigned every public page and the Admin portal ("Range Day": ivory grounds, navy
structure, clay accents, condensed display type, tabular mono numbers) and turned Home into
a season dashboard. The new type needs three web fonts, and the constitution had no
accessibility standard to hold the redesign to.

**Decision**

1. Keep the two-layer `--color-*` → `--c-*` token architecture; replace the values and add
   token groups for the dark shell (`--c-shell-*`), focus (`--c-focus`, `--c-focus-on-dark`),
   input borders (`--c-input-border`), and a 5-step score heat ramp (`--c-heat-*`), plus
   type, radius, shadow, and `--control-height` tokens.
2. Self-host fonts from the `@fontsource` npm packages (`barlow`, `barlow-condensed`,
   `ibm-plex-mono`, `^5.3.0`), imported per weight and latin subset in `src/main.ts`; Vite
   emits them as hashed same-origin assets.
3. Replace ADR-008's white logo brand strip with a dark navy header: inline target-mark SVG,
   wordmark, primary nav, theme toggle, and a "Join the league" CTA. The BEM nav class
   names from ADR-008 are kept.
4. Hold UI work to a new constitution §III.6 (WCAG AA contrast, visible focus, 44px targets,
   no page overflow ≥360px, reduced motion). Where mockup colours failed AA, tokens were
   adjusted (spec 006 DV-1 to DV-3).
5. Presentation only: no data model, rules, routes, or admin write-path changes. New Home
   numbers are pure derivations of data already loaded (`season-highlights.ts`,
   `standings.ts`); the only new reads are the lazy-loaded award races.

**Rationale**

- Same-origin fonts keep CSP `font-src 'self'` unchanged and make no third-party requests
- §IV.3 evaluation: static assets on existing Hosting (no new platform); CSS-only packages
  with no runtime JS; maintained through Dependabot bumps
- Tokens keep dark mode and future re-theming a one-file change

**Alternatives Considered**

- **Google Fonts CDN**: rejected — needs CSP changes (`fonts.googleapis.com`,
  `fonts.gstatic.com`), leaks visitor IPs to a third party, and repeats the CDN dependency
  ADR-008 removed
- **System font stack only**: rejected — cannot deliver the condensed display face and
  tabular mono numerals the design depends on
- **CSS framework / component library**: rejected for the same reasons as in ADR-008 (§I.1)

**Consequences**

- Enables: a consistent visual system across public pages and Admin; AA-checked colours in
  both schemes; a dashboard Home without extra Firestore reads beyond the lazy award races
- Costs: JS gzip rose from ~229 kB to ~242 kB (budget 250, little headroom); CSS ~16 kB;
  fonts 9 latin woff2 files / ~187 kB if every weight loads, cached `immutable`
  ([build-system.md](../../.specs/technical/build-system.md#bundle-size-targets))
- Constrains: add a font weight only when CSS uses it; new colours are added as tokens in
  `tokens.css` (component CSS still carries some hex literals, mostly `#ffffff` on dark
  regions); new UI must meet §III.6
- Supersedes: ADR-008's header specifics — the always-white 80px brand strip (decision 2)
  and the header/nav layout and icon set (decisions 3–4). ADR-008's token layering, inline
  (not CDN) SVG icons, BEM nav class names, and no-CDN principle remain in force

**Review Date**: 2026-12-24

---

### ADR-012: Public Member Accounts (Supersedes ADR-005)

**Date**: 2026-10-01
**Status**: Accepted
**Domains Affected**: Security, UI, Data, Platform, Cost

**Context**

Spec 002 already seeds every new Auth user into `users/{uid}` with role `user`, but sign-in
was reachable only through the hidden `/admin` route, Google only, and led to "no admin
access". The member-accounts program (M1 accounts and profile, M2 team proposals and
rosters, M3 coordinator review and captain handoff, M4 email notifications) needs a
verified adult account, a profile, and a trustworthy account status to build on. Spec 008
(M1) makes accounts a public feature.

**Decision**

1. **Optional public sign-in.** A Sign in control in the site nav for every visitor; public
   pages stay unauthenticated. Providers: Google (popup) and
   passwordless email link, both in standard Firebase Auth (no Identity Platform upgrade);
   `authDomain` unchanged. Apple was dropped (owner decision 2026-10-01: the $99/yr developer
   fee is outside the $5/mo budget). Microsoft was dropped (owner decision 2026-10-02).
2. **Account linking** for `account-exists-with-different-credential` with an in-memory
   pending credential; `fetchSignInMethodsForEmail` is not used, so email enumeration
   protection stays on.
3. **Profile separate from the RBAC mirror.** Member-supplied data lives in `profiles/{uid}`
   (self-writable under a rules allowlist); `users/{uid}` stays server-only.
4. **Adults only (18+).** Accounts require an 18+ attestation and terms acceptance at first
   sign-in. Minors never hold accounts; M2 adds dependents (under-18 shooters) under an
   adult's `profiles/{uid}/dependents/{id}`, placed on the same team and shown publicly as
   first name + last initial.
5. **Server-authoritative status.** `setAccountStatus` (deactivate/reactivate) and
   `deleteAccount` callables write `users/{uid}.status` and an `audit` entry (`kind:
   'account-status'`). Deactivation is reversible and keeps the Auth user so the member can
   sign in to reactivate. Delete removes profile, mirror and Auth user; published scores are
   keyed by shooter name and are never touched. Owners/admins must be demoted first.

**Rationale**

- §I.2 Platforms: both providers are built into Firebase Auth; the platform count stays
  at 2 (Firebase + GitHub). M4's Amazon SES will be a new platform and needs its own §I.2
  justification then.
- §VI.1: the two functions solve problems rules cannot (a client-unwritable status with an
  atomic audit entry; a cascade over docs clients cannot delete, with Auth deleted last).
  Volume is a few calls per month. Auth stays free tier; steady-state reads add one profile
  read per signed-in session.
- A separate `profiles/{uid}` keeps the impersonation guard on `users/{uid}` (spec 002)
  intact while letting members edit their own name.

**Alternatives Considered**

- **Keep admin-only auth**: rejected — M2–M4 need member identity
- **Client-writable `users/{uid}.status`**: rejected — reopens the locked mirror and loses
  the atomic audit entry
- **Blocking `beforeUserCreated` function**: rejected — requires the Identity Platform
  upgrade (MAU billing); the async `onUserCreate` stays and the client waits for the mirror
  (2026-12: still rejected when Gen 1 `onUserCreate` had to go for Node 24; the
  `ensureUserDoc` callable took its place, and the client still waits for the mirror)
- **Apple sign-in**: rejected on cost (above)
- **Microsoft sign-in**: dropped by the owner (above); re-adding it is an Entra ID
  registration plus a provider branch
- **Minor accounts with parental consent**: rejected — dependents on an adult account cover
  the need without collecting minors' credentials

**Consequences**

- Enables: M2 rosters/dependents, M3 captain eligibility (`status`, `assertNotCaptain` seam),
  M4 notification preferences (`notificationSettings/{uid}`, already removed on delete)
- Constrains: the account UI is code-split to protect the JS budget; the email-link continue URL and preview host
  must be authorized domains; terms changes bump `TERMS_VERSION` and trigger re-acceptance
- Supersedes: ADR-005

**Review Date**: 2027-01-01

---

### ADR-013: Persistent League Teams and Member Requests

**Date**: 2026-10-03
**Status**: Accepted
**Domains Affected**: Data, Security, UI, Cost

**Context**

Teams were stored only per season (`seasons/{year}/teams/{teamId}`), with no owner. M2 of
the member-accounts program (spec 009) lets members propose a team and roster, ask to be
placed on a team, register under-18 dependents, and ask to link their account to a name
on past scorecards. The owner decided teams persist across years with one captain each,
registration is open all season, and minors never hold accounts. All of it must reach the
coordinator for approval (M3) without members ever writing season data.

**Decision**

1. **`leagueTeams/{teamId}`** holds the persistent identity and `captainUid`. The id is the
   season team slug, so existing season docs map to it without a migration; a one-off
   Admin SDK backfill creates the docs from `seasons/*/teams`.
2. **Requests are separate collections**, one doc per member per season (`teamProposals`
   and `registrations` keyed `{year}_{uid}`; `shooterLinkRequests/{uid}`). M3's review
   turns an approved request into season data. Members never write `seasons/**`.
3. **Proposals go through a `teamProposal` callable.** Rules can't iterate a roster list,
   and the checks (roster size and shape, minors with an adult guardian, the team not
   already captained or named, no registration alongside) need one transaction. Competing
   proposals for an unclaimed team are allowed; M3 approval picks one and sets the captain. Registrations,
   dependents and link requests are flat, so they are client writes under rules.
4. **Minors live under the guardian's profile** (`profiles/{uid}/dependents`) and are
   stored on rosters as `First L.`. A named minor without an account needs an adult on
   the same roster as guardian.
5. **Lazy services build their own repositories.** `member-league-service` constructs
   `LeagueRepository` and `DependentRepository` itself instead of adding them to
   `RepositoryFactory`, which is in the main bundle and imports its repositories
   statically. This is a scoped exception to ADR-002 for lazy-loaded services only;
   components still never construct repositories.
6. **Hidden behind `VITE_LEAGUE_REQUESTS`** in production until M3 (review) deploys, so no
   request can be sent that no one can act on.

**Rationale**

- §VI.1: one callable at a few dozen calls per season; reads are a handful per `/account`
  visit and the team list loads only when a dialog needs it.
- §III.4: all league UI and the league repositories load lazily; the main path grew
  under 1 kB gzip.
- Keeping requests apart from season data means a bad request can't corrupt published
  standings, and M3 approval is the single, auditable write path.

**Alternatives Considered**

- **Captain field on season team docs**: rejected; a captain spans seasons and the season
  docs are admin-written
- **Client-written proposals under rules**: rejected; rules can't validate the roster list
- **Accounts for minors**: rejected (ADR-012)
- **Free-text team requests by email**: rejected; nothing to review or audit

**Consequences**

- Enables: M3 review queue (proposals, registrations, link requests), captain handoff
  (`leagueTeams.captainUid`), roster prefill from the last season
- Constrains: team ids are slugs, so a rename keeps the old id; the captain guard now
  blocks deactivate/delete for a team's captain until the captaincy moves; the JS budget
  has under 1 kB left on the main path
- Requires (owner ops): run the backfill, deploy rules and functions, add the invoker
  binding for `teamproposal`

**Review Date**: 2027-01-01

---

### ADR-014: Coordinator Review Through One Callable

**Date**: 2026-10-03
**Status**: Accepted
**Domains Affected**: Data, Security, UI, Cost

**Context**

M2 (spec 009, ADR-013) stores member requests apart from season data. M3 (spec 010) adds
the coordinator's review: approving a team proposal publishes the team and roster,
placing a registration adds the member and dependents to a team, approving a link writes
`shooterLinks`, and captains can hand their team to another member. Each decision writes
several documents that clients cannot write, and must be audited.

**Decision**

1. **One `reviewRequest` callable** (admin/owner only) with an input discriminated on
   request type (`proposal`, `registration`, `link`, `captain`). Each type is a handler
   under `functions/src/review/`; each decision is one transaction with its audit entry.
2. **A separate `captainHandoff` callable** for members: nominate by account email
   (`getUserByEmail`), cancel, accept, decline. State lives in
   `captainChanges/{leagueTeamId}`; the coordinator approves through `reviewRequest`.
3. **The published season team doc is the source of truth after approval.** A captain's
   roster change reopens the approved proposal from the team doc; reject or discard
   restores it. Dropping a shooter with scores is refused (admin cascade only).
   Averages are set by the coordinator at approval; stored shooters keep theirs.
4. **Captaincy lives on `leagueTeams.captainUid`.** Season team docs record who captained
   that season and are not rewritten by a handoff.
5. **`<admin-panel>` is lazy-loaded** when an elevated user signs in, freeing ~18 kB gzip
   on the main path for every visitor.
6. **The terms version follows `VITE_LEAGUE_REQUESTS`.** Turning the flag on shows the
   league privacy text and asks every member to re-accept, with no code change.

**Rationale**

- §VI.1: two functions, tens of calls per season. One review callable means one invoker
  binding for four request types.
- §III.2: every review write is server-side; rules deny client writes to
  `captainChanges`, `shooterLinks`, and review fields.
- §III.4: main path 249.1 → 231.0 kB gzip.

**Alternatives Considered**

- **A callable per request type**: rejected; four deploys and bindings for one admin page
- **Handoff inside `teamProposal`**: rejected; different callers and rate limits
- **Client writes under rules for link approval**: rejected; the name-taken check is a query
- **Cascading dropped shooters' scores on approval**: rejected; destructive, stays in Team Management

**Consequences**

- Enables: the flag-on release of member league requests; M4 notifications can hook the
  same review outcomes
- Constrains: a team's captain changes only by approval, handoff, or coordinator removal;
  competing proposals resolve by first approval
- Requires (owner ops): invoker bindings for `reviewrequest` and `captainhandoff`; set the
  `VITE_LEAGUE_REQUESTS` repository variable to `true` and redeploy

**Review Date**: 2027-01-01

---

### ADR-015: League Email on Amazon SES, AWS Managed as Code

**Date**: 2026-10-04
**Status**: Accepted
**Domains Affected**: Platform, Security, Cost, Deployment

**Context**

M4 (spec 011) sends member email. Firebase and Google Cloud have no general-purpose email
sending, so any choice is a third-party service. The league's DNS is already in AWS
Route 53, so AWS was in use but not recorded as a platform. Adding SES makes AWS a
platform the site depends on at runtime, with resources that must stay reproducible.

**Decision**

1. **Amazon SES (`us-east-1`) sends all league email** from `mail.citl.club`, through
   one `mail/{id}` queue and one `sendMail` function on the SESv2 API (spec 011 DD-1, DD-3).
2. **AWS is the third platform** (Firebase + GitHub + AWS), limited to Route 53 DNS and
   SES. Any other AWS service needs its own ADR.
3. **Every AWS resource is CloudFormation** in `infra/aws/`. The console is for reading,
   not changing. The only manual AWS actions are the ones with no CloudFormation
   resource, each recorded in `.specs/technical/aws-infrastructure.md` (the hosted
   zone, which predates this ADR, and the SES production access request).
4. **No long-lived cross-cloud credentials.** The function gets short-lived AWS
   credentials with `AssumeRoleWithWebIdentity` using a Google-signed ID token for its
   service account; the role trusts only that account and may only `ses:SendEmail` from
   one address.
5. **Templates are linted in CI** (`cfn-lint`) and deployed by the owner from a reviewed
   branch with a change set; the stack has termination protection.
6. **Every resource is tagged to its origin**: `project`, `repo`, `source` (template path),
   `managed-by`, `decision`; CI fails an untagged taggable resource.

**Rationale**

- §I.2: SES extends a vendor already holding the league's DNS; the platform count is at
  its maximum of three, which this ADR records rather than exceeds.
- §III.2: no secret to leak or rotate; least-privilege role; IAM in a reviewed template.
- §VI.1: about $0.40 per season; an SES budget alert at $1/month is in the template.
- Reproducibility: the DKIM records come from the identity's outputs, so the DNS and the
  identity can't drift apart.

**Alternatives Considered**

- **Console setup**: rejected; unreviewable, no record of what exists
- **Terraform**: rejected; needs a state backend; CloudFormation keeps state in AWS
- **IAM user access keys in Secret Manager**: rejected; long-lived keys need rotation
- **Firebase Trigger Email extension over SMTP**: rejected; extension deploy permissions
  in CI and SMTP credentials (spec 011 DD-1)
- **Resend / Postmark**: rejected; a fourth platform

**Consequences**

- Enables: M4 email; later AWS changes as reviewed template diffs
- Constrains: AWS changes only through `infra/aws/`; the platform list is full
- Requires (owner ops): deploy the stack, request SES production access, run drift
  detection at each quarterly review

**Review Date**: 2027-04-01

---

### ADR-016: Keyless CI Deploys, Separate Preview Identity

**Date**: 2026-12-27
**Status**: Accepted
**Domains Affected**: Security, Deployment

**Context**

Both deploy workflows authenticated with one long-lived JSON key for
`github-actions-deploy@citl-baed2` (GitHub secret `FIREBASE_SERVICE_ACCOUNT`). That account
deploys Functions, Firestore rules and indexes, and reads Secret Manager. The preview
workflow runs on `pull_request`, i.e. it executes the PR's own code (`npm ci`, build,
scripts) with that key in reach. The 2027 pre-season review rated this P1.

**Decision**

1. **No service-account keys in CI.** Workflows sign in with GitHub OIDC through Google
   Workload Identity Federation (`google-github-actions/auth`, SHA-pinned) and get ~1 h
   credentials. The `FIREBASE_SERVICE_ACCOUNT` secret and the account's key were deleted
   on 2026-12-30, after the first keyless production deploy succeeded.
2. **Two pools, two identities.** Pool `github-prod` accepts only tokens from this
   repository (by numeric `repository_id`) whose `workflow_ref` is
   `deploy-production.yml@refs/heads/main`; it may impersonate `github-actions-deploy`.
   Pool `github-preview` accepts only `pull_request` runs of `deploy-preview.yml`; it may
   impersonate `github-actions-preview`, which holds Firebase Hosting Admin plus read-only
   Cloud Functions and Cloud Run viewer (needed to resolve the `/unsubscribe` rewrite).
3. **Production Hosting deploys with the Firebase CLI**, replacing
   `FirebaseExtended/action-hosting-deploy`, which requires a JSON key.

**Rationale**

- §III.2: nothing long-lived to leak or rotate; a PR can no longer reach Functions,
  rules, Firestore data or secrets.
- Conditions on `workflow_ref` rather than branch name: a PR that edits
  `deploy-production.yml` runs it at `refs/pull/N/merge`, which the prod pool rejects.
- `repository_id` instead of the name survives a rename and can't be claimed by a
  re-created repository of the same name.

**Alternatives Considered**

- **Keep the key, previews on a second key**: rejected; still long-lived secrets
- **GitHub environment with required reviewers**: rejected for now; adds a manual click
  to every deploy for a single-maintainer project
- **One pool with per-account attribute bindings**: rejected; two pools keep each
  account's trust rule in one readable attribute condition

**Consequences**

- Residual risk: Firebase Hosting IAM is project-wide, so the preview identity can
  still release to any Hosting site of `citl-baed2`, including citl.club. Releases are
  visible in Hosting history and can be rolled back; only repository writers can open
  non-fork PRs, and fork PRs get no OIDC token.
- Owner ops: the one-time Google Cloud setup in `.specs/technical/cicd-pipeline.md` →
  Keyless Deploy Setup, completed 2026-12-30

**Review Date**: 2027-04-01

---

## How AI Agents Should Use This Log

1. **Before implementing a new feature**: Check if a relevant decision exists that constrains
   the approach (e.g., ADR-010 records that scorecards are Firestore-driven, superseding
   ADR-003's static-JSON decision)

2. **Before proposing an architectural change**: Check if the change conflicts with an
   existing decision — if so, update this log with a new ADR superseding the old one

3. **After making a significant architectural decision**: Add a new ADR entry using the
   template at the top of this file

4. **For context on current phase**: See `constitution.md` §II.1 for current state, and
   `architectural-evolution-strategy.md` for phase transition triggers

---

**Reference**: [.specs/constitution.md](../../.specs/constitution.md) — §II Architectural Standards
