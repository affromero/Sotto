# Background class preparation

Updated: December 10, 2026

Durable class and practice preparation preserves learner authority, execution cleanup, and visible outcomes.

New audio generations and ordinary failed-stitch resumes use bundled stock sound
effects. They do not require a separate premium effects credential. Existing jobs
retain their recorded sound policy; an explicitly admitted premium job still
surfaces provider failures without switching to stock effects.

Run `node scripts/tests/browser/preparation-layout.mjs` from the repository root
to verify the expanded schedule and activity panels at 375px. The browser probe
uses synthetic HTTP responses and writes screenshots to `test-results/preparation-layout/`.

Class preparation is admitted to durable storage before generation starts. A worker prepares the class through the existing curriculum and mastery gates. Closing the browser does not discard an accepted task.

On the course card, **Take a class** starts immediate preparation. **Prepare a class later** schedules one task within the next seven days. Select a local time and a maximum number of model requests. The saved time zone and selected model appear under **Preparation activity**. **Check preparation** retrieves a saved task after reopening the page.

Scheduled preparation uses an API or local HTTP model. It generates the listening script but leaves audio for a subsequent learner action. Ordinary manual preparation retains its existing audio behavior. Subscription CLI requests have no enforceable HTTP request count; bounded CLI preparation requires the optional isolated Claude broker described in [isolated agents](isolated-agents.md).

## Subscription reserve and resume

For **Take a class** with a local Codex or Claude Code subscription, open
**Subscription reserve** and enter how much allowance to leave free. For
example, 30% pauses new model requests once a relevant usage meter reaches
70%. Sotto checks the account and any applicable model meter before dispatch.
A plan with only a weekly window uses that window. Model-specific allowances
such as Fable use the separate meter when the provider reports it. An
unavailable reading pauses generation. Other apps and calls already in
progress can still move the meter past the threshold.

**Resume preparation** retries the same class and reuses completed model
responses when the account, model, prompt, and response schema still match.
The responses pass through the regular validation and teaching reviews.
When a preparation fails teaching or section quality review after one or more
stages already passed (for example, intro, teaching, and reading passed while
grammar failed), Sotto drops only the non-completed stage receipts so
**Resume preparation** replays the stages that passed and retries the rest.
Changed inputs require fresh work. An unresolved model call prevents replay
until it has been reconciled or the preparation is replaced. For Claude
Code, a replaced local sign-in can invalidate saved responses. Receipt replay
expires after eight days.

Administrators and self-hosters can inspect the latest failed or unresolved
preparation per course (including rejected exercises, generator vs blind
verifier selections, reviewer findings, and logged token counts) at
`/admin/preparations` or `GET /api/v1/admin/preparation-failures`. Learner
endpoints continue to return static error text only.

The reserve applies to the local subscription model. Speech, model requests
outside the current installation, and paid overage have separate accounting.

## Review options

Before starting **Take a class** on `/learn`, open **Review options** to control
how much review work runs during class preparation:

- **Review rigor (`reviewMode`)**
  - **Thorough (critic + adjudicator)** _(default)_: runs a first reviewer
    (critic) to look for teaching or exercise defects, then a second reviewer
    (adjudicator) to double-check every stage before accepting it.
  - **Balanced (skip adjudicator if clean)**: skips the second reviewer whenever
    the first pass finds zero defects and reading answer support passes. Blind
    answer-key verification on multiple-choice questions, reading answer-support
    checks, and listening adjudication always run.
- **Review reasoning effort (`reviewEffort`)** _(Codex and Claude Code)_
  - **Same as selected model** _(default)_, **Low effort for reviews**, **Medium
    effort for reviews**, or **High effort for reviews**. Applies only to
    teaching review passes; lesson generation and blind answer-key solving keep
    the selected model's effort.

**Balanced** with **Low effort for reviews** reduces review call count and token
consumption on subscription plans while keeping blind multiple-choice
verification active. When resuming a paused or failed preparation, Sotto
restores the saved review settings for that attempt.

## Scope and context

The task captures the selected model, provider, endpoint, credential revision, course, and learner identity. Replacing a credential or changing ownership prevents later effects. It does not silently choose another provider. A request limit counts admitted parent model requests, including retries. It is not a currency limit. Audio operations have separate provider usage and are not part of that parent request count.

