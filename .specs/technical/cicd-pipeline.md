# CI/CD Pipeline — citl.club

**Last Updated**: 2026-09-03

---

## Overview

citl.club uses GitHub Actions for CI/CD. Three workflows cover type checking, unit/rules/functions
tests, the production build, CI-gated production deploys, and PR preview channels.

See [.specs/technical/firebase-deployment.md](./firebase-deployment.md) for hosting configuration.

---

## Workflow Architecture

| Trigger | Workflow | Action |
|---------|----------|--------|
| Push to `main` or PR | `ci.yml` | Type Check + Unit Tests + Firestore Rules Tests + Cloud Functions Tests + Build (5 parallel jobs) |
| CI workflow completes successfully on `main` (`workflow_run`) | `deploy-production.yml` | Build → Firestore rules + indexes + Cloud Functions → Firebase Hosting (live) |
| Manual (`workflow_dispatch`) | `deploy-production.yml` | On-demand production deploy |
| PR opened/updated/reopened | `deploy-preview.yml` | Build → `citl-preview` Hosting site (https://citl-preview.web.app; URL in the job summary) |

---

## Workflow Files

```
.github/workflows/
├── ci.yml                  # typecheck + unit/rules/functions tests + build + infra lint (6 parallel jobs)
├── deploy-production.yml   # CI success on main (workflow_run) → live site + rules/indexes/functions
└── deploy-preview.yml      # PR → citl-preview Hosting site (https://citl-preview.web.app)
```

---

### `ci.yml`

Runs on every push to `main` and every PR targeting `main`. Six parallel jobs, whose `name:`
fields are the exact strings used in branch protection status checks:

- `Type Check` — `npm run typecheck`
- `Unit Tests` — `npm run test`
- `Firestore Rules Tests` — `npm run test:rules` (needs the Firestore emulator via Java/Temurin 25)
- `Cloud Functions Tests` — `npm run test:functions` (installs `functions/` deps; Java/Temurin 25)
- `Build` — `npm run build` + `npm --prefix functions run build`, exercising the production
  rollup/terser path and the Functions `tsc` build
- `Infrastructure Lint` — `cfn-lint infra/aws/*.yaml` (pinned version) and `scripts/check-aws-tags.py` (standard tags; ADR-015). AWS stacks are
  deployed by the owner, not CI; see [aws-infrastructure.md](./aws-infrastructure.md)

The `Type Check`, `Unit Tests`, and `Build` jobs need no Firebase credentials — the unit tests are
pure in-memory (`vitest` with `environment: 'node'`) and the build succeeds with the `VITE_` env
vars undefined. The two emulator-backed test jobs run against the local Firestore emulator, not
production. (The production deploy job in `deploy-production.yml` *does* require credentials.)

See [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml).

---

### `deploy-production.yml`

**Does NOT trigger on push to `main`.** It is CI-gated: it runs via `workflow_run` when the `CI`
workflow completes on `main`, and the `build-and-deploy` job only proceeds when
`github.event.workflow_run.conclusion == 'success'` (or on manual `workflow_dispatch`). This keeps
a test- or build-failing commit — including a dependabot major that breaks the production build —
from shipping. The job checks out the exact commit that passed CI
(`github.event.workflow_run.head_sha`) and runs under a `deploy-production` concurrency group so
two deploys never overlap.

Deploy steps, in order:

1. Build the app (`npm run build`) with all `VITE_` values injected from GitHub secrets/vars.
2. Deploy `firestore:rules`, `firestore:indexes`, and `functions` via the Firebase CLI
   (`npx firebase deploy --only firestore:rules,firestore:indexes,functions`), signed in keylessly
   as `github-actions-deploy` (see [Keyless Deploy Setup](#keyless-deploy-setup)).
3. Deploy Firebase Hosting to the live site with `npx firebase deploy --only hosting`.

`firebase-tools` is in `devDependencies` so `npx firebase` resolves from the local install after
`npm ci` — no download on every run.

See [`.github/workflows/deploy-production.yml`](../../.github/workflows/deploy-production.yml).

---

### `deploy-preview.yml`

Runs the production vite build on PRs and deploys it (`npm run deploy:preview:site`) to the
dedicated `citl-preview` Hosting site at https://citl-preview.web.app. That fixed hostname is on the
reCAPTCHA Enterprise key's allowlist, so App Check works without a debug token (Hosting preview
channels can't be allowlisted; see `firebase-deployment.md` → App Check Configuration). Skipped for
dependabot PRs (`if: github.actor != 'dependabot[bot]'`). Firestore rules/indexes and Cloud
Functions are NOT deployed in preview; those changes only go live on production. One slot: a
`deploy-preview` concurrency group queues deploys, and the last one wins. The URL goes to the job
summary, so the job needs only `contents: read`. The hosting `predeploy` hook runs
`scripts/check-app-check-debug.js`, which fails the deploy if any workflow injects an App Check
debug token or the build contains one. Triggers on PR open, synchronize, and reopen.
It signs in as the hosting-only `github-actions-preview` identity, never the production
deploy account, because this job runs the PR's own code.
Preview builds set `VITE_PREVIEW_SITE=true` (the "official site is citl.club" bar) and
responses carry `X-Robots-Tag: noindex`. On PR close, a `take-down` job disables the
site (`firebase hosting:disable`) when no other non-dependabot PR is open; it shares the
`deploy-preview` concurrency group, so it can't race a deploy.

See [`.github/workflows/deploy-preview.yml`](../../.github/workflows/deploy-preview.yml).

---

## Keyless Deploy Setup

CI holds no Google credentials (ADR-016). Each deploy job requests a GitHub OIDC token
(`permissions: id-token: write`) and `google-github-actions/auth` exchanges it, through
Workload Identity Federation, for a ~1 h token of one service account:

| Pool (`projects/590948706466/locations/global/workloadIdentityPools/…`) | Accepts | Impersonates | Roles |
|---|---|---|---|
| `github-prod` | `deploy-production.yml@refs/heads/main` in repo id `216702367` | `github-actions-deploy@citl-baed2` | Full deploy set (below) |
| `github-preview` | `pull_request` runs of `deploy-preview.yml` in repo id `216702367` | `github-actions-preview@citl-baed2` | `firebasehosting.admin`, `cloudfunctions.viewer`, `run.viewer` |

Firebase Hosting IAM is project-wide, so the preview account can release to any Hosting
site in the project, but it cannot touch Functions, Firestore rules or data, or secrets.

### One-time setup (owner, before the workflow change merges)

```bash
PROJECT=citl-baed2
NUM=590948706466
REPO_ID=216702367   # gh api repos/salmoncow/citl --jq .id
ISSUER=https://token.actions.githubusercontent.com
MAP="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.workflow_ref=assertion.workflow_ref,attribute.event_name=assertion.event_name"

gcloud services enable iamcredentials.googleapis.com sts.googleapis.com --project=$PROJECT

# Production pool -> existing deploy account
gcloud iam workload-identity-pools create github-prod --project=$PROJECT --location=global \
  --display-name="GitHub production deploy"
gcloud iam workload-identity-pools providers create-oidc github --project=$PROJECT \
  --location=global --workload-identity-pool=github-prod --issuer-uri=$ISSUER \
  --attribute-mapping="$MAP" \
  --attribute-condition="assertion.repository_id == '$REPO_ID' && assertion.workflow_ref == 'salmoncow/citl/.github/workflows/deploy-production.yml@refs/heads/main'"
gcloud iam service-accounts add-iam-policy-binding \
  github-actions-deploy@$PROJECT.iam.gserviceaccount.com --project=$PROJECT \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/github-prod/*"

# Preview pool -> new hosting-only account
gcloud iam service-accounts create github-actions-preview --project=$PROJECT \
  --display-name="GitHub Actions PR preview (Hosting only)"
for ROLE in roles/firebasehosting.admin roles/cloudfunctions.viewer roles/run.viewer; do
  gcloud projects add-iam-policy-binding $PROJECT --condition=None \
    --member=serviceAccount:github-actions-preview@$PROJECT.iam.gserviceaccount.com --role=$ROLE
done
gcloud iam workload-identity-pools create github-preview --project=$PROJECT --location=global \
  --display-name="GitHub PR preview"
gcloud iam workload-identity-pools providers create-oidc github --project=$PROJECT \
  --location=global --workload-identity-pool=github-preview --issuer-uri=$ISSUER \
  --attribute-mapping="$MAP" \
  --attribute-condition="assertion.repository_id == '$REPO_ID' && assertion.event_name == 'pull_request' && assertion.workflow_ref.startsWith('salmoncow/citl/.github/workflows/deploy-preview.yml@')"
gcloud iam service-accounts add-iam-policy-binding \
  github-actions-preview@$PROJECT.iam.gserviceaccount.com --project=$PROJECT \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/github-preview/*"
```

New IAM bindings can take a few minutes to apply. If the preview deploy fails with
`Permission '…' denied`, grant the read-only role that holds that permission to
`github-actions-preview` and re-run; record it in the table above.

### Rollout order

1. Run the setup above. The old key keeps working, so nothing breaks yet.
2. Re-run the PR's **Build & Deploy (Preview Site)** job: it proves the preview pool.
3. Merge. Confirm the next **Deploy to Firebase Hosting (Production)** run is green. If it
   fails, the key still exists: revert the PR, fix, and retry.
4. Retire the key only after that green run:
   ```bash
   gcloud iam service-accounts keys list --managed-by=user \
     --iam-account=github-actions-deploy@citl-baed2.iam.gserviceaccount.com
   gcloud iam service-accounts keys delete KEY_ID \
     --iam-account=github-actions-deploy@citl-baed2.iam.gserviceaccount.com
   ```
   Then delete the GitHub secret `FIREBASE_SERVICE_ACCOUNT` (Settings → Secrets and variables
   → Actions).

### Production deploy account roles

`github-actions-deploy` does more than deploy Hosting: it deploys Firestore rules **and
indexes** **and Cloud Functions**. A Functions deploy pulls in additional Google Cloud surfaces
(Cloud Functions / Cloud Run, Artifact Registry, the default compute service account, and the
Cloud Billing API on the CI project) that the two-role set previously documented here
(`firebasehosting.admin` + `firebaserulesadmin`) does **not** cover. It also holds
`roles/secretmanager.viewer` and `roles/cloudscheduler.admin` (added for spec 011).

The exact role set and the first-Functions-deploy IAM gotchas are not duplicated in-repo. Follow
the **`firebase-deploy-runbook`** global skill, which documents the IAM propagation for the
default compute service account, the 2nd-gen callable Cloud Run invoker binding, Artifact
Registry cleanup, and the Cloud Billing API enablement a CI service account needs to deploy
Functions.

---

## GitHub Secrets and Variables Configuration

Navigate to: `GitHub repo → Settings → Secrets and variables → Actions`

**Secrets** (sensitive — not visible after saving). No Google credentials: deploys are keyless
([Keyless Deploy Setup](#keyless-deploy-setup)).

| Secret Name | Value |
|-------------|-------|
| `VITE_FIREBASE_API_KEY` | From Firebase console → Project Settings → Your apps |
| `VITE_FIREBASE_AUTH_DOMAIN` | `citl-baed2.firebaseapp.com` |
| `VITE_FIREBASE_STORAGE_BUCKET` | `citl-baed2.firebasestorage.app` |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | From Firebase console |
| `VITE_FIREBASE_APP_ID` | From Firebase console |
| `VITE_FIREBASE_MEASUREMENT_ID` | From Firebase console |

**Variables** (non-sensitive — visible in UI and linkable):

| Variable Name | Value |
|---------------|-------|
| `VITE_FIREBASE_PROJECT_ID` | `citl-baed2` |

`VITE_FIREBASE_PROJECT_ID` is a variable (not a secret) because the project ID is not
sensitive and benefits from being visible in the GitHub UI with direct links to the Firebase
project. Referenced in workflows as `${{ vars.VITE_FIREBASE_PROJECT_ID }}`.

Values can be copied from your local `.env` file.

---

## Branch Protection

```
GitHub repo → Settings → Branches → Add rule → Branch: main
```

Required status checks (must match job `name:` fields exactly) — all five `ci.yml` jobs are
**required** in the `main` branch protection ruleset as of 2026-07-10; a PR cannot merge until
they pass:
- `Type Check`
- `Unit Tests`
- `Firestore Rules Tests`
- `Cloud Functions Tests`
- `Build`

Add `Infrastructure Lint` to the required checks once it has passed on `main` (ADR-015).

`Build & Deploy (Preview Site)` is intentionally NOT a required check (a Firebase outage
should not block merges).

Also enable:
- Require a pull request before merging
- Require branches to be up to date before merging
- Do not allow bypassing the above settings

---

## Dependency Automation

Two independent Dependabot mechanisms run against this repo. The distinction matters, because
relying on the first alone is what let the GitHub Actions Node 20 pins drift into a hard deadline
(see the `action-hosting-deploy` / `setup-java` bump).

| Mechanism | Enabled by | Fires when |
|-----------|-----------|------------|
| **Security updates** | Repo Security Alerts page (no config file) | A security advisory is published against a dependency |
| **Version updates** | [`.github/dependabot.yml`](../../.github/dependabot.yml) | On the configured weekly schedule, regardless of advisories |

Security updates are advisory-driven only. A GitHub Actions **runner-runtime deprecation is never
published as an advisory**, so no amount of security scanning surfaces one — version updates are
the only mechanism that catches it. Before `dependabot.yml` existed, the `github-actions` ecosystem
was not watched at all.

Configured version-update targets:

| Ecosystem | Directory | Commit prefix |
|-----------|-----------|---------------|
| `github-actions` | `/` (all workflows) | `ci` |
| `npm` | `/` | `chore` |
| `npm` | `/functions` | `chore` |

**Grouping policy**: dev-dependency *minor and patch* bumps collapse into one PR per manifest to
keep weekly volume manageable. Production dependencies and **all majors stay as individual PRs**.
That is deliberate — `deploy-production.yml` is CI-gated specifically so a dependabot major that
breaks the build cannot ship, and batching majors into a grouped PR would undercut that gate.

Dependabot PRs get CI but no preview deploy: `deploy-preview.yml` skips them via
`if: github.actor != 'dependabot[bot]'`. For a **production** dependency that only manifests in a
browser (the `firebase` client SDK, for instance) that means no in-browser check before it
reaches production — verify against the live site after the deploy, or open a throwaway
non-dependabot PR to get a preview deploy.

**Ignored majors**: three packages have major-version bumps suppressed in `dependabot.yml`, each
for a specific reason rather than as general noise reduction. Minor and patch bumps still flow.

| Package | Manifest | Why | Tracking |
|---------|----------|-----|----------|
| `typescript` | root | `typescript-eslint` caps its `typescript` peer at `<6.1.0` in every published release | #262 |
| `firebase-admin` | both | `firebase-functions-test` caps its `firebase-admin` peer at `^13` | #261 |
| `@types/node` | `/functions` | must track the deployed `nodejs24` runtime, not the newest release | — |

The `@types/node` case is the one worth internalising: bumping type definitions past the runtime
is invisible to CI. Types only widen what the compiler accepts and are never executed, so Node
25+ APIs would typecheck, build, pass every job, and then throw in production. Bump it only
alongside a deliberate change to `firebase.json`'s `runtime` and `functions/package.json`'s
`engines.node`.

To verify the config is live: **Insights → Dependency graph → Dependabot** lists each configured
ecosystem with its last-checked time, and surfaces schema errors there.

---

## Performance Targets

| Metric | Target |
|--------|--------|
| CI (typecheck + tests) | <2 minutes |
| Build time | <2 minutes |
| Deploy time | <1 minute |
| Total pipeline time | <3 minutes |
| Concurrent PR previews | 1 (single `citl-preview` site; last deploy wins) |

`salmoncow/citl` is a public repository, so GitHub Actions on standard GitHub-hosted runners is free and unmetered (the 2,000 minutes/month free-tier quota applies only to private repositories).

---

## Rollback Strategy

### Via Git (preferred)

```bash
# Revert the bad commit on a branch, then open a PR (no direct pushes to main)
git checkout -b revert/bad-commit
git revert HEAD
git push origin revert/bad-commit
# Merge the PR → CI runs → a successful CI run triggers the production deploy
# (deploy-production.yml via workflow_run), shipping the revert automatically
```

### Via Firebase Console

Firebase console → Hosting → Release history → select previous release → Rollback

---

## Implementation Checklist

- [x] DNS cutover complete and validated
- [x] Firebase service account created with least-privilege IAM roles
- [x] All `VITE_FIREBASE_*` secrets added to GitHub
- [ ] Keyless deploys: WIF pools set up, keyless prod deploy green, `FIREBASE_SERVICE_ACCOUNT` key and secret deleted (ADR-016)
- [x] `firebase-tools` added to `devDependencies` in `package.json`
- [x] `.github/workflows/ci.yml` created
- [x] `.github/workflows/deploy-production.yml` created
- [x] `.github/workflows/deploy-preview.yml` created
- [x] Branch protection rules enabled on `main` (all five CI jobs required as of 2026-07-10)
- [x] `.github/dependabot.yml` created (version updates for `github-actions` + both npm manifests)
- [x] Test: merge to `main` → CI passes → `workflow_run` triggers production deploy
- [x] Test: open PR → preview deploy succeeds
- [ ] Test: open PR → citl-preview.web.app serves the PR build; Firestore reads, sign-in, and a callable pass App Check
- [x] Test: typecheck failure on a branch blocks merge

---

## References

- [google-github-actions/auth](https://github.com/google-github-actions/auth) — keyless (WIF) sign-in
- [GitHub Actions Documentation](https://docs.github.com/en/actions)
- [Dependabot version update options](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/dependabot-options-reference)
- [.specs/technical/firebase-deployment.md](./firebase-deployment.md) — Hosting config
- [.specs/constitution.md](../constitution.md) — §II.1 Current Architectural State
