# Local Development Guide - Sotto

> **Date**: 2026-12-31
>
> **Summary**: Run Sotto locally without a hosted secret manager, production database sync, cloud storage, or hosted infrastructure. The default local path uses PostgreSQL, Redis, local file storage, and explicit provider configuration.

---

## 1. Prerequisites

| Tool                            | Version        | Why                               |
| ------------------------------- | -------------- | --------------------------------- |
| Node.js                         | 24             | Next.js, workers, scripts         |
| uv                              | Current stable | Runs CI tests with Python 3.11+   |
| Docker Desktop or Docker Engine | Current stable | PostgreSQL and Redis              |
| FFmpeg                          | 6+             | Audio stitching and normalization |
| Git                             | 2.40+          | Source control                    |

CI and Docker images use Node.js 24. After changing Node majors, run `npm ci`
to rebuild native dependencies for the selected runtime. To verify Node 24
without changing your shell default, run
`npx --yes --package=node@24 -- sh -c 'npm ci && npm run ci'`.
Local worker builds use the `sotto-workers-base:node24` alias. Production
builds pin the verified worker base digest. Image smoke checks exercise native
file-lock contention and release on Alpine (musl) and Debian (glibc).
Dependabot keeps Node 24 patch and minor updates enabled. Node major upgrades
require a coordinated migration of Docker images, CI, and native smoke checks.

Optional:

- `uv` and `pandoc` for release packet generation.
- A local agent CLI such as Claude Code or Codex.
- A hosted provider key for LLM/TTS/STT.
- `qpdf` for optional verified PDF compression. The worker base includes it;
  local macOS development can install it with `brew install qpdf`.

---

## 2. Quick Start

```bash
npm run setup
npm run dev
```

Open `http://localhost:3000`.

`npm run setup`:

1. install dependencies
2. start PostgreSQL and Redis
3. create `.env.local` from `.env.oss.example`
4. generate local secrets when missing
5. apply the Prisma migrations
6. generate the Prisma client
7. keep storage local by default

The quickstart must not require a hosted secret manager.

---

## 3. Manual Setup

```bash
npm install
cp .env.oss.example .env.local
docker compose up -d postgres redis
npx prisma migrate deploy --config=prisma.config.ts
npx prisma generate --schema=apps/web/prisma/schema.prisma
npm run dev
```

Use `.env.oss.example` for local onboarding. `.env.example` may include hosted deployment references; the OSS template is the local source of truth.

Use migrations to initialize the database. `prisma db push` does not install the database triggers required by learning workflows.

---

## 4. Minimal `.env.local`

```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/sotto?schema=public"
DIRECT_DATABASE_URL="postgresql://postgres:postgres@localhost:5432/sotto?schema=public"
REDIS_URL="redis://localhost:6379"
NEXT_PUBLIC_APP_URL="http://localhost:3000"
BYOK_ENCRYPTION_KEY="<generated>"
SIDEDOOR_EXECUTION_DIR="./.sotto/executions"
```

Add provider and storage settings in `/welcome` or Admin for the workflow you are testing.

For browser extraction, generate a private token with `openssl rand -hex 32`.
Set `PINCHTAB_TOKEN` to that value and `PINCHTAB_URL=http://127.0.0.1:9867`
in `.env.local`. Run `docker compose --env-file .env.local up -d pinchtab`
and restart the app and workers. PostgreSQL and Redis can run without Pinchtab.

Partner play runs without courses or AI providers. Invitation pages offer
home-screen installation and show native downloads only when real URLs are set:
`SOTTO_IOS_APP_STORE_URL` on `apps.apple.com`,
`SOTTO_ANDROID_PLAY_STORE_URL` on `play.google.com`, and optional
`SOTTO_ANDROID_APK_URL`. All download URLs require HTTPS. Empty values leave
native downloads explicitly unavailable. Web games need a live connection;
private game responses and pages are never available from an offline cache.

Set optional `SOTTO_PRIVACY_CONTACT_EMAIL` to the instance operator's public
contact address to show a deletion-request link at `/privacy#delete-profile`.
Store submissions for a hosted instance need a reachable deletion contact.
Independent operators provide their own address and retention details.