Grammar, reading, and contextual vocabulary candidates receive an independent review through the same captured model before publication. The blind reviewer sees the passage, questions, and options without the proposed answer key or explanations. It must find exactly one defensible answer per question, agree with the proposed key, and accept the reading language. Candidates that pass also receive a teaching review of the exact learner-visible content, including answer keys and explanations. Rejected candidates fail after bounded retries. These reviews are probabilistic and cannot guarantee accuracy.

Blind passage findings select exact excerpts from a supplied source-part table and include a concrete reason and issue code. Sotto derives quoted feedback and passage approval from those findings. The complete passage remains visible to the reviewer. Independent section and question defects still block publication. Invalid reviewer responses fail closed without a content replacement and retain bounded private protocol evidence; they do not add a review request or change the captured budget.

Teaching critics and adjudicators select canonical string-leaf source parts, including individual array entries. Sotto derives exact paths and quotes, preserves supported critic findings and combines them with independently discovered defects. Approval and feedback follow those findings. Each role can report at most three new defects, and all six combined findings remain available to repair. The existing single protocol correction and captured request limits remain unchanged.

Listening assigns the shared passage and four questions to five separate audit items in the same critic/adjudicator pair. The full passage appears once as context for every question. Private evidence preserves all scoped findings; script repair receives passage defects and quiz repair receives the original question indices. Reviewers check grammar claims against the exact clause type and constituent positions of their examples.

Grammar and vocabulary generation require a separate task context, compiled above the question before every review and publication. Vocabulary selects an input target index and three distractors; Sotto inserts the exact authoritative lemma at the selected answer position. Each target appears once. The bare cloze must still be meaningful, and independent review must establish that only one option fits the complete task. Reading output stays unchanged.

When a complete blind or teaching review rejects only some questions without
global or passage defects, the second generation attempt replaces only those
original question or target indices (preserving approved grammar, reading, or
vocabulary questions and the approved reading passage). The complete merged set
still passes through blind and keyed review; preservation does not establish
final acceptance. Malformed replacement repair retains the same index subset
and existing request bounds.

These multiple-choice sections permit two generation attempts and, when needed, one JSON repair. Each structurally valid candidate adds one blind review request. Passing that review adds one teaching review request, including for repaired output. This allows at most seven application-level model calls per section; provider transport retries can consume additional admitted requests. A section that passes both reviews on its first attempt uses three calls. Reviews use the existing request budget and fail when admission is denied; no alternate provider is selected. Allow for these requests when scheduling preparation.

Listening allows one replacement after a valid content rejection. Spoken-script
findings replace the script and quiz through the canonical script generator;
quiz-only findings preserve the script. An unchanged rejected transcript cannot
pass merely because a later reviewer overlooks its defect. Both blind solving and
paired teaching review must approve the final material before publication.
The original model, objective, vocabulary, execution authority and request budget
remain unchanged. Source teaching repair uses at most ten application model calls:
two scripts, two quizzes, two blind reviews and four critic/adjudicator requests.
Quiz-only teaching repair uses nine. Each paired review retains its existing
bounded protocol correction under the same budget. Admission denial, provider failure and
cancellation fail closed. Reference verification, provider transport and search
subrequests, and later audio usage are separate.

Reading vocabulary receives teaching review in batches of five words and allows
one extraction replacement shared by initial output-protocol and teaching rejection.
Private extraction selects inclusive word spans from the target-language
`Intl.Segmenter` passage table. The server derives exact contiguous source quotes
from original UTF16 offsets. Question or option words cannot become source quotes;
stored vocabulary and reviewer inputs keep their existing `sourceForm` strings.
Twelve words permit at most two extraction calls and six teaching reviews. These
requests use the unchanged parent budget. Protocol correction receives bounded
untrusted output and static indexed defects; it reparses and reviews a complete
replacement without trusting invalid original source forms or counts. If that
replacement fails teaching review, generation stops without a third extraction.
Teaching correction of a valid initial extraction preserves each exact source
form and its ordinal/count. Both paths preserve the reading passage and questions.
Provider errors and cancellation never trigger an extraction replacement.
A background word may have no associated question and therefore adds no
SRS evidence; the extracted word list remains nonempty. The same review request
independently checks word metadata and every proposed assessment link. Each link
requires an explicit answer to whether the question can be answered without
understanding the word, with a bounded evidence summary. The server admits a link
only when that answer is false. A denied
link cannot advance the word's SRS; its approved metadata remains background
exposure. Supported links still credit reading vocabulary. Metadata rejection
requires the existing replacement. Missing or inconsistent review decisions,
provider failures and cancellation stop generation without another attempt.

