# Self-Host Deployment Guide

**Date:** 2026-12-30

**Summary:** Install Sotto on your computer with Docker, or deploy it to a VPS with explicit settings and private storage.

---

## Install on your computer

Start Docker and confirm `docker info` and `docker compose version` succeed.
Use Linux or macOS, or a WSL2 terminal with Docker Desktop integration on Windows.
Then run:

```bash
curl -fsSL https://sotto.fm/install.sh | bash
```

The installer verifies a matching published image pair before changing your
configuration. It downloads the release's Compose file, migrates the database,
seeds the curriculum, and waits for health. It stores settings in `~/.sotto/.env`.
Keep this file private and back it up along with your database and audio files.

Use the URL and instance password printed at completion. The default URL is
`http://localhost:3000`. The welcome wizard lets you configure languages and
providers. An OpenAI key covers generation and speech. Anthropic and local agent
logins cover generation; configure a speech provider for listening and speaking.

Choose option 5 to configure providers later in the browser. For unattended
installation, download the script first and pass the prompt settings to Bash:

```bash
curl -fsSL https://sotto.fm/install.sh -o install.sh
SOTTO_YES=1 SOTTO_AGENT_CHOICE=5 bash install.sh
```

Sotto Host is a desktop controller for an installed stack. Run the installer
first, then use the launcher to start or stop it. A Windows home directory differs
from a WSL home; use the browser from WSL if the launcher cannot find the stack.

```bash
sotto-host status
sotto-host update --check
sotto-host update
```

Updates use published images, rather than assuming the newest source commit has
a finished build. Failed downloads and pulls preserve your configuration.
`sotto-host rollback` restores the previous deployment files and images after an
update. Database migrations are forward-only; image rollback does not restore the
database. Keep the backup created before an update.

### Check local images after an update

Run `sotto-host images` to see which public web and worker images are on disk.
The command reads the local Docker inventory and the installer’s release pins.
It leaves images, containers, build caches and volumes untouched.

| Reference   | What it means                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| `current`   | The installed configuration pins this image.                                                                   |
| `rollback`  | The updater recorded this release for `sotto-host rollback`.                                                   |
| `saved`     | The configuration in `previous/.env` references this release.                                                  |
| `container` | A running or stopped container uses this image or a derivative.                                                |
| `other`     | None of these references matched. Check other installations and custom Compose files before removing anything. |

Rows with the same image ID share the same references. Docker counts shared
layers in each image’s size, so adding the sizes can overstate the space you
could recover. Use `docker system df -v` to check shared and unique sizes.
After an update, confirm `sotto-host status` reports the expected release
and keep the rollback images available. The installer pulls published images
and needs no local build cache.

### Sidedoor conversion

The Sidedoor conversion prepares canonical provider, model, storage, learner,
and encrypted credential state before switching releases. The active release
keeps its source tables during the candidate health check. Finalization removes
those tables only after health succeeds. Any preparation or finalization error
rolls back its database transaction and stops the update.

### Troubleshoot a local installation

Run `docker compose ps workers` from `~/.sotto` to check the local worker.
Compose sets `SOTTO_WORKER_HEALTHCHECK=1` inside that container. The check asks
the worker process to ping Redis and verify the consumers selected by its queue
filters. A maintenance-only worker can be healthy. A filter that selects no
work is unhealthy. The probe uses a local Linux socket and opens no TCP port.
If the worker stays unhealthy, check the queue filters and run
`docker compose logs --tail 100 workers redis`. Docker reports the failure
without restarting a running container.

| Problem                                               | Action                                                                                                                             |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Docker is installed but unavailable                   | Start Docker Desktop or the Docker daemon. Confirm `docker info` works as your user.                                               |
| `denied` or `unauthorized` while pulling Sotto images | The public package or release is unavailable. Maintainers must fix registry visibility; a new user should not need a GitHub token. |
| `no matching manifest`                                | The selected release lacks an image for your architecture. Use a release with matching platform support.                           |
| Port is already in use                                | Choose another port when prompted. Open the URL printed by the installer.                                                          |
| Startup or migration fails                            | Run `cd ~/.sotto && docker compose logs --tail 100 web workers postgres`. Resolve the reported error before retrying.              |
| Linux AppImage reports missing `appsink`              | Use a launcher release that bundles the media framework. Reinstalling the Docker stack does not fix an older launcher binary.      |

The VPS instructions below are for operators deploying behind their own domain.

## Native invitation distribution

Set the optional `SOTTO_IOS_APP_STORE_URL`, `SOTTO_ANDROID_PLAY_STORE_URL` and
`SOTTO_ANDROID_APK_URL` only to actual published HTTPS downloads. The invitation
and download pages leave unavailable stores explicit. Native source builds and
local emulator installs do not establish App Store or Play publication. Sign
Android APKs/AABs and iOS archives through your distribution account before
offering them. The Android application ID and iOS bundle ID are `fm.sotto.app`.

Invitations support the browser bridge and registered `sotto://play/join`
scheme, plus paste, game code and camera QR. They contain a server address and
expiring invitation code, never credentials. After installing, reopen the original
link or enter its server and code. The server must be reachable from the guest's
device. New profiles still require owner approval and a present accepting host.

Verified HTTPS app links require a controlled domain and actual signed app
identities. They are not enabled by default for arbitrary self-hosted domains.
The official iOS target declares `sotto.fm` and `sotto.afromero.co`, and this
server serves their exact Apple application identifier at
`/.well-known/apple-app-site-association`. Only GET and HEAD on that exact
endpoint bypass household access. The association covers only `/play/join`.
Deploy it on both domains before installing the newly signed app, then inspect
the archive's entitlements and verify HTTPS invitation opening. Other server
domains retain the browser, paste/code and QR flows.