### Native partner games

The iPhone/iPad client is in `apps/ios`; the native Android phone/tablet client
is a standalone Kotlin/Compose project in `apps/android`. Android currently
supports server pairing and partner games. Solo courses remain available in
web and iOS. Android needs Java 21 and SDK API 37 with build-tools 36.0.0:

```bash
./apps/android/gradlew -p apps/android lint testDebugUnitTest assembleDebug assembleDebugAndroidTest assembleRelease bundleRelease
./apps/android/gradlew -p apps/android connectedDebugAndroidTest
node e2e/android/process.mjs emulator-5580
```

Select a dedicated emulator explicitly for the last command. It installs the
debug APKs, force-stops the app and verifies exact request and credential recovery.
Android 17 also exercises local-network denial, grant and revocation. The normal
connected gate excludes these externally staged tests. Release APK and AAB builds
are unsigned until an operator configures real signing credentials.

For a signed Android release, set all four environment variables:
`SOTTO_ANDROID_KEYSTORE_FILE`, `SOTTO_ANDROID_KEYSTORE_PASSWORD`,
`SOTTO_ANDROID_KEY_ALIAS`, and `SOTTO_ANDROID_KEY_PASSWORD`. The keystore must
exist outside the checkout. Partial signing configuration fails the build.
Keep the keystore and passwords in protected storage. CI builds stay unsigned
when none of these variables are present.

Privacy and license notices are available before pairing. Profile deletion
requires confirmation of the selected server and profile. An uncertain response
preserves local credentials so the learner can recover or contact the operator.
Unpairing removes local access without deleting the server profile.

Every build verifies the bundled Android notices against the actual release
dependency bytes and source licenses. See
[`apps/android/licenses/README.md`](../apps/android/licenses/README.md) for
regeneration and exact upstream attribution.

Native contract tests consume the same `packages/shared/fixtures/play/contract.json`.
Regenerate it with `npx tsx scripts/play/export-fixtures.ts`; the web parity test
checks it against actual engine projections. Native CI selects both mobile
clients on shared Play changes and tests Android 16 phone and Android 17 tablet.

On macOS, the real-server matrix plays six rounds, saves private notebook entries
and opens the same rematch across web/iOS, web/Android and Android-host/iOS pairs:

```bash
export SOTTO_NATIVE_ANDROID_SERIAL=emulator-5580
export SOTTO_NATIVE_IOS_SIMULATOR=YOUR_DEDICATED_SIMULATOR_UUID
node e2e/run.mjs --native
node --test e2e/native/*.test.mjs
```

Use the isolated PostgreSQL and Redis configuration described under Browser tests.
The runner installs native debug builds on the selected devices and uses real
pairing and invitation screens. It erases saved game data through those screens;
use dedicated test devices. Public invitation and round barriers travel through a
run-scoped loopback controller. Credentials stay with each client. The runner
removes its own port forwards and processes, and retains logs, screenshots and
Xcode results under `test-results/native`. Set `SOTTO_NATIVE_MATRIX_OUTPUT` to
choose another output directory or `SOTTO_NATIVE_IOS_BUILD` to reuse dedicated
DerivedData. The normal native gates exclude these external matrix cases.

A real phone needs a server address reachable from that phone. `localhost`
points to the phone itself. Use the host's LAN address or HTTPS domain; the
Android emulator uses `10.0.2.2` for its host. Android 17 requires app-wide local
network permission before connecting to a LAN server. A denial preserves saved
profiles and requests. Private split-DNS servers can use the manual permission
control in Saved connections. Granting permission never submits saved actions.

---

## 5. Provider Paths

Classes and FULL practice require five grammar questions, five reading questions,
three writing tasks, four listening questions when TTS is configured, and four
speaking prompts when STT is configured. Speaking reference audio requires both
providers. Missing speech access exempts the corresponding oral skill. A failing,
disabled, or invalid selected provider produces an error and keeps the work
incomplete. Grammar, reading, and writing remain required.