Speaking permits one complete four-phrase replacement after its teaching review
rejects a valid set. The same model and captured lesson context must produce a
replacement that passes the same review before any reference audio is generated.
This uses at most four application model requests, plus separate TTS usage.
Malformed output or verdicts, provider errors, and cancellation stop generation.
If the replacement is rejected, both actual candidates and verdicts remain private;
oversized evidence is explicitly marked as omitted.

Generation reads the course level, curriculum, saved course notes, and existing review targets through the normal learning pipeline. Notes can guide future content; scored practice determines mastery. Clearing saved notes does not delete vocabulary previously imported from them or reset practice scores. Edit those items through the existing vocabulary and learning controls.

Raw source URLs and topics live in the scoped job payload so existing erasure rules cover them. The preparation record stores their fingerprint. The activity feed exposes model selection, admission counts, and lifecycle events without prompts, credentials, or raw learner content. The shared journal retains at most 128 recent events and marks gaps explicitly.

## Cancellation and recovery

Cancellation revokes the preparation grant. Queued work cannot begin new model requests, and linked audio jobs cannot make further provider requests or publish results under revoked authority. Work already sent to a remote provider may still incur charges. Sotto waits for local execution cleanup before treating cancellation as settled.

Class preparations recorded as `FAILED` retain that outcome after cleanup.
Known generation failures with unfinished audio cleanup temporarily remain
`UNRESOLVED` and retain their private diagnostic. For an existing class repair or
regeneration, authenticated progress and activity reads reconcile the known
failure through canonical cleanup. They return `FAILED` after the owned parent
execution and linked audio receipts settle. Reads preserve active or unconfirmed
cleanup and do not dispatch generation. This reconciliation runs when the task
is read, rather than through an unattended background job. Interrupted requests
still require explicit recovery and acknowledgement.
Completing cleanup does not mean the learner cancelled the task. A new class attempt is admitted only after
the execution and descendant audio receipts confirm that cleanup settled.
Practice failures report unsuccessful generation without assuming the provider
settings caused it. Reviewer feedback and generated content remain private.

Interrupted requests can have an unknown remote outcome. Sotto records that state and does not repeat the request automatically. **Check cleanup and recover** requires acknowledging possible provider charges and verifies the canonical execution and child-job receipts. The acknowledgement cannot override active work or unconfirmed cleanup. A completed class is retained when its remaining background work is cancelled.

If an isolated container cannot be removed, an operator must reconcile its recorded identity against the same Docker daemon. Follow the recovery procedure in [isolated agents](isolated-agents.md). Provider-outcome acknowledgement, container cleanup, and job-journal settlement are separate checks.

## API