To activate them for a distribution you control:

1. Read the Apple application identifier from the signed app's entitlements and
   add its exact domain to the app's Associated Domains entitlement. Register
   the matching HTTPS host and `/play/join` route in the Android manifest.
2. Serve `/.well-known/apple-app-site-association` with that actual application
   identifier and only `/play/join` in its `paths` or `components`. Serve
   `/.well-known/assetlinks.json` with `delegate_permission/common.handle_all_urls`,
   package `fm.sotto.app` and the SHA-256 fingerprints of the installed signing
   certificates. Play App Signing can use a different certificate from your
   upload key. Use the certificate that signs users' installed app.
3. Serve both files as JSON over HTTPS with status 200 and no redirects. Configure
   the front proxy to serve those exact files outside household authentication.
   The application does not expose a general public `/.well-known` exception.
4. Validate your actual files, supplying the signed identifier and certificate
   values in the named shell variables:

   ```bash
   node scripts/play/validate-associations.mjs \
     --aasa "$AASA_FILE" --apple-app-id "$APPLE_APP_ID" \
     --assetlinks "$ASSETLINKS_FILE" --android-package fm.sotto.app \
     --android-sha256 "$ANDROID_SIGNING_SHA256"
   ```

5. Install the signed apps and verify opening the real HTTPS invitation on both
   device families. JSON validation alone does not prove domain association.
   Keep the browser's Open in Sotto and paste/code paths available.

## Before You Start

You need:

- a Linux VPS with Ubuntu 24.04 or equivalent;
- a domain you control;
- DNS access for that domain;
- an SSH key installed on the VPS;
- provider accounts for the AI and TTS services you choose;
- a storage decision: local disk for first install, or S3-compatible object storage for production.

This guide assumes the app lives at `https://your-domain.example`. Replace that value everywhere with your own domain.

## 1. Provision the VPS

Run the server bootstrap as root:

```bash
ssh root@YOUR_SERVER_IP
bash -s < /path/to/local/scripts/setup-server.sh
```

The script creates a `sotto` user, installs Docker and Caddy, opens ports `22`, `80`, and `443`, and disables SSH password/root login.

Log back in as the app user:

```bash
ssh sotto@YOUR_SERVER_IP
```

## 2. Clone the Repository

```bash
git clone https://github.com/YOUR_ORG/YOUR_REPO.git ~/sotto
cd ~/sotto
```

## 3. Configure DNS

Create DNS records at your registrar:

| Type    | Host  | Value                                              |
| ------- | ----- | -------------------------------------------------- |
| `A`     | `@`   | `YOUR_SERVER_IPV4`                                 |
| `AAAA`  | `@`   | `YOUR_SERVER_IPV6` if used                         |
| `CNAME` | `www` | `your-domain.example` if you want the www redirect |

Wait until this resolves from your local machine:

```bash
dig your-domain.example +short
```

## 4. Create the Production Env File

```bash
cd ~/sotto
cp .env.example .env.production
chmod 600 .env.production
nano .env.production
```

Set these first:

```bash
NEXT_PUBLIC_APP_URL=https://your-domain.example
BYOK_ENCRYPTION_KEY=<openssl rand -base64 32>
```

Set database and Redis values for the included compose stack:

```bash
POSTGRES_USER=sotto
POSTGRES_PASSWORD=<strong password>
POSTGRES_DB=sotto
DATABASE_URL=postgresql://sotto:<strong password>@pgbouncer:5432/sotto?pgbouncer=true
DIRECT_DATABASE_URL=postgresql://sotto:<strong password>@postgres:5432/sotto
REDIS_PASSWORD=<strong password>
REDIS_URL=redis://:<strong password>@redis:6379
```

The infrastructure Compose file runs Pinchtab. Generate a dedicated token
with `openssl rand -hex 32` and set `PINCHTAB_TOKEN` in the private environment
used by Compose and the workers. To enable browser extraction in the app, set
`PINCHTAB_URL=http://pinchtab:9867`. Keep port 9867 private.

Set `SIDEDOOR_TRUSTED_PROXY=true` only when the app accepts requests exclusively
through a proxy that overwrites `X-Forwarded-For` with one verified client IP.
The proxy must remove any client-supplied `CF-Worker` value and preserve
trusted Worker markers from the edge.
In each 15-minute window, one verified network can use five of the ten
household password attempts. People on the same Wi-Fi may share those
five. IPv4 and its mapped IPv6 form count together. Other IPv6 addresses
share a limit within their /64. A successful sign-in leaves previous
failures in place. Passkeys remain available during a password lockout.

Without a verified address, only the household total applies to password
attempts. Sotto ignores address lists, invalid addresses and requests marked
with `CF-Worker` when identifying a network. Short request limits also
apply to the sign-in endpoint.

Keep every process that writes access state on the same Sidedoor version.
Stop old writers before starting the new ones. Before a downgrade to 0.8.1,
pause sign-ins and let active 15-minute windows expire. Older versions drop
the per-network counts when they save access state.

Storage ownership uses `DIRECT_DATABASE_URL` for session-level PostgreSQL locks.
Point it at PostgreSQL directly or a session pool, never a transaction pool.
When it is unset, storage uses `DATABASE_URL`, which must meet the same requirement.
An invalid or unavailable configured direct connection fails without switching databases.

Public images run as UID 1001. Production builds that share CLI homes with other
applications use `RUNTIME_UID=1000` for both web and workers. Every process sharing
a CLI home must use its owner UID; supplementary groups cannot access the CLI's
private directories. Keep one shared credential file so token refreshes remain
visible to every consumer. Do not recursively change CLI file modes.