Generation is admitted through durable class and practice preparation jobs. Run
web and workers together with `npm run dev`, or start `npm run dev:workers`
alongside `npm run dev:web`. Leaving the page does not cancel preparation. Resume
saved work from the course page; use its cancellation and recovery controls for
interrupted generation. Unknown provider outcomes remain fenced until execution
cleanup is confirmed. Recovery does not waive required exercises.

Answers, drafts, recordings, and feedback belong to the saved learning attempt.
If another client changes progress, check saved progress before explicitly saving
your local edits. Classes advance only after every required skill passes. Practice
finishes after every exercise is answered or graded, including low scores.
Reading vocabulary is extracted from the exact passage and linked to course memory
without requiring audio.

Upgrades apply the `20260930100000_learning_requirements` Prisma migration before
starting the updated web and workers. Older progress and receipts remain readable.
An incomplete older class can be repaired without discarding retained successful
sections. Native clients should be updated with the server to consume preparation
responses and restored feedback. No additional environment variables are required.

### 5.1 One-Credential Hosted Provider

OpenAI can cover AI, TTS, and STT. Select OpenAI for all three capabilities and save one credential in `/welcome` or Admin.

### 5.2 Separate Providers

Select each specialized provider in the UI and save its credential. Sidedoor captures the selected credential before work is queued, so workers execute with the same authorized provider revision.

The dashboard usage widget shows provider usage from saved credentials and configured limits.

### 5.3 Local Agent

Choose Claude Code or Codex for generation and select a speech provider for audio. Local agent CLIs must be installed and authenticated outside Sotto. Sotto reports a setup error when the selected CLI is unavailable.

The model picker is populated from saved selections and local CLI discovery. Optional runtime variables can expose additional CLI model aliases:

```env
CLAUDE_CODE_MODEL="opus"
CLAUDE_CODE_MODELS="opus,sonnet,haiku,claude-fable-5"
CLAUDE_CODE_EFFORT="xhigh"
CLAUDE_CODE_EFFORTS="low,medium,high,xhigh,max"

CODEX_MODEL="gpt-5.5"
CODEX_MODELS="gpt-5.5,gpt-5.6"
CODEX_MODEL_REASONING_EFFORT="xhigh"
CODEX_MODEL_REASONING_EFFORTS="low,medium,high,xhigh,max"
```

#### Subscription usage during class generation

A class makes several model requests to write exercises and check their
answers. A section that needs repair can make additional requests. Usage
depends on the class, model, reasoning effort, and other work on the same
subscription.

In **Admin → Providers**, open the learning AI model settings and try a lower
**Reasoning effort** if your selected model offers one. Prepare one class and
compare your provider's usage meter before and after. Check every window the
provider shows for your plan and model. Preparing multiple classes together
still draws from those limits.

Sotto reads Claude Code's usage without generating a model response. The meter
shows the account and model limits Claude reports, including Fable when it has
its own allowance.

### 5.4 Totally Local Models

Use the no-code local contracts when running your own models. Save the local AI URL and model, local STT URL and model, and local TTS URL, model, and voice IDs in `/welcome` or Admin.

Owners can also open **Speech selection** in Settings or Admin. Set the server
endpoint under **Advanced settings**, then select **Find voices** to see names
and languages. Use **Listen** to preview a voice before selecting 2 to 8 voices.
These checks leave the saved speech selection and cloud credentials unchanged.
Select **Use local speech** to save. Advanced settings also keeps custom model
and manual voice IDs available; discovery preserves existing selections.

See `docs/05-provider-extension-guide.md` for the exact LLM/STT/TTS contracts and native-provider checklists.

---

### Material processing and learning maps

Apply committed Prisma migrations and generate the client after updating an
existing instance. Keep the web app and workers at the same source revision.
Material extraction, visual recognition, analysis and optimization run through
Redis/BullMQ. `npm run dev:workers` starts these handlers; the web server alone
does not process uploaded documents.

The upload capability endpoint is `GET /api/v1/materials/uploads`.
Current `SOTTO_PARTS` limits are ten files per batch, 100 MiB per original,
250 MiB per batch and 4 MiB per part. A profile may hold twenty pending files
totalling 500 MiB. Reservations expire after 24 hours. Complete or explicitly
cancel pending transfers before reserving replacements.