- `POST /api/v1/courses/:courseId/next-class` durably admits immediate work. `Prefer: respond-async` returns 202 with the operation ID. Existing synchronous callers may wait for the worker result, with a 202 response if the wait window expires.
- For a local subscription, optionally send `subscriptionReservePercent` from 1 through 99 in the next-class body. Optionally send `reviewMode` (`"thorough"` default, or `"balanced"` to skip the second-pass adjudicator on batches where the critic reports zero findings and reading answer support passes while keeping blind answer-key verification and listening adjudication always active) and `reviewEffort` (`"low"`, `"medium"`, or `"high"` for Codex and Claude Code teaching reviews, keeping generation and blind answer-key solving at the selected model's effort). When generation progress returns `canResume: true`, send its `operationId` as `resumeOperationId` in a new next-class request. Sotto restores the previous source, reserve, and review settings.
- `POST /api/v1/courses/:courseId/preparation` schedules one task. Supply `availableAt` as an ISO timestamp, `timeZone`, `maxProviderRequests` from 1 through 256, and `deferAudio: true`.
- `GET /api/v1/courses/:courseId/generation` returns progress even before a class exists. `DELETE` requests cancellation.
- `GET /api/v1/courses/:courseId/preparation` returns sanitized activity. `after` and `limit` page through retained events.
- `PATCH /api/v1/courses/:courseId/preparation` with `acknowledgeUnknownOutcome: true` checks cleanup and recovers a cancelled or interrupted task when safe.

To replace a generated class that has no learner work, request `GET /api/v1/classes/:classId?pristineSnapshot=1`, then send its opaque `pristineSnapshot` and the current `expectedAttempt` to the existing class POST route with `scope: "class"`. Successful durable admission returns 202 with the operation and course IDs. It rejects stale snapshots or attempts, learner work, or unsettled linked execution with 409. Admission checks ownership and the snapshot in a serializable transaction; the worker rechecks the captured state before rebuilding pristine sections. It does not delete submissions. Existing explicit regeneration without this guard retains its existing behavior.

All endpoints require the current learner's authority. Preparation uses the existing SQL state, durable outbox, worker execution journal, and Redis queue. Apply the class preparation agent-call migration before deploying the web application and workers together. Next-class callers still receive the existing 200/201 result when generation finishes within the wait window. Class regeneration and newly admitted practice return 202 and require polling their saved operation or session. Native clients do not yet expose the new scheduling, activity, or recovery controls. The TUI treats a next-class 202 after the wait window as an unsuccessful request even though preparation continues. Inspect the saved task in the web UI.

## Measuring subscription usage

### German A2 teaching benchmark

See the [benchmark README](../apps/web/tests/lib/classes/preparation/benchmark/README.md) for setup, model IDs, and scoring instructions.

The `de-a2-teaching-v1` dataset uses two shipped German lessons for English speakers. The review criteria stay outside the model prompt. They use CEFR A2 travel and directions descriptors and German grammar references from the Leibniz Institute for the German Language. The case criteria are original Sotto text. [CEFR descriptors](https://www.coe.int/en/web/common-european-framework-reference-languages/cefr-descriptors-search) · [German sentence types](https://grammis.ids-mannheim.de/progr%40mm/6861) · [Indirect questions](https://grammis.ids-mannheim.de/systematische-grammatik/2019) · [Two-way prepositions](https://grammis.ids-mannheim.de/progr%40mm/6858)

The current `de-a2-teaching-v2` uses the same lessons and adds a Directions reference check for route versus destination and the case required by each preposition. The earlier model results used v1 or the shipped lessons before the dataset was versioned. [German prepositional phrases](https://grammis.ids-mannheim.de/kontrastive-grammatik/5929)

| Case                      | What to review                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `a2-home-living`          | Describes rooms and furniture in context. Uses the dative for location with two-way prepositions and keeps that case distinct from the construction with _es gibt_. |
| `a2-transport-directions` | Teaches routes on foot and by public transport, explains verb position in the quoted clause, and distinguishes the route and destination when teaching case.        |

Run with a disposable `sidedoor_test` PostgreSQL database with pgvector, local Redis, and an authorized CLI subscription. Set `SIDEDOOR_TEST_DATABASE_URL` and `REDIS_URL` to the disposable services. Use the full provider and model ID, including the effort when supported.

```bash
SOTTO_TEACHING_BENCHMARK_MODEL='codex:gpt-6.1-terra#effort=high' \
  npm test -- --run tests/lib/classes/preparation/benchmark/teaching.test.ts
```

The run defaults to a 30% subscription reserve. Set `SOTTO_TEACHING_BENCHMARK_CASE` to one case to limit spending. `SOTTO_TEACHING_BENCHMARK_RESERVE` overrides the reserve for that run. Each case allows six dispatches at most and uses production teaching generation, review, and up to one repair. Ordinary CI checks that the dataset matches the curriculum and skips live calls.

Save the JSON output and commit SHA. Each case records requests, available token counts, elapsed time, and account meters. The production gate must approve the teaching, then a reviewer checks the emitted lesson against every criterion. Record a model as passing this dataset after both cases pass both checks. A reserve pause or unavailable meter leaves the case untested. Record effort levels separately. Bump the dataset version when changing cases or scoring criteria.

### Internal results

Dates are UTC. The early runs used the shipped lessons before the versioned dataset was added. An entry with a rolling model alias names the requested selection. Models and efforts absent from the table are untested for this benchmark. [Current Claude model names](https://platform.claude.com/docs/en/models/overview)

The Haiku and Sonnet directions runs used commit `f95e0be9d` and a 30% reserve. The Terra directions runs used a 15% test reserve. The figures are provider-reported token counts. Compare each model's counts within the same benchmark and settings.

| Tested     | Requested model                               | Run                                            | Result                                                                                            | Requests | Reported input / output tokens |
| ---------- | --------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------: | -----------------------------: |
| 2026-12-06 | `codex:gpt-6-luna`                            | Full class, home                               | Completed                                                                                         |       28 |               689,745 / 10,556 |
| 2026-12-06 | `codex:gpt-6-luna`                            | Full class, directions                         | Teaching rejected                                                                                 |       13 |                319,485 / 4,114 |
| 2026-12-06 | `codex:gpt-6.1-terra#effort=medium`           | Teaching, directions                           | Draft and repair rejected                                                                         |        6 |                161,803 / 2,821 |
| 2026-12-06 | `codex:gpt-6.1-terra#effort=high`             | Teaching, directions                           | Production gate passed after repair. Guided practice covered walking only.                        |        6 |                162,898 / 2,834 |
| 2026-12-06 | `claude-code:claude-haiku-5-5#effort=medium`  | Teaching, directions                           | Adjudicator response failed validation                                                            |        4 |                53,043 / 27,370 |
| 2026-12-06 | `claude-code:claude-sonnet-5-5#effort=medium` | Teaching, directions                           | Production gate passed on the first draft. Guided practice covered walking only.                  |        3 |                 31,842 / 5,217 |
| 2026-12-06 | `codex:gpt-6.1-terra#effort=high`             | Teaching, directions, two-mode practice prompt | Both modes appeared in practice. Review rejected the draft and repair on other teaching criteria. |        6 |                162,681 / 3,105 |
| 2026-12-06 | `claude-code:claude-sonnet-5-5#effort=medium` | Full class, home, two-mode practice prompt     | Usage meter became unavailable during preparation                                                 |        3 |                 23,328 / 3,058 |
| 2026-12-06 | `claude-code:opus#effort=medium`              | Live admission                                 | Usage meter unavailable                                                                           |        0 |                          0 / 0 |
| 2026-12-06 | `claude-code:fable#effort=high`               | Live admission                                 | Usage meter unavailable                                                                           |        0 |                          0 / 0 |

On 2026-12-06 UTC, a local run on `f0c36ea8d` plus the question-index, translation hint, and plain JSON changes used a 48-call cap per class with the reserve disabled for this test. Sonnet 5.5 medium completed home and living in 38 calls with 321,141 reported input and 37,728 output tokens. Directions stopped at reading review after 29 calls with 267,158 input and 37,330 output tokens. The baseline rejected the same model ID, so these measurements do not establish savings per completed class.

On 2026-12-07 UTC, Haiku 5.5 medium ran both v2 teaching cases with the 30% reserve. Home and living was rejected after its repair removed a worked use of a target preposition. Directions reached the six-call cap without production approval.

| A2 teaching case                    | Result                      | Calls | Reported input / output tokens |
| ----------------------------------- | --------------------------- | ----: | -----------------------------: |
| Home and living                     | Draft and repair rejected   |     6 |                65,167 / 51,232 |
| Transport and asking for directions | Request cap before approval |     6 |                62,066 / 32,716 |

### Full-class benchmark

On 2026-12-06 UTC, Sonnet 5.5 medium completed both A2 classes consecutively on `e9deabff7` with the reviewed writing, vocabulary-review and separable-command prompt changes. This disposable run kept speech off, used a 48-call cap per class, and disabled the subscription reserve for the benchmark only.

| A2 class                            | Result                   | Calls | Reported input / output tokens |
| ----------------------------------- | ------------------------ | ----: | -----------------------------: |
| Home and living                     | Completed in 179 seconds |    28 |               253,027 / 33,293 |
| Transport and asking for directions | Completed in 260 seconds |    30 |               302,914 / 47,253 |

Both classes passed production review. In the generated directions lesson, the phrase _über den Platz_ correctly used accusative, but the explanation called it a destination even though it described the route across the square. The baseline at `1bf304e31` rejected the exact Sonnet 5.5 model ID. A control with the updated CLI transport and the original prompts stopped at grammar and reading review after 16 calls. Neither baseline produced a completed class for a token comparison.

On 2026-12-07 UTC the updated Directions teaching passed production review and the v2 reference check in three calls, with 33,909 input and 5,697 output tokens. That day's first full-class attempt stopped in Home and living grammar review after 35 calls. Review found a quiz clue that gave away the construction the learner was asked to choose.

Two further capped Sonnet runs passed Home and living grammar and writing, then stopped in reading. The first used 26 calls, with 307,821 input and 46,117 output tokens. The next used 18 calls, with 202,368 input and 25,034 output tokens. The reading critic's original response and correction both failed schema validation in the second run. Neither run reached Directions.

A replay of a previously rejected reading batch passed with the updated citation instructions. The critic and adjudicator used two Sonnet calls, with 33,498 input and 9,073 output tokens.

On 2026-12-07 UTC, Sonnet 5.5 medium completed both classes with the updated grammar and reading prompts. Both classes passed production review and the v2 teaching criteria. Directions covered routes on foot and by bus, explained verb-first order in yes/no questions, and distinguished route phrases from the destination. Home and living distinguished the cases in the location phrase and after _es gibt_. Its article summary could state explicitly that it covers singular forms.

| A2 class                            | Time   | CLI calls | Reported input / output tokens |
| ----------------------------------- | ------ | --------: | -----------------------------: |
| Home and living                     | 2m 58s |        28 |               251,532 / 30,654 |
| Transport and asking for directions | 4m 39s |        38 |               381,459 / 52,415 |

Speech was disabled and the benchmark used its no-reserve setting with 48 calls available per class. All 66 calls reported input and output tokens. The account displayed 5% weekly usage and 6% Fable weekly usage before and after each class, at the provider's displayed precision.

The opt-in benchmark runs the class worker on two consecutive lessons from Sotto’s German curriculum with speech disabled. Use a disposable `sidedoor_test` PostgreSQL database with pgvector, disposable Redis, and an authorized local CLI subscription. Set `SIDEDOOR_TEST_DATABASE_URL` and `REDIS_URL` to those test services.

```bash
SOTTO_SUBSCRIPTION_BENCHMARK_MODEL='claude-code:claude-sonnet-5-5#effort=medium' \
SOTTO_SUBSCRIPTION_BENCHMARK_LEVEL=A2 \
  npm test -- --run tests/lib/classes/preparation/subscription-benchmark.test.ts
```

The test defaults to A1 and leaves a 30% reserve. For an authorized no-reserve comparison, set `SOTTO_SUBSCRIPTION_BENCHMARK_RESERVE=0` on the test command. Both settings cap Sotto at 48 CLI invocations per class. The output includes completion, elapsed time, CLI calls, the number of token reports, and the provider's reported totals. A missing total appears as `null`. Use the count of reports to check coverage before comparing totals. Account percentages use the provider's displayed precision and can include activity from other clients.

For a revision comparison, record the UTC date, commit, CLI version, full model ID and effort, level, and reserve setting for each run. Compare the same completed lesson at both revisions with matching token coverage. Report input and output separately, and keep failed or paused attempts in the results so the completion rate is visible. A run that stops before the second lesson leaves that lesson untested.

The pinned Sidedoor dependency includes the delegation, broker, and isolated-runner exports used by this feature. Its exact version is recorded in `apps/web/package.json` and `package-lock.json`.

With the reserve enabled, the runner checks for a fresh reading up to 12 times at five-second intervals after a resumable stop. It resumes from the saved operation while the account meets its reserve and the test still has calls available.