Changing an existing deployment's runtime UID requires a coordinated stop of its
web and workers, a backup, and an ownership migration of its storage and execution
volumes. Preserve file contents, modes, inodes, and execution markers. Record the
previous ownership for rollback, including how to reverse ownership of newly
created files. Shared CLI homes need a separate audit of all consumers before any
ownership change. The default public images retain their existing UID, so normal
self-host updates do not require this transition.

Start the stack, open `/welcome`, and choose the AI, speech, and storage providers. Save hosted credentials or local service URLs there. Sidedoor encrypts credentials and applies the same configuration to web and worker processes. Provider usage and limits are configured in Admin alongside the corresponding saved credential.

Speaking reference audio can use the optional `SOTTO_SPEAKING_REFERENCE_KEYRING` secret. It is a JSON object with `version: 1`, an `active` key ID or `legacy`, and a `keys` array of up to 16 distinct 32-byte keys encoded as lowercase hexadecimal. A key ID is the SHA-256 digest of the UTF-8 string `sotto-speaking-reference-key-id-v1` followed by the raw key bytes. With the setting omitted, references use a key derived from `BYOK_ENCRYPTION_KEY`. The legacy key remains readable while that BYOK secret is retained.

Quote the JSON when setting it in an env file, which is also sourced by shell scripts:

```sh
SOTTO_SPEAKING_REFERENCE_KEYRING='{"version":1,"active":"legacy","keys":[]}'
```

To prepare a new key without printing it, create a private file outside the repository. The file starts with the legacy key active and records the new key ID in a comment:

```sh
umask 077
python3 - <<'PY'
import hashlib, json, os
from pathlib import Path

key = os.urandom(32)
key_id = hashlib.sha256(b'sotto-speaking-reference-key-id-v1' + key).hexdigest()
ring = json.dumps({'version': 1, 'active': 'legacy', 'keys': [key.hex()]}, separators=(',', ':'))
path = Path.home() / '.sotto-speaking-keyring.env'
with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as output:
    output.write(f"# Candidate key ID: {key_id}\nSOTTO_SPEAKING_REFERENCE_KEYRING='{ring}'\n")
PY
```

Keep the keyring identical on every web and worker process and back it up with the database and audio storage. Before activating a new key, deploy keyring-capable readers everywhere, drain older processes, and ensure rollback images can read it. Keep old keys for all live audio and retained backups. Changing `BYOK_ENCRYPTION_KEY` also affects provider credentials; do not change it solely to rotate speaking audio. Rewrapping existing audio and automated key retirement are not yet available.

For local media storage, select **Local** in `/welcome` or Admin and save the mounted shared storage root.

For optional Caddy www-redirect:

```bash
SOTTO_WWW_DOMAIN=www.your-domain.example
```

Leave that unset if you do not want the optional www-redirect Caddy block rendered.

## 5. Configure Caddy Import

As root, make sure `/etc/caddy/Caddyfile` imports fragments:

```bash
sudo mkdir -p /etc/caddy/conf.d
sudo tee /etc/caddy/Caddyfile >/dev/null <<'CADDY'
{
	email admin@your-domain.example
}

import /etc/caddy/conf.d/*
CADDY
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

`scripts/deploy.sh` renders the repository `Caddyfile` template with your `NEXT_PUBLIC_APP_URL` host and installs the result as `/etc/caddy/conf.d/sotto.conf`.

## 6. Deploy

The production runner requires a valid saved slot and a schema version 2
continuity review for established stacks. A missing or invalid slot on an
existing stack requires separately reviewed recovery. For a clean primary
production installation, use the explicit setup command below. For a dedicated
self-hosted install, use the installer in the opening section instead.

```bash
SOTTO_ENV_FILE=~/sotto/.env.production bash scripts/deploy.sh --bootstrap-clean-primary
```

Clean bootstrap accepts only the primary `sotto` stack with new local data
volumes and the documented PostgreSQL and Redis service endpoints. It rejects
existing containers, volumes, networks, backup or retention records, and Caddy
destinations. Preinstall the infrastructure images and capacity checker. An
interrupted setup retains its resources and unresolved marker for reviewed
recovery. Do not remove the marker or retry setup against the same data.

```bash
cd ~/sotto
SOTTO_ENV_FILE=~/sotto/.env.production bash scripts/deploy.sh
```

Production deployment uses `SOTTO_IMAGE_SOURCE=registry` and rejects server builds. Build the web and worker images on a separate machine or CI runner. The web image must include your `NEXT_PUBLIC_APP_URL` and `NEXT_PUBLIC_VAPID_PUBLIC_KEY` at build time. Local development and the OSS installer keep their existing compose workflows.

The worker image processes jobs with `tsx`; it does not build or serve the Next.js
application. Its dependency layer excludes Next.js, its compiler, musl-only native
packages and common dependency source maps. It retains first-party source, declarations,
licenses, Prisma tooling, agent CLIs and the glibc native document/image libraries.
Dependency stack traces may therefore refer to distributed JavaScript rather than
the original library source. The separate web image retains Next.js.

Set `SOTTO_RELEASE_SHA` to the full committed checkout SHA and provide complete digest references in `SOTTO_WEB_IMAGE_REF` and `SOTTO_WORKERS_IMAGE_REF`. Both images must carry that revision in the `org.opencontainers.image.revision` label. Supply measured positive byte counts from the builder: `SOTTO_WEB_IMAGE_BYTES`, `SOTTO_WEB_TRANSFER_BYTES`, `SOTTO_WORKERS_IMAGE_BYTES`, and `SOTTO_WORKERS_TRANSFER_BYTES`. Expanded image sizes and compressed transfer sizes are separate inputs. The checkout and submodules must be clean and match the selected release; the script does not pull a moving branch.

The production image workflow publishes `production-release.json` and
`production-release-metadata.json` in the same release artifact. The first file
retains the source SHA and three immutable image references. The second binds
each image's actual ID, configuration digest, architecture, source revision and
canonical storage measurements to the successful source-validation and image
build runs. Worker metadata also includes the schema, rolling contract, queue
names and complete provider asset inventory. Verify the artifact's run and
source identities before using these records. Operators can use the published
measurements and inventories without downloading the images locally.

Failed-job retries reuse the exact artifacts from successful image jobs in the
same run. Each receipt retains its actual attempt number. Full reruns preserve
separate image receipts and replace the final release artifact with the latest
verified aggregate.

The builder runs `scripts/deploy/images/measure_image.py` against each verified
image. Expanded bytes retain the larger of allocated layer storage and image
history. Transfer bytes retain the larger of the saved archive and its gzip.
Production uses a containerd image store so the recorded image ID matches the
digest that the serving daemon will inspect. Configuration digests remain
separate identities. Registry build caches have separate writers for each image
and platform. A cache miss rebuilds the image through the same smoke checks.

Source validation runs independent web, package, deployment-tooling and speech
checks in parallel on the same source revision. The final source check requires
every group to succeed. Local `npm run ci` still runs the complete check suite.

Install your reviewed shared-host capacity checker before using this production script. `PRODUCTION_CAPACITY_CHECKER` defaults to `/usr/local/lib/production/production_capacity.py`. Its `before-import` command receives `--image-bytes` and `--transfer-bytes`; `before-switch` checks remaining capacity after imports. A missing checker or rejected allocation stops deployment. Use a policy that reserves at least 10 GiB, rejects disk or inode usage at 85%, and requires 100,000 free inodes. The script holds `/var/lock/production-build.lock` through health verification. Preinstall any required infrastructure/helper images through the same admission process; service commands cannot pull unbudgeted images.

Provide `SOTTO_BACKUP_BYTES` as a measured allowance for the database archive. The checker reserves that allocation alongside absent images; exact digests already present need no import budget. `SOTTO_BACKUP_DIR` defaults to `$HOME/.local/state/sotto-backups/$SOTTO_STACK`. Before candidate startup, the script checks database size, creates a custom-format `pg_dump`, reads the full archive with `pg_restore` without restoring a database, and retains its checksum. The current site keeps serving during this transactionally consistent backup. Completed deployments retain the newest ten successful backups and all backups younger than thirty days, including the current and previous deployment. Cleanup removes only older backups with matching success metadata and checksums. Failed, unmarked, malformed, and symlinked backups remain for review.

Existing-stack deployments require identical Prisma schema and migration assets. The default rolling path also requires identical shared job contracts and Sidedoor runtime assets between current and candidate workers. The runner verifies applied migration checksums and finalized access state without writing to the database. It preserves shared credentials and running infrastructure. Runtime differences require the exact-pair compatibility procedure below. Schema changes require a separate migration procedure.

The old site serves pages, APIs and audio throughout backup, candidate startup and worker draining. After candidate health and smoke checks pass, the runner saves each queue's original pause flag, pauses delivery and waits for active jobs and provider cleanup to settle. New asynchronous requests remain durable and wait for delivery to resume. Workers are replaced individually only after their captured process trees are idle. Caddy then routes to the healthy candidate, the runner restores the original queue flags and gracefully retires the old web slot without a forced-kill deadline. Routine compatible releases do not install a full-site maintenance response.

A failed candidate leaves the old slot serving. Failures during replacement restore old routing and verified workers before resuming queues. Unknown provider ownership, unresolved cleanup or an unverified rollback retains the deployment lock and evidence, with queues paused. The durable `$HOME/.local/state/sotto-deploy/unresolved.json` marker also blocks a new attempt after an interrupted controller. Inspect the recorded containers, queue manifest and cleanup state before clearing that marker. Never clear it to bypass unresolved work.

Matching schema-review hashes cannot bypass this restriction. Additive enum changes can still make newly written rows unreadable by older Prisma clients. Before a separate schema-changing rollout, fence HTTP admissions, preserve and pause the affected queues, verify that active jobs and provider executions have settled, and only then stop the old services. Worker shutdown cancels active jobs; it does not safely drain them. The migration procedure must define the point after which recovery keeps admissions fenced and proceeds with compatible code instead of restarting the previous release.

### Isolated App Review image

The official review server needs a web image built for `https://demo.sotto.fm`.
After the exact `main` revision passes source validation, dispatch
`deploy.yml` with the boolean `review_only` input enabled. This uses a separate
concurrency group and skips all production image jobs. Normal production
triggers retain their existing behavior.

The review job uses the existing web Dockerfile, fixes the build origin and UID
1000, runs the canonical web smoke checks, and publishes an immutable
`ghcr.io/affromero/sotto-review-web` image. Its separate
`review-release-SHA-ATTEMPT` artifact contains `review-release.json`, including
canonical image measurements, configuration digest, origin and Actions run
identities. The three production image roles and receipts remain unchanged.

Before admitting the image, independently verify the successful source and
builder runs at the exact SHA and download the artifact from that builder run.
Validate the receipt against those independently observed identities:

```bash
python3 -m scripts.deploy.review.artifact validate \
  --release-sha "$RELEASE_SHA" --reference "$REVIEW_IMAGE_REF" \
  --run-id "$BUILDER_RUN_ID" --run-attempt "$BUILDER_RUN_ATTEMPT" \
  --source-run-id "$SOURCE_RUN_ID" --receipt review-release.json
```