PDF processing currently allows 1,000 pages, 8 million pixels per rendered page,
an 8,192-pixel dimension and 64 MiB text per page. Each parser run allows 512 MiB
of generated artifacts, in addition to its staged original. Optimization compares
separate original and candidate parser runs, so its total workspace can be larger.
The child process has a 512 MiB V8 heap and ten-minute deadline. These bounds
do not enforce a native RSS limit. Container memory settings remain a separate
deployment concern. Limits and parser failures leave originals retained and
report unresolved coverage rather than silently shortening the document.

Visual recognition needs an explicit visual model with saved credentials and
an operator-reviewed capability for that exact provider/model. Configure the
capability in Admin Providers, then admit recognition from the document's
processing view. Embedded text remains available when recognition is pending
or unavailable. Recognition and source analysis may incur configured provider
costs. Unknown outcomes must settle through their retained execution records
before another paid attempt is admitted.

Existing courses can preview missing map bindings and lesson links through the
authenticated maintenance CLI:

```bash
export SOTTO_API_KEY='your existing paired device key'
npx tsx scripts/learning-map/backfill.ts --base-url http://localhost:3000 --course COURSE_ID
npx tsx scripts/learning-map/backfill.ts --base-url http://localhost:3000 --course COURSE_ID --apply
```

`SOTTO_URL` supplies the URL when `--base-url` is omitted.

Dry-run is the default. The private checkpoint resumes the same course, profile,
catalog and source meaning. `--checkpoint PATH` chooses its location. Apply adds
missing canonical bindings and exact lesson links. Existing explicit links,
pinned requirements, placement provenance and assessment history remain intact.
The report identifies originals needing extraction or analysis; it dispatches
no paid work and invents no historical mastery. A changed course identity, band,
catalog or captured coverage requires a fresh preview with a new checkpoint path.
A source page that changes between preview and apply is rejected; inspect a new dry-run before
resuming apply. Repeating an interrupted apply adds only rows still missing.

`ORIGINAL_VERIFICATION_REQUIRED` means an older material has no retained original
SHA256 receipt. This command does not verify or repair original bytes. There is
no in-place original-verification endpoint. Download the owned original if it is
available, then re-upload through Course notes to create a new checksum-verified
material and extraction ledger. Keep the older material and its source links.
`ORIGINAL_UNAVAILABLE` requires obtaining the source file again; retained text
alone cannot prove or reconstruct the original. These steps do not change mastery.

---

### 5.5 Vocabulary study and materials

Open a course's **Vocabulary** page to search its dictionary, inspect source
quotes, edit accepted meanings, and practice selected words. Course notes files
start a durable background vocabulary index after attachment to a course. Use
**Index all vocabulary** for older materials. Progress distinguishes queued work,
reviewed coverage, failures, and sources that need readable text. Image-only
documents need a reviewed transcription before vocabulary can be indexed.

Indexing processes the complete extracted text in bounded chunks, checks entry
coverage independently, and preserves existing mastery. Importing a word does
not demonstrate knowledge. New words remain unseen until studied or assessed.
Class and practice selection reuse due and weak dictionary words and pace new
introductions using demonstrated recall.