The origin field records the trusted workflow's build input and inspected image
label. It does not inspect a runtime environment variable. This artifact supplies
image evidence; upgrading the established review database still requires a
reviewed migration and recovery procedure. Do not run a first-install bootstrap
against its existing data.

### Upgrade the established store-review server

The existing demo serves both App Store and Google Play reviewers. Its guarded
upgrade keeps the two existing profiles, storage and selected speech providers.
Learning generation uses its separately admitted Codex CLI home, shared by the
review web and worker. Keep that home separate from production credentials.

Both profiles are authenticated and their preferences and existing course IDs
are checked. Learning and speech workloads run on one or two profiles with an
admitted absent course pair and an existing seeded curriculum. A profile that
already has that course can be checked without generating new learning work.

If both review profiles already use the only seeded pair, the successor may
admit the authored English-to-Spanish curriculum for one profile. Bind the
seed receipt and matching private workload input to the attempt. Before
fencing, verify the exact existing course IDs and confirm that the new pair,
curriculum ID, and target catalog are absent. The runner applies the seed
after verifying the migrated schema. The seed transaction checks the admitted
receipt before committing. The runner then checks the new catalog and lesson
records and rechecks the original data before starting the candidate.

The private review policy binds separate service and helper memory limits,
their Node heap settings, and the public operator contact through the existing
`SOTTO_PRIVACY_CONTACT_EMAIL` setting. Helpers count toward capacity alongside
the web and worker, with the existing reserve retained. The review queues keep
all functionality with one concurrent job per queue. Measure cold startup and
real workloads, including helper memory and swap, before admitting the limits.
This does not change production or self-hosting defaults.

Before starting, independently admit the exact source, successful CI runs,
immutable image receipts, staged migration inventories, host topology and
private inputs. Preserve the original data and queue evidence. Record the
checksum of the validated live Caddy fragment so the successor restores its
current routing after maintenance. Keep the predecessor's original routing
record as deployment evidence. Require an
admitted Linux kernel proof of the review-only network guard. Import missing
images through capacity admission before creating the private, checksum-bound
`Attempt` with `scripts.deploy.review.state.Attempt.create`. The controller
requires those images to be present and performs no builds or image pulls.

From the admitted source directory, launch the owned attempt:

```bash
python3 -m scripts.deploy.review.runtime.controller \
  --launch --attempt "$REVIEW_ATTEMPT_DIR"
```

The detached supervisor acquires the shared deployment lock on FD9 itself.
Do not wrap this command in another `flock`. It holds the public 503
maintenance fence through backups, staged SQL, provider configuration, learning
and speech workloads. Public routing returns after those checks pass. Complete
browser and two-player checks separately after cutover.

A completed App Review deployment can admit a code-only successor with
`runtimeOnly: true` in its bound manifest. Supply a candidate stage with the
same migration hashes and queue names as the predecessor. The controller takes
a fresh backup, checks the live database and queue inventory, and disallows
`prisma migrate deploy` for the attempt. An explicitly admitted
`retainedAssessmentFailure` identifies one failed assessment job to preserve.
The controller verifies the exact job, unresolved assessment, and drained
execution before accepting that failed delivery in the retained Redis inventory.
Use `retainedSettledInteractionFailures` to admit additional failed prerequisite
or assessment deliveries whose outbox records are complete and whose executions
have drained. Each entry binds its operation ID, handler version and outbox
fingerprint. The controller verifies each exact delivery and preserves its
failed queue record.

On failure or a requested stop, inspect the private attempt records and resolve
the recorded cause. The live supervisor retains FD9. After fencing begins,
recovery keeps the 503 response in place. Resume only that verified held
process:

```bash
python3 -m scripts.deploy.review.runtime.controller \
  --resume --attempt "$REVIEW_ATTEMPT_DIR"
```

SIGKILL or reboot releases the kernel lock. The unresolved marker and retained
fence block automatic startup. After verifying that the old supervisor is gone,
use `--launch --recover` with the same attempt directory. Once SQL may have
started, recovery moves forward with compatible code. Keep the marker, backups
and failed records; do not restart the old release or run a first-install
bootstrap against this database.

A reviewed workload recovery may use a root-owned compatible source bundle
from `/var/lib/sotto-review-recovery/<tested-sha>/source`. Its authorization
binds the same attempt, retained failure and backup, original workload
checkpoint, completed storage recovery and exact stitch retry. The controller
rechecks the repaired lesson and preserves its original deadline and operation.
It gives the existing workload one separate, nonrenewable verification window
under the public fence. Stage an exact source revision with successful GitHub
checks before handing off the held attempt. Keep this source bundle and its
authorization for the completed release's startup and future upgrades.

A held startup inspection can use a reviewed compatible source when the
attempt already admits a retained rejected assessment. Its authorization binds
the failed inspection, held supervisor, pre-worker activation record, verified
Redis inventory, backup, and exact candidate web container. Keep the route
fenced and use the same attempt. The corrected inspection must pass before
the worker starts and the original queue flags are restored.

When confirmed web and Codex discovery memory pressure prevents continuation,
the reviewed authorization can bind a one-time cap increase for the exact
stopped web container. The controller checks the full adjusted capacity,
preserves the original container binding in its recovery record, and verifies
the live cgroup through provider discovery and the workload before cutover.

A held runtime-only attempt with an exhausted workload may transfer the
maintenance fence to one reviewed replacement. The replacement manifest binds
the held attempt, its retained records, and the exact cancelled synthetic
course. Install its matching root-owned `image-supersession.json` under
`/var/lib/sotto-review-recovery/<controller-source-sha>/`. After verifying
that the held supervisor has exited, the replacement acquires the shared
deployment lock, verifies both held containers, and transfers the marker
without changing the maintenance route. The controller captures the queue and
storage state, stops those writers, and verifies a new backup before activation.
Both new images must share a verified source and keep queue names unchanged;
migrations either match the held inventory (`runtimeOnly: true`) or append
reviewed published migrations in order. Retain the older image protection
record and release evidence.
After the verified idle supervisor exits, import the missing images from the
replacement controller's verified source:

```bash
python3 -m scripts.deploy.review.runtime.recovery.image_import \
  --attempt "$REVIEW_ATTEMPT_DIR"
```

It acquires the shared lock and checks the root authorization, the held marker,
the held containers, and the exact image receipts. Each missing image must
pass disk and inode admission before its pull. An interrupted pull leaves a
pending protection record that the same authorized attempt can resume. The
import does not transfer the maintenance marker or start either replacement
container.
The new workload cleans up only the exact unsubmitted synthetic draft through
its scoped API, then verifies a fresh class and speaking result before cutover.

Completion installs and enables `sotto-review-start.service` for the captured
release. It runs after Docker and the review network guard, using this entry
point from the admitted source directory:

```bash
python3 -m scripts.deploy.review.runtime.controller \
  --start-completed --attempt "$REVIEW_ATTEMPT_DIR"
```

It rejects unresolved deployments and verifies the retained release, guard and
both exact container configurations before starting the captured containers.
It does not create replacement containers or perform a new deployment. The
installer leaves running services alone; it does not restart Docker or the host.

### Fenced schema transitions

For an established stack, `bash scripts/deploy/schema/deploy.sh REVIEW EVIDENCE`
uses a separate, explicit procedure. The ordinary `scripts/deploy.sh` invocation
continues to reject different Prisma assets. Both paths use the same committed
release, immutable images, capacity admission, deployment lock and provider
continuity checks. The fenced procedure supports added migration SQL while
preserving every previously published migration file. An existing provider
activation must remain enabled. Schema review version 1 requires unchanged
queue names. Version 2 supports an explicitly reviewed addition of queues.

Supply the ordinary schema version 2 runtime continuity review through
`SOTTO_COMPATIBILITY_REVIEW_FILE` and `SOTTO_COMPATIBILITY_EVIDENCE_FILE`.
The additional private schema review has exactly these fields:

| Field                                        | Required value                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------- |
| `schemaVersion`                              | Integer `1`, or `2` for an additive queue transition                             |
| `procedure`                                  | `fenced-schema-migration`                                                        |
| `stack`, `releaseSha`                        | Exact stack and full candidate source SHA                                        |
| `candidateWebImage`, `candidateWorkersImage` | Exact digest-pinned references                                                   |
| `candidateSchemaHash`                        | Candidate's canonical Prisma asset hash                                          |
| `previousSchemaHashes`                       | Object mapping every captured worker image ID to its canonical Prisma asset hash |
| `compatibilityReviewSha256`                  | SHA-256 of the exact schema version 2 review file bytes                          |
| `reviewer`, `evidenceSha256`                 | Independent schema reviewer and SHA-256 of the exact schema evidence bytes       |

Version 2 additionally requires `queueTransition`, containing exactly
`previousQueues`, `candidateQueues`, and `addedQueues`. Each is a sorted,
unique, nonempty list of at most 100 queue names. The candidate must retain
every previous queue, and `addedQueues` must equal the exact difference.
Canonical probes of the immutable candidate and every previous worker image
must match these inventories. Removing or renaming queues is unsupported.

The captured old runtime saves the actual original pause state of every queue
in the candidate inventory, including newly added names. Snapshot reads avoid
updating queue metadata. Both old and candidate runtimes use that complete
version 2 manifest for pausing, drain checks, recovery and state restoration.
An unrelated queue or a changed runtime inventory stops the transition.

The runtime review binds all four previous containers, both complete provider
inventories and every changed runtime file, including Prisma assets. Schema
evidence must review the actual SQL, retained queued work, generated clients,
storage and provider ownership, and recovery after a partial migration. Both
accepted reviews are saved and fsynced before service changes.

Before maintenance, the controller saves the original queue flags and proves
that application and direct migration connections reach the same actual
PostgreSQL server, database and schema. It then persists the preparation
receipt, installs and verifies a full HTTP 503 response, pauses delivery, and
waits for both asynchronous and synchronous executions to settle. It gracefully
retires the exact old web and workers and rejects replacement processes under
their Compose labels. The authoritative backup is taken and verified after
those writers stop, so it includes their final accepted writes.

Class repair operations can contain retained-quiz receipts that older services
cannot read. Keep admissions fenced until all old web and worker processes have
stopped. Once a new receipt is written, recover with receipt-aware services.
During repair, database writers must run with the quiz triggers enabled and must
not use replica mode. Stop imports or replication apply processes that can write
class sections or questions while the application accepts repair work. Restrict
trigger and function changes to the reviewed migration role. Application
writers must not be able to switch to replica mode, change those triggers or
functions, or create objects in schemas on the application search path.

The controller records irreversible cutover before running the candidate's
`prisma migrate deploy`. It then verifies the complete applied migration
inventory with the canonical access check and runs `prisma migrate diff`
against the candidate schema. The current Prisma introspector loses BTree
operator-class metadata. The controller accepts its exact repeated drop/create
pair for `SidedoorState_id_pattern_idx` only after separately verifying the full
PostgreSQL definition, `text_pattern_ops`, ordering, collation, key count and
valid/ready/live flags. Any additional SQL, different index metadata or other
comparison failure retains maintenance. This specific limitation is recorded in
a fsynced drift receipt and reported visibly. SQL-only constraints also require
migration regression coverage. Candidate
services start with queues paused. Health, smoke checks and enabled provider
continuity must pass before routing and the original queue flags are restored.