The [vocabulary flow](./06-user-flows.md#vocabulary-practice) separates
flashcard self-ratings from typed and listening recall. A first swipe schedules
a review. Further swipes through familiar words and extra practice leave the
schedule alone. A due review records the first answer once, even across tabs.
Meaning checks accept the dictionary translation and explicit alternatives.
Spelling checks preserve capitalization and accents. Edits apply to future sets.

Four findings shaped vocabulary practice.

- [Kim and Webb's analysis of 48 experiments](https://onlinelibrary.wiley.com/doi/10.1111/lang.12479) found that spacing practice helps second-language learning. Longer gaps helped on delayed tests even when immediate scores were similar.
- [Karpicke and Roediger](https://pubmed.ncbi.nlm.nih.gov/18276894/) found that retrieving words again after a successful answer helped later recall. [Pashler and colleagues](https://pubmed.ncbi.nlm.nih.gov/15641900/) found that showing the correct answer after a mistake improved later retention.
- [Webb's word-pair study](https://journals.sagepub.com/doi/full/10.1177/0033688209343854) found that practice direction affects which skills improve. Learners can retrieve both the meaning and the written word.
- [Webb, Yanagisawa and Uchihara's review of 22 studies](https://onlinelibrary.wiley.com/doi/10.1111/modl.12671) found smaller gains on delayed tests of both meaning and word form. Sotto reports delayed recall separately, using the first answer and excluding self-ratings and retries.

Eight cards and a 24-hour threshold for reporting delayed recall are product
choices. These studies do not establish a single best batch size or interval
for every learner.

Pronunciation requires explicitly configured local speech. The first request
creates a course-owned cached asset; repeated playback reuses it. Changing the
local model, endpoint, voice, or word creates a different cache identity.
Disabled or unavailable local speech reports its configuration error. No paid
speech provider is selected automatically. Uncertain indexing or audio outcomes
remain visible and fenced until execution recovery confirms they can be retried.

Apply the vocabulary study, pronunciation, and material-index Prisma migrations
and regenerate Prisma when upgrading. No new environment variables are required.
iPhone and iPad use the same study and refill routes as the web app. Update
the server before using focused review and continuous swipe in the native
app. Pending requests and drafts stay in the device Keychain until confirmed
or explicitly discarded. The terminal directs learners to the web app.

---

## 6. Live Provider Checks

Use the test action on each saved provider card in Admin. The request uses the same captured Sidedoor credential and endpoint policy as production work and reports the provider error directly.

---

## 7. What Works By Configuration Level

| Configuration                    | Available                                              |
| -------------------------------- | ------------------------------------------------------ |
| local DB + Redis + storage       | app shell, dashboard, settings, local library metadata |
| plus selected LLM or local agent | discovery, scripting, Q&A text paths                   |
| plus selected TTS                | end-to-end audio generation                            |
| plus selected STT                | meeting/audio transcription                            |

No missing capability should be hidden by an implicit provider fallback.

---

## 8. Development Commands

| Command                   | What it does                       |
| ------------------------- | ---------------------------------- |
| `npm run setup`           | bootstrap local OSS development    |
| `npm run dev`             | start web app and workers          |
| `npm run dev:web`         | start web app only                 |
| `npm run dev:workers`     | start workers only                 |
| `npm run lint`            | run ESLint                         |
| `npm run type-check`      | run TypeScript checks              |
| `npm run test`            | run Vitest                         |
| `npm run test:browser`    | run isolated learner browser tests |
| `npm run build`           | build web app                      |
| `npm run check:affected`  | checks for staged changes          |
| `npm run ci`              | full source validation             |
| `npm run prisma:push`     | push Prisma schema                 |
| `npm run prisma:generate` | generate Prisma client             |
| `npm run prisma:studio`   | open Prisma Studio                 |

Use Node 24, as recorded in `.node-version`, and install both Git hook stages:

```bash
pre-commit install --install-hooks
git add <changed-files>
git commit
```

The commit gate selects type checks and related tests from staged paths,
including deletions. Dependency manifests run workspace type checks; GitHub
runs the full dependency validation. Source changes in the same commit retain
their related tests. Dependency-only changes do not trigger Rust checks.
Configuration and runtime inputs that cannot be covered
by the test import graph select the full affected workspace suite. Documentation
and native-only commits avoid web validation. Pushes run Rust checks when the
TUI or its shared contracts change, without repeating the web suite and build.
Use `npm run check:affected` to run the staged gate manually during debugging;
the commit hook already runs it.

GitHub runs full source validation for web, package, and tooling changes before
merge. Web tests run in four independent shards, each with its own PostgreSQL
and Redis services. Lint, types and the web build run once. The Web check requires
the build checks and every shard to pass. Production and OSS images share the
main revision's validation. Native
and documentation changes avoid backend validation. Run `npm run ci` locally
to investigate broader failures or qualify an offline release. A passing focused
check does not replace applicable remote checks for the exact release revision.

### Offline scheduler comparison

New class and practice submissions record private review observations alongside
their existing SM-2 updates. Apply the additive Prisma migration before running
updated web and worker processes. No historical events are fabricated. Deleting
a course, memory target, class or practice session also deletes its observations.

Run an owned course comparison with a fixed held-out cutoff:

```bash
npm run learning:compare -- --course-id COURSE_ID --user-id USER_ID --test-after 2026-10-20T00:00:00Z
```

Add `--export /private/path/reviews.json` to create a new private snapshot, or
use `--input /private/path/reviews.json` for an offline replay without database
access. The command refuses to overwrite an export. Snapshots contain private
target and question identifiers; keep them local.

The report compares fixed-default FSRS recall predictions with the existing
mastery estimate on single-question vocabulary recognition events. It scores
each answer before updating either history. Earlier observations warm the model;
same-day reviews update history but are excluded from held-out metrics. Replay
stops at the first aggregate, missing or invalid transition and preserves earlier
predictions. Left-truncated histories are excluded and counted. SM-2 replay
checks use the canonical scheduler. The mastery baseline is not an SM-2 recall
probability. These metrics do not establish fewer required reviews, improved
learning, or the effect of a different review policy. Live scheduling is unchanged.

### Browser tests

The browser suite covers sign-in, provider setup, placement, and a complete class
with an assessment at 375px. It also exercises quiz retries, vocabulary refill,
source uploads, mock exams, workbook printing, live translation, and two-player games.
The production web build and learning workers use PostgreSQL, Redis, and local storage.
Local fixtures supply deterministic AI, transcription, and audio responses.

Install Chromium with `npx --no-install playwright install chromium`. Docker, FFmpeg,
and Chromaprint must also be available. Set `SIDEDOOR_TEST_DATABASE_URL` to a disposable
PostgreSQL server on `localhost` or `127.0.0.1`, with a database named `sidedoor_test`
and a role allowed to create databases. Then run `npm run test:browser`.

Set `SOTTO_TEST_PUBLIC_SOURCE=1` to include a class built from the public IANA
reserved domains article. Leave it unset for an offline run.

Run `SOTTO_TEST_PASSKEYS=1 npm run test:browser -- household-passkey.spec.ts` to
test passkey enrollment, sign-in, and removal on the canonical localhost origin.
Chromium supplies a virtual authenticator for this test.

The terminal pairing test requires `SOTTO_BROWSER_LINUX_TUI` to point to a built
Linux `sotto` executable and `SOTTO_BROWSER_LINUX_TUI_IMAGE` to name a local Docker
image with its runtime libraries and a `script` command for the pseudo-terminal.
Docker must expose the host through `host.docker.internal`.

The runner creates and removes a unique database, Redis container, storage directory,
and provider fixture for each run. It supplies `SOTTO_BROWSER_DIRECTORY`,
`SOTTO_BROWSER_PROVIDER`, and `SOTTO_BROWSER_PORT` internally. Do not configure these
in application environments. Failure screenshots and traces are written to
`test-results/browser` and `playwright-report`; CI retains them for seven days.

---

## 10. Troubleshooting

### PostgreSQL or Redis port is already in use

Change the Docker Compose port mapping or stop the local service using the port, then update `.env.local`.

### Prisma client is stale

```bash
npx prisma generate --schema=apps/web/prisma/schema.prisma
```

### FFmpeg is missing

Install it with your package manager:

```bash
brew install ffmpeg
```

or:

```bash
sudo apt install ffmpeg
```

### Provider validation fails

Check that the selected provider exactly matches the configured key. Sotto should report the missing provider capability and should not reroute to another provider automatically.

### Local storage fails

Confirm that **Local** storage is saved in `/welcome` or Admin and that the process can create the configured storage root. Keep `SIDEDOOR_EXECUTION_DIR` writable as well.

### Workers cannot reach services

Local development outside Docker should use `localhost`. Full Docker deployments should use service names such as `postgres`, `redis`, and `local-tts`.