Any failure after fencing retains maintenance, paused delivery, the shared lock
and the unresolved attempt marker. This includes a lost Caddy response, partial
SQL application, failed drift checks and errors while restoring queue flags.
The controller never resolves migration history or restarts old code after a
migration has started. Before that point, a reviewed recovery may return to the
captured old release after its execution ownership is proven settled.

The controller probes every captured worker image and the candidate image,
requires all previous inventories to agree, and matches them to the version 2
`queueTransition` review. Only strict additions are permitted. Version 1
continues to require unchanged queues.
The runtime compatibility review remains version 2 and retains its complete
container, provider and changed-file bindings.

Before fencing, the controller saves a version 2 original queue manifest with
the pause flags for the union of both inventories. Its transition proof binds
the stack, release, exact images and accepted review hashes. Every queue command
checks that proof and the actual runtime's inventory. The injected helper can
pause added queues from a previous worker without changing its installed code.

Added queues must have no jobs in any state, schedulers, connected workers,
active execution owners or incomplete durable outbox work. The controller checks
this before saving the original manifest and again after all four captured old
services stop, before backup or migration. The final check uses the application
database connection, whose identity was compared with the direct migration
connection before fencing. Work found during drainage retains maintenance and
the original manifest. Recovery never replaces that snapshot or deletes work.
After candidate startup, restoring flags preserves legitimate candidate work
and each queue's original paused state.

For recovery, retain `schema-preparation.json`, `schema-stopped.json`, both
accepted reviews, the original queue manifest, migration/drift logs and the
verified backup from the attempt directory. Inspect the exact migration state
and captured containers before preparing recovery. After migration starts,
finish with compatible code and the same admitted images and saved overrides;
keep HTTP and delivery fenced until database checks and all four candidate
services pass. Verify routing and restore the saved queue flags before clearing
the exact resolved marker. An automatic database restore, migration-history
resolution or marker deletion is never a retry strategy.

### Reviewed runtime compatibility

Every deployment to an established stack requires a schema version 2 runtime
continuity review, including deployments with matching rolling contracts and
no configured Fish state. A missing or invalid deployment slot on an existing
stack stops the production runner and requires reviewed recovery.
For a new self-hosted installation on a dedicated host, use the installer in
the opening section of this guide. The installer does not bootstrap a shared
production stack. The previous schema version 1 first-activation procedure no
longer applies to established stacks.

For a runtime upgrade with unchanged Prisma assets, independently review the
exact current and candidate immutable images before enabling overlap. Compare
installed dependency versions and executable changes, existing queued job
versions and payloads, credential envelopes, authority checks, storage records,
provider execution ownership, and cleanup semantics. Verify that old HTTP
requests can finish safely while new workers run. Verify that shared state
written before old HTTP retirement remains readable by the old code. If the old
catalog cannot read new provider state, stop and prepare a separately reviewed
procedure. A version number or passing schema hash does not establish that
compatibility.

Set `SOTTO_COMPATIBILITY_REVIEW_FILE` and
`SOTTO_COMPATIBILITY_EVIDENCE_FILE` to private, operator-owned regular files.
The evidence contains the actual independent review. A schema version 2 review
file is JSON with these fields and the `providerActivation` object below:

| Field                     | Required value                                                              |
| ------------------------- | --------------------------------------------------------------------------- |
| `schemaVersion`           | Integer `2`                                                                 |
| `procedure`               | `compatible-runtime-overlap`                                                |
| `stack`                   | Exact `SOTTO_STACK`                                                         |
| `releaseSha`              | Full candidate source SHA                                                   |
| `candidateWebImage`       | Exact digest-pinned web reference                                           |
| `candidateWorkersImage`   | Exact digest-pinned worker reference                                        |
| `previousWebImage`        | Captured previous web image ID                                              |
| `previousWorkerContracts` | Object mapping every captured worker image ID to its measured contract hash |
| `candidateContract`       | Measured candidate worker contract hash                                     |
| `reviewer`                | Independent reviewer identity                                               |
| `evidenceSha256`          | SHA-256 of the exact evidence file bytes                                    |

Use `scripts/deploy/checks/rolling-contract.cjs` against the exact images to
measure runtime hashes. It follows Node's workspace package search paths while
rejecting symlinked or incomplete executable packages. The validator rejects
duplicate JSON fields, stale identities, extra fields, changed evidence, and
unreviewed mismatches. Accepted review and evidence bytes are saved together
in the durable attempt directory before services change.

The `providerActivation` object contains exactly these fields:

| Field                  | Required value                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `mode`                 | `preserve-existing`                                                                                                                  |
| `previousReleaseSha`   | Full source SHA of the previous installation                                                                                         |
| `previousAssetsHash`   | Complete protected asset hash of the previous workers                                                                                |
| `candidateAssetsHash`  | Complete protected asset hash of the candidate workers                                                                               |
| `reviewedRuntimeFiles` | Exact changed file paths, each with `previousSha256` and `candidateSha256`; use `null` only for an added or removed file             |
| `previousRuntimes`     | Exact `containerId` and `imageId` for `web`, `workers-heavy`, `workers-pipeline` and `workers-light`, with optional `activationMode` |

Generate both asset inventories with
`scripts/deploy/runtime/provider-assets.cjs`. Independently review the complete
changed file set and the resulting behavior. Every changed asset must appear in
the review; wildcards, missing changes and unrelated entries are rejected. By
default, the runner verifies each captured runtime's source revision, enabled
activation record and unique read-only mount. It prepares an enabled candidate
record before starting the candidate services, then checks the old and
candidate runtimes again before switching traffic. The reviewer must establish
that this overlap is safe, including when Fish has never been configured.
Compatibility, backup, queue, capacity and recovery checks still apply.

Each previous runtime defaults to `activationMode: "release-record"`, which
requires the enabled release-bound record and read-only mount. An independent
review may explicitly select `activationMode: "implicit-enabled"` when that
exact previous runtime already permits the provider with its activation variable
absent. Independently verify this behavior for each runtime. An absent variable
alone does not prove that the old runtime supports Fish or can safely overlap
with the candidate. The protected inventories bind the reviewed activation code.
The guard still checks its container, image, release, ownership and running
state. It rejects any activation environment entry, including an empty or bare
entry, and any mount covering or inside the activation directory. This mode
applies only to captured previous runtimes and the old web during overlap.
Every candidate requires a new enabled release-bound record and read-only mount.
The mounted gate is readable by the verified runtime UID without exposing the
private review directory. Missing, unreadable, malformed, oversized, symlinked,
empty, or mismatched configured gates fail closed. An absent variable preserves
ordinary local behavior. If a previous runtime cannot satisfy the reviewed
continuity requirements, stop and prepare a separately reviewed procedure.

After saving original queue flags, a compatibility rollout persists a
`compatibility-preparation` recovery marker before pausing or replacing
workers. A crash blocks subsequent deployments so the original queue manifest
cannot be overwritten. Verified failures before candidate routing may restore
the old services and clear only that attempt's preparation marker.

Before installing candidate routing, the runner atomically advances the
marker to `compatibility-cutover`. From that point, new features may write
state or jobs that old code cannot process. Automatic rollback to old code is
disabled. Any failure retains the deployment lock, compatible services,
review evidence and original queue manifest. The runner attempts to pause
delivery again and records observed queue flags, including after a partial
restore. Unconfirmed fencing remains an error; active work is never killed to
claim a drain. Recovery requires reviewed forward progress with compatible
code. Do not clear the marker to retry a deployment.

Successful rollout clears its cutover marker only after public health, old
HTTP retirement, image retention, backup retention and rollback-tag updates
finish. The enabled candidate gate directory remains available for the active
containers. Saved old image digests remain recovery evidence. They do not
authorize rolling back after a new provider or job format has been activated.
Register the operator's Fish key and test it after old services have fully
settled.

Rollback protection records live in `PRODUCTION_IMAGE_RETENTION_DIR`, defaulting to `$HOME/.local/state/production-image-retention`. Each attempt protects its incoming and existing image IDs before service changes. Success retains the new images and pre-deploy images; failed-attempt records remain until reviewed maintenance retires them. Deployment does not prune images, build caches or volumes.

If your host already uses rollback tags, set `SOTTO_WORKERS_ROLLBACK_TAG` and `SOTTO_WEB_ROLLBACK_TAG` to those exact existing references. After successful health verification, the script updates them to the captured pre-deploy image IDs. Failed deployments leave those tags unchanged.

The deploy script:

1. verifies the exact committed release and acquires the shared lock;
2. copies `.env.production` to `.env` for Docker Compose;
3. admits the measured image budget, pulls verified digests and rechecks capacity;
4. records rollback image protection and validates Caddy;
5. verifies existing infrastructure, access state and migration checksums;
6. backs up the database while the current site serves, then checks RAM for overlapping web slots;
7. starts and health-checks the new web slot, then runs `scripts/smoke-prod.sh`;
8. preserves queue flags, pauses delivery and drains jobs before replacing idle workers individually;
9. switches Caddy to the verified candidate and restores queue flags;
10. gracefully stops the previous web slot and records successful image retention after final capacity verification.

## 7. Verify

```bash
curl -s https://your-domain.example/api/v1/health
docker compose -f docker-compose.infra.yml ps
docker compose -f docker-compose.workers.yml ps
```

Check app-slot containers by project name:

```bash
docker compose -f docker-compose.app.yml -p sotto-blue ps
docker compose -f docker-compose.app.yml -p sotto-green ps
```

Exactly one app slot should be active after a successful deploy.

## 8. Storage CORS

For S3-compatible storage, restrict CORS to your exact public app URL:

```json
[
  {
    "AllowedOrigins": ["https://your-domain.example"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "MaxAgeSeconds": 3600
  }
]
```

Do not use wildcard origins for private episode audio.

## 9. Backups

Enable database backups:

```bash
mkdir -p ~/backups
(crontab -l 2>/dev/null; echo "0 3 * * * ~/sotto/scripts/backup.sh") | crontab -
```

Also back up the selected storage backend. A database backup without the generated audio files is not a complete restore path.

## Troubleshooting

| Symptom                     | Check                                                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------- |
| Deploy cannot find env      | `SOTTO_ENV_FILE` path or `~/sotto/.env.production`                                                   |
| Caddy reload fails          | `sudo caddy validate --config /etc/caddy/Caddyfile`                                                  |
| Health check fails          | `docker compose -f docker-compose.app.yml -p sotto-blue logs web --tail 80` and the green equivalent |
| Workers do not process jobs | `REDIS_URL`, `DATABASE_URL`, and worker logs                                                         |
| Audio is not reachable      | storage provider env, bucket CORS, and private stream route authorization                            |

## Update Flow

After the first deploy, updates are the same command:

```bash
cd ~/sotto
SOTTO_ENV_FILE=~/sotto/.env.production bash scripts/deploy.sh
```

The slot file at `~/.sotto-deploy-slot` records which app slot is active. Do not edit it during a deploy.
