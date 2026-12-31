# User Flows - Sotto

**Date:** 2026-12-31

**Summary:** End-to-end learner and operator flows for starting a self-hosted Sotto instance, creating a course, taking classes, using iPad workbooks, connecting devices, and maintaining the private learning stack.

---

## Flow Map

| Goal                           | Start Here                                                 | Main Surface                                                  | Output                                                                                   |
| ------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Run Sotto without cloning      | One-command installer                                      | Desktop browser at `http://localhost:3000` or your server URL | Running web app, workers, Postgres, Redis, and local storage                             |
| Run Sotto from source          | `npm run setup` then `npm run dev`                         | Local development server                                      | Local OSS stack with `.env.local`                                                        |
| Deploy to a VPS                | [03-self-host-deployment.md](./03-self-host-deployment.md) | Your domain through Caddy                                     | Production self-hosted instance                                                          |
| Create the first course        | `/welcome` or `/learn/placement`                           | Placement wizard                                              | `Course` plus `PlacementResult`                                                          |
| Start normal class progression | `/learn` -> `Take a class`                                 | `/learn/class/[classId]`                                      | Mastery-gated `CourseClass`                                                              |
| Build a class from a source    | `/learn` -> `Class about...`                               | Link/topic entry on the course card                           | CEFR-leveled sourced class                                                               |
| Study on iPad                  | Class hub/history -> `iPad workbook`                       | `/classes/[classId]/worksheet`                                | Printable/annotatable workbook with web deep links                                       |
| Sharpen one skill              | `/learn/practice`                                          | Practice panel                                                | Ungated practice session and SRS updates                                                 |
| Learn and review words         | **Words** or a course's **Vocabulary** link                | `/learn/vocabulary`                                           | Flashcards, recall checks, and a searchable dictionary                                   |
| Track level requirements       | Course card -> `Learning map`                              | `/learn/map?course=...`                                       | Separate Situations and Grammar trees, exact missing objectives and explicit advancement |
| Revisit an uploaded class      | Course notes -> analyze materials -> learning map          | Classes from your materials                                   | Saved source focuses and repeated focused practice                                       |
| Rehearse before live speaking  | `/learn/practice` or `/learn/live`                         | Practice runner or live conversation                          | Private attempts and follow-up vocabulary                                                |
| Review memory                  | `/memory`                                                  | Cytoscape graph                                               | Course-scoped vocab/grammar SRS view                                                     |
| Take a mock exam               | `/learn/exams?course=...`                                  | Exam runner                                                   | Self-assessment score and feedback                                                       |
| Pair clients and devices       | `/settings/devices`                                        | QR pairing/API keys                                           | `sk_sotto_` key for TUI, agents, scripts, or app clients                                 |
| Plan teacher-run practice      | `/profiles`                                                | Student profile picker                                        | Isolated student profiles today; homework mode planned                                   |

### End-to-end learner journey

```mermaid
flowchart TD
    start["Start self-hosted Sotto"] --> config["Choose explicit providers<br/>AI, TTS, STT, storage"]
    config --> welcome["Open /welcome<br/>or /learn/placement"]
    welcome --> placement{"Placement path"}
    placement -->|Quiz| quiz["Adaptive CEFR questions"]
    placement -->|Materials| notes["Paste or upload notes<br/>deduce level"]
    placement -->|Manual| manual["Choose known CEFR level"]
    quiz --> course["Course + PlacementResult"]
    notes --> course
    manual --> course
    course --> learn["/learn course card"]
    learn --> class["Mastery-gated class"]
    class --> submit{"Submit class"}
    submit -->|Pass| advance["Next class adapts"]
    submit -->|Fail| regen["Regenerate failed sections"]
    regen --> class
    advance --> learn
    class --> workbook["iPad workbook PDF"]
    class --> memory["Memory graph + SRS"]
    memory --> practice["Ungated practice"]
    practice --> memory
```

## 1. Start the Stack

### One-command self-host

Use this path for a learner who wants Sotto running quickly on their own machine:

```bash
curl -fsSL https://sotto.fm/install.sh | bash
```

The installer should:

1. Pull the self-hosted compose bundle into `~/.sotto`.
2. Ask how Sotto should reach AI, TTS, and STT providers.
3. Write the selected configuration.
4. Start the containers.
5. Open the web app at `http://localhost:3000`.

Manage the local stack from `~/.sotto`:

```bash
docker compose logs -f
docker compose down
docker compose up -d
```

### Desktop launcher

Use Sotto Host when the learner should not touch a terminal:

1. Install the desktop app from `sotto.fm/download`.
2. Open Sotto Host.
3. Click `Start`.
4. Wait for the health check.
5. Use the browser window it opens.

The desktop app still runs the learner's own local stack. It is a launcher, not a hosted account.

### From source

Use this path for contributors and local OSS development:

```bash
git clone https://github.com/affromero/Sotto.git
cd Sotto
npm run setup
npm run dev
```

Then open `http://localhost:3000`.

`npm run setup` installs dependencies, starts Postgres and Redis, creates `.env.local` from `.env.oss.example`, generates local secrets, applies the Prisma migrations, generates the Prisma client, and keeps storage local by default.

### VPS production

Use a single Linux VPS for the default public self-hosted install:

1. Provision Ubuntu 24.04 or equivalent.
2. Point a domain to the server.
3. Create `~/sotto/.env.production`.
4. Configure explicit providers and storage.
5. Run:

```bash
cd ~/sotto
SOTTO_ENV_FILE=~/sotto/.env.production bash scripts/deploy.sh
```

Detailed steps live in [02-hosting-infrastructure.md](./02-hosting-infrastructure.md) and [03-self-host-deployment.md](./03-self-host-deployment.md).

## 2. Configure Providers

Sotto requires an explicit saved provider for each capability.

| Capability        | Required For                                                              | Saved selection examples                          |
| ----------------- | ------------------------------------------------------------------------- | ------------------------------------------------- |
| Learning AI       | Placement, class generation, writing grading, practice, memory extraction | OpenAI, Anthropic, Claude Code, Codex, or Local   |
| TTS               | Listening audio, reference pronunciation, spoken feedback                 | OpenAI, Gemini, Qwen, ElevenLabs, Kokoro or Local |
| STT               | Speaking recordings and pronunciation feedback                            | OpenAI, Gemini Transcribe, ElevenLabs or Local    |
| Storage           | Audio, recordings, workbooks, media exports                               | Local filesystem, S3, or R2                       |
| Live conversation | `/learn/live` only                                                        | Google credential with Gemini Live access         |

You can use one OpenAI credential for AI, TTS and STT. You can also choose
Claude Code or Codex for AI and save separate speech providers. CLI model
options come from saved setup selections and local CLI discovery.

On the Voice step, select **Gemini** for spoken examples or **Gemini
Transcribe** for recordings. Both share one Google AI Studio key, including
any key you entered for Live. For adjustable speed, select **Qwen** and
enter a Singapore Model Studio key. The language badge shows whether the
provider supports your course.

In **Settings > Speech models**, choose an available cloud speech provider
and a model, then select **Save Speech Models**. The selection applies to
new audio for your profile. Qwen offers slower, regular and faster speech.
The installation determines which transcription provider you can use.
See [speech setup and supported languages](./05-provider-extension-guide.md#gemini-and-qwen-speech).

Fully local path:

```bash
docker compose --profile local up -d
docker exec sotto-ollama ollama pull qwen3
```

In `/welcome`, save Local AI at `http://localhost:11434/v1`, Local STT at `http://localhost:8001/v1`, and Kokoro at `http://localhost:8000`.

Provider-extension details live in [05-provider-extension-guide.md](./05-provider-extension-guide.md).

### Provider readiness flow

```mermaid
flowchart LR
    request["Learning request"] --> need{"Required capability"}
    need -->|Placement, class, practice, writing| ai["Learning AI resolver"]
    need -->|Listening or pronunciation audio| tts["TTS resolver"]
    need -->|Speaking recording| stt["STT resolver"]
    ai --> aiChoice{"Configured AI provider?"}
    tts --> ttsChoice{"Configured TTS provider?"}
    stt --> sttChoice{"Configured STT provider?"}
    aiChoice -->|yes| aiClient["Concrete provider or local agent"]
    ttsChoice -->|yes| ttsClient["Concrete TTS client"]
    sttChoice -->|yes| sttClient["Concrete STT client"]
    aiChoice -->|no| setup["Typed setup error<br/>missing capability + action"]
    ttsChoice -->|no| setup
    sttChoice -->|no| setup
    aiClient --> run["Run workflow"]
    ttsClient --> run
    sttClient --> run
```

## Partner games

Open Play without creating a course or configuring AI. Each player chooses their
own language direction and level. Mixed play has six short rounds: hidden card
predictions, word clues and guesses, then secret missions with a surprise twist.
Missions share six messages; open questions are an explicit alternative to cards.
Use hints, skip a round or choose a two-round game when you want something shorter.

The host stays inside the waiting game and shares its code, link or QR. An
installed app opens the invitation through its Open in Sotto button. Otherwise,
the invitation page offers configured native downloads and home-screen web
installation. Keep the link or code and reopen it after installing. Installation
alone never creates a profile or grants access to a game.

Existing learners request entry with their own profile. A new learner explicitly
consents to a persistent profile on the named server. Only the server owner can
approve creating it. The game host separately accepts the player while present
in that waiting game. When the host is also the owner, one visible action can
create the profile and admit the player. An absent host cannot admit anyone.

The players share their game messages, clues and revealed answers. Secret picks,
targets and mission objectives remain hidden until the relevant reveal. Courses,
progress and vocabulary memories stay private. Save visible words or sentences
to your own phrase notebook; Add to study explicitly sends selected language to
an existing matching course. Game points never claim vocabulary mastery or
change review scheduling. Both players discover the same host-created rematch.

Keep a failed join or uncertain action available for recovery. Retry uses its
original request, profile and server. A retained profile delivery stays on the
device until it is verified and acknowledged or explicitly discarded. Switching
profiles clears the previous learner's game and notebook views.

## 3. First Course Happy Path

### New learner

1. Open the running app.
2. Complete `/welcome`.
3. Choose native language, target language, course context, and provider settings. In the context review, optionally choose what makes vocabulary difficult: remembering meanings, finding words, or recognizing spoken words.
4. Complete placement.
5. Land on `/learn` with the new course.

If you already finished the welcome wizard, choose **Add language** on `/learn` and select a language pair to open placement.

### Placement options

| Option           | UI Label                         | Best For                                           | Result                                                                           |
| ---------------- | -------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------- |
| Adaptive quiz    | `Take the placement test`        | New learner with no material to import             | Generates questions, submits answers, chooses the initial level for a new course |
| Materials import | `I have materials from my level` | Learner with notes, lessons, writing, or files     | Deduces level, offers `Start here` or `Verify with a few questions`              |
| Manual level     | `I already know my level`        | Fast start when the learner knows their CEFR level | Creates the course at the chosen level                                           |

Placement chooses a new course's starting level. An existing course keeps its level and placement provenance. Further advancement uses the learning map's requirements.

### Course context

On `/learn`, open **Materials, settings and class history** on a course,
then choose **Course notes**. Paste goals, classroom notes, official course
material or interests. Each course uses its own notes for placement, class
generation, practice and vocabulary extraction.

Original PDF uploads remain downloadable separately from editable notes. Placement
and class authors receive the original document, including page layout and
handwriting. Native PDF APIs receive the file; other selected vision providers
receive every numbered page as an image. Visual input supports up to 100 pages
and 20 MiB of page images, and uploads accept up to 50 MiB in total. Unsupported
input fails explicitly. Provider and remote-agent request limits can require
smaller PDFs. Embedded text can supply vocabulary indexing, while blind
reviews retain their restricted inputs. A document-based level estimates the
material's difficulty; workbook answers alone do not establish learner mastery.
Visual conversion admits one active and one waiting request per process. If it
is busy, retry after the current documents finish.

Codex PDF page requests use HTTP and require Codex CLI 0.160.0 or newer on the
local, bridge, or SSH execution host. Older CLI versions fail explicitly.

### Course creation sequence

```mermaid
sequenceDiagram
    participant L as Learner
    participant W as Web app
    participant P as Placement API
    participant DB as Postgres
    participant M as Memory graph

    L->>W: Open /welcome or /learn/placement
    W->>L: Choose quiz, materials, or manual level
    alt Adaptive quiz
        W->>P: POST /api/v1/placement/generate
        P-->>W: Retained placement session
        W->>P: GET /api/v1/placement?placementSessionId={sessionId}
        P-->>W: Exact questions and question digest
        L->>W: Submit answers
        W->>P: POST /api/v1/placement
    else Materials path
        L->>W: Paste or upload materials
        W->>P: Reserve and send checksum-verified material parts
        W->>P: POST /api/v1/placement/from-notes with retained material IDs
        P-->>W: Retained source-analysis ID
        W->>P: GET /api/v1/material-analyses/{analysisId}
        P-->>W: Coverage and supported level estimate
        L->>W: Start here or verify
        W->>P: POST /api/v1/placement/from-notes/confirm
    else Manual path
        L->>W: Pick CEFR level
        W->>P: Create course at level
    end
    P->>DB: Upsert Course + PlacementResult
    P->>M: Seed notes and vocabulary when available
    P-->>W: Course ready
    W-->>L: Redirect to /learn
```

### Vocabulary practice

On the web, choose **Review** beside **Vocabulary** on your course to start
the next due set. If you have several courses, open the course title to jump
to another one. To browse your dictionary, open **Words** and choose a
course, or use **Vocabulary** on the course itself. On iPhone or iPad,
open the course, tap **Vocabulary**, then use **Dictionary** to jump to
your words.

If the dictionary is empty, add course materials or choose **Prepare new words**.
Words saved without a meaning stay in your dictionary. Choose **Add meaning**
on the entry to make it available for practice. If all entries need meanings,
you can also prepare a new set. Saving a meaning never asks a model for words.

1. Start with **Review due** when it appears. Try up to eight words from memory. Type the meaning, write the word from its meaning, or listen and type the meaning. Check your answer to see the correction. **I can’t recall it** records a miss and shows the answer.
2. Choose **Swipe words** to meet new words. Think of the meaning first. Swipe left to reveal it and mark the word as still learning. Swipe right if you know it. You can also use the buttons or, on the web, the arrow keys when the card has focus.
3. Use **Recall** during a swipe session to try the last eight words you marked as still learning. **Try spelling** reverses the prompt. A missed word can return once after another card. These extra attempts leave the first result and review date intact.
4. Choose **Save and leave** on the web or **Close** on iPhone or iPad to pause. Use the resume button to reopen the latest unfinished set for this course. **Course notes only** keeps practice and the resume link within that scope.

Turn on **Pause swiping after this set** on the web or **Pause after this
set** on iPhone and iPad to finish the current set and see results
without opening another set or asking your model for words. The switch
resets when you leave the session or start another set. If you reopen a set
with a saved swipe awaiting confirmation, the switch starts on. You can
retry the swipe and see results before deciding whether to get more words.

If you reveal the last meaning, choose **See results** to pause and practice
missed words, or **Next word** to keep swiping. Sotto uses any remaining
dictionary words first. Continuing past the last new word automatically
asks your configured model for more. The request
includes the language pair, course level and up to 200 recent words to avoid
duplicates. A second request checks the proposed set. Provider fees may apply.
Review generated meanings in the dictionary and edit them as needed.

Choose **Swipe saved words** to keep going while new words are pending or
unavailable. Familiar words cycle without moving their review dates. New words
from an import or your model take priority in the next set. Finishing a saved
set, opening a completed set on another device or checking the status of a
request won’t start a new model request. Choose **Prepare new words** when
you want another set. If preparation failed and the server allows a retry,
**Try again for new words** requests another attempt. If you marked every
card as known, **Type meanings for this set** lets you check your recall
without another model request.

If the server is unreachable between sets, you can repeat the last set.
Fresh words require a working provider or new course material.

To study specific words, select up to 24 in the dictionary and choose
**Practice selection**. **Custom practice** lets you change the exercise or
limit the set to your notes and uploads. A word selection or a notes-only
session ends with your chosen words. In these sets, a first flashcard rating
schedules a review for a new word. Rating a word you’ve already reviewed
keeps its next review date. Set your preferred exercise in the vocabulary
support options. Listening requires local speech.

The delayed result counts first answers at least 24 hours after the previous
recorded review, among the last 100 typed and listening checks. It excludes
flashcard ratings and extra practice. You may still have seen a word between
reviews. The result describes how you did on those checks.

![Mobile learner swiping through a set and recalling a missed word](assets/vocabulary-study/swipe-and-recall.gif)

## 4. Normal Class Flow

Start from `/learn`.

1. Pick the course card.
2. Click `Take a class`.
3. Wait while Sotto composes the class.
4. Enter `/learn/class/[classId]`.
5. Begin or resume the class.
6. Complete each generated section.
7. Submit the class.
8. If passed, continue classes within the current band. Open the learning map
   to complete the band when all pinned requirements are met.
9. If failed, regenerate the failed sections and try again.

The class runner handles grammar, reading, listening, speaking, and writing sections when the generated class includes them. The web class is the source of truth for audio playback, microphone recording, writing submission, grading, regeneration, and progress.

If a grammar, reading, or listening quiz falls below its section's mastery threshold, choose `Practise with new questions`. Sotto prepares fresh questions about the missed concepts and opens the replacement activity. Listening retries include new audio. The course, other activities, saved answers, and writing drafts remain available. Continue unlocks after the new exercise meets its threshold.

If preparation fails, the runner keeps the original activity and shows the failure. An uncertain provider outcome requires recovery through the course's preparation controls before another generation request can proceed.

Only one active gated class should exist for a course. If a learner tries to start another class while one is active, Sotto sends them back to the active class.

### Class lifecycle

```mermaid
stateDiagram-v2
    [*] --> NoActiveClass
    NoActiveClass --> Generating: Take a class
    Generating --> Available: workers finish
    Available --> InProgress: Begin the class
    InProgress --> RetryingSection: quiz below threshold
    RetryingSection --> InProgress: fresh activity ready or original restored
    InProgress --> Submitted: Submit answers
    Submitted --> Passed: score meets threshold
    Submitted --> Failed: score below threshold
    Passed --> NoActiveClass: next class unlocked
    Failed --> Regenerating: regenerate failed sections
    Regenerating --> Available: fresh attempt ready
    NoActiveClass --> SourcedGenerating: Class about link or topic
    SourcedGenerating --> Available: extraction + leveling finish
```

### Learning map and level review

An A2 placement opens A2 requirements. Every precise objective begins as
unassessed until eligible practice or class results provide evidence. The map
has independent Situations and Grammar branches. You can practise ordering food
without choosing a grammar topic, practise a grammatical structure by itself,
or combine both in one class.

![Learning map with a precise objective on a 375px screen](assets/learning-map/after-375.png)

Expand a group to see its objectives, examples and skill criteria. The current
level lists everything still required before the next band. An objective can
be confident and due for review at the same time. Open assessment history to
see the observations behind its status.

If oral skills were exempt when the level opened, enabling speech later allows
optional listening and speaking practice. Select an objective and choose
Check available practice formats. Optional assessment results appear in its
details; the captured completion requirements and earned levels stay saved.

Search titles, examples or grammar aliases, then filter by branch, requirement,
evidence, skill or review due date. These filters keep each objective's ancestor
path visible and distinguish shown objectives from whole-level progress.
Objective links and these filters survive reloads.

Select a lower level to refresh it at that difficulty. Your current level and
unfinished class stay saved. Higher levels can be previewed. Choose objectives
or a broader group to generate a focused class; generating another class later
creates another practice opportunity. A class score alone does not bypass
missing level requirements. When the map shows readiness, explicitly advance
one band. C2 completion retains C2 and remains available for review.

### Uploaded materials and saved source classes

In Course notes, choose original files and upload them. Originals are separate
from editable notes. A lost connection retains verified progress. To resume in
the browser, select the same files in the same order; saved checksums verify
the remaining transfer. Before course creation, Open saved analysis retrieves
an admitted analysis without asking for the original files again.

Processing shows every page's extraction and recognition state. Scans and
handwriting require explicit visual recognition using the configured model.
Review the coverage before accepting a partial level estimate. Material
content indicates teaching exposure and never grants mastery automatically.

Analyze selected course materials, then open Classes from your materials in
the learning map. Each saved focus has source citations and coverage. Preview
it alone or add precise canonical objectives, then choose an available practice
format. Source-only practice gives private feedback. Explicitly selected
objectives require their own eligible assessments for progress.

To keep a practice series together, name the original files in order,
for example `City trips #1 · Buying a ticket.txt` and
`City trips #2 · At the station.pdf`. Analyze each file separately and
start full practice from its focus. Open **Practice · City trips** on the
course card to resume a lesson or review its result. Each number opens
the latest available attempt.

Selecting a source class marks its exact mapped objectives in the tree and
offers a filter for them. These marks describe the selected class only and
clear when the source, level or course changes or the page reloads. PDF citations
open the retained original at the cited page in a supporting browser. Other
source files remain available to download. Languages awaiting a published tree
can still open and practise their saved source classes.

Stop waiting leaves background work admitted. Cancel source analysis stops
future chunks; an already admitted provider request may finish. If the outcome
or cleanup is unknown, the screen keeps that state visible. Optional verified
compression offers a smaller download only when every page passes comparison.
The full original remains available.

Older imports may have retained text without a verified original checksum or a
page ledger. Read their text explicitly from Course notes. For new page processing,
download the retained original if available, then upload it through Upload
originals as a new material. Keep the older material and its existing source
links. If no original is available, obtain the source file before re-uploading;
the retained text cannot recreate missing pages or prove original file integrity.

## 5. Sourced Class Flow

Use this when the learner wants a class about a real source or current interest.

1. Open `/learn`.
2. Expand `Class about...` on the course card.
3. Paste an article, paper, or video URL, or choose a suggested topic chip.
4. Sotto extracts readable content, levels it to the learner's CEFR level, and builds the class.
5. The class opens in `/learn/class/[classId]`.
6. The class sources panel shows numbered references and verification status.

Failure states:

| Symptom                                               | Meaning                                      | Next Step                                    |
| ----------------------------------------------------- | -------------------------------------------- | -------------------------------------------- |
| `Finish the current class before starting a new one.` | The course already has an active class       | Resume or submit the active class first      |
| Link cannot be read or leveled                        | The source did not expose enough usable text | Paste a different URL or use a topic instead |
| Generic network error                                 | Browser/server connectivity failed           | Retry after the server is reachable          |

## 6. iPad Workbook Flow

The native iPad workbook integrates Pencil homework with the class. The browser worksheet provides a printable PDF with links back to browser exercises.

### Native class homework

1. Select a course in the iPad app and tap `Workbook`, or open a class and tap `Workbook` in its toolbar.
2. Write on the exercise paper. Circle choices, annotate the source sentence, or cross out and insert words to construct your answer.
3. Tap `Read my marks`. This sends an image of the printed exercise and your ink to your server and its selected AI provider.
4. Check the interpretation, including any unclear marks. Edit the text or selected choice, then tap `Use reviewed answer`.
5. Use the listening player and speaking recorder in the same workbook.
6. Tap `Submit` at the bottom or in the toolbar. The existing class graders return feedback and determine completion.

Ink is saved locally, scoped to the server, learner, class attempt, and exercise content. Reviewed answers use the existing class progress store. New ink needs review before submission, including after reopening the class in its normal view. The native class workbook works without a generated PDF. `PDF notes` opens the separate annotation and export surface when a PDF is available.

Interpretation runs through the `pencil-homework` queue. Results stay private to the learner and current class exercise. An uncertain provider outcome is retained and blocks automatic replay. The configured provider must support images; Sotto surfaces an error if it cannot process them.

### Open the browser worksheet

From an active class:

1. Open `/learn/class/[classId]`.
2. On the class hub, click `iPad workbook`.

From course history:

1. Open `/learn`.
2. Find the course.
3. Open class history.
4. Click `Workbook`, `Touch workbook`, `iPad workbook`, or `Pencil workbook`.

Those labels all open:

```text
/classes/[classId]/worksheet
```

The label changes based on the device. iPad-like devices see `iPad workbook`; pen input can relabel it as `Pencil workbook`.

### Save or annotate

1. Open the workbook page on the iPad.
2. Tap `Save as PDF`.
3. Use the browser print/share sheet.
4. Save the PDF to Files or open it in GoodNotes, Notability, or another annotation app.
5. Use the workbook for reading, handwriting, speaking prep, and writing drafts.
6. Return to the web class for audio, recording, grading, and final answers.

The workbook includes class metadata, section content, answer space, speaking prompts, writing prompts, and QR/deep links back into the web class. The web class remains authoritative for progress and scoring.

### Script/API path

Clients can fetch the workbook contract and current generated PDF URL:

```http
GET /api/v1/classes/{classId}/worksheet
```

Clients can enqueue server-side PDF generation:

```http
POST /api/v1/classes/{classId}/worksheet
```

The POST returns `202` while the `worksheet-pdf` worker renders and uploads the PDF. If Chromium is unavailable, the print-optimized workbook page still works through browser print.

### Web class and iPad workbook handoff

```mermaid
flowchart LR
    subgraph web["Web / PWA class"]
        hub["Class hub"] --> sections["Grammar, reading, listening,<br/>speaking, writing"]
        sections --> grading["Audio, mic recording,<br/>writing grading, submission"]
        grading --> progress["Progress and mastery gate"]
    end

    subgraph ipad["iPad workbook"]
        worksheet["/classes/[classId]/worksheet"] --> pdf["Save as PDF"]
        pdf --> notes["GoodNotes-style annotation<br/>reading, writing, speaking prep"]
    end

    hub -->|Open iPad workbook| worksheet
    notes -->|QR or deep link| sections
    progress --> memory["Memory graph + SRS"]
```

## 7. iPad, Phone, and PWA Flow

Use `/settings/devices` to get another device onto the same self-hosted stack.

1. Open `/settings/devices` on the host browser.
2. In `Open this server`, scan or copy the server URL for the other device.
3. If the device is away from the local network, use the guided private tunnel or a real domain with Caddy/TLS.
4. Open the server URL from Safari, Chrome, or the Sotto app.
5. For browser/PWA use, add the site to the home screen if desired.
6. For app, TUI, agent, or script clients, generate a one-time pairing code and scan/copy it from the client.

Browser/PWA access uses the web app against the learner's server. API-style clients use the `sk_sotto_` key minted by pairing or by the owner API key manager.

For iPad class work:

1. Use the PWA/web app for `/learn`, class audio, speaking, and grading.
2. Use the workbook PDF for Pencil annotation.
3. Follow QR/deep links from the workbook back to the exact web class when it is time to submit.

Microphone flows work best from HTTPS. A local `localhost` browser works for local testing, but a remote phone or iPad should use a trusted HTTPS origin.

### Device and client pairing

```mermaid
sequenceDiagram
    participant Owner as Host browser
    participant Settings as /settings/devices
    participant API as Pairing API
    participant Client as Client device or app
    participant Store as ApiKey store

    Owner->>Settings: Open device page
    Settings->>API: POST /api/v1/auth/pair
    API->>Store: Create short-lived pairing token hash
    API-->>Settings: QR code URL + expiry
    Settings-->>Owner: Show pairing code
    Client->>API: Redeem token
    API->>Store: Mint sk_sotto_ API key
    API-->>Client: Server URL + API key
    Client->>API: Call /api/v1 with Bearer key
```

## 8. Practice, Memory, Exams, and Live Conversation

### Practice

Use `/learn/practice` for ungated sessions.

Open **Plan a short practice** to pick one, two or three activities.
Sotto puts due reviews first and suggests skills based on your last seven
active days of single-skill practice in this course. The counts show
completed sessions. Pronunciation drills count toward language form, and
open-ended speaking counts toward expression. A short reading you answered
perfectly may also be available to read aloud for fluency. Rereading is
ungraded and leaves your review schedule alone.

1. Select the course.
2. Choose vocab, grammar, reading, listening, speaking, writing, or full catch-up.
3. Complete the session.
4. Submit.

Practice updates the memory graph and spaced-repetition state. It does not advance the course level or replace the gated class. It is also the low-pressure rehearsal surface: learners can retry speaking, writing, listening, and vocabulary privately before they bring a stronger attempt to a teacher, tutor, classmate, or live conversation.

### Memory graph

Use `/memory` to inspect course-scoped vocabulary and grammar.

Search by word, meaning or grammar point. You can type `cafe` to find
`café`. To explore without a search term, choose **Browse**. The list
follows the filters and timeline. Open a result to see its details, then
press Escape to return to the list. Press Escape again to clear the search
or close the list.

Select a vocabulary node and choose **Practice this word** to open the
dictionary with that word selected. New words have no review date until their
first recorded review.

The graph combines evidence from classes, practice, live conversation, imported notes, and learning targets. Due or weak items feed future practice and class generation.

### Practice exams

Use `/learn/exams?course=COURSE_ID`.

1. Start the available flagship-style mock exam for the course language.
2. Complete the sections.
3. Submit.
4. Review mock band, section scores, feedback, and answer key.

Practice exams are unaffiliated self-assessment. They never produce an official score and never advance the course level.

### Live conversation

Use `/learn/live?course=COURSE_ID` after adding a Google key with Gemini Live access.

1. Pick the translation direction.
2. Start the mic session.
3. Speak and listen through live translation.
4. End the session.
5. New target-language vocabulary is extracted into the course memory graph.

If the Google key is missing or lacks Live access, the UI should show an unlock/setup state instead of pretending the feature is available.

## 9. Terminal and Agent Flow

### Terminal client

Pair the terminal client from `/settings/devices`:

```bash
cargo install --path tui
sotto login
sotto
```

The TUI talks to the same `/api/v1` contract as the web app. It stores profiles in `~/.config/sotto`, plays audio locally, records speaking attempts, and uploads recordings for the same server-side grading worker.

### Local agents and scripts

Owner-created API keys can be used by local agents, MCP clients, and scripts:

```bash
curl -H "Authorization: Bearer sk_sotto_..." \
  https://your-sotto.example/api/v1/courses
```

Use this path when a local Claude Code, Codex, OpenClaw, Hermes, or custom workflow should push private learning context into Sotto or automate course/practice calls. API keys should be scoped to the owner who created them and revoked from `/settings/devices` when no longer needed.

MCP-capable agents (Claude Desktop, Claude Code, Codex, OpenClaw, Hermes) can use the `@sotto/mcp` server instead of raw HTTP; per-client setup snippets live in `packages/mcp/README.md`.

## 10. Household/Profile Flow

Sotto is private-first and self-hosted. A local install can still have multiple learner profiles inside the household.

1. Open `/profiles` or the profile menu.
2. Add a learner profile.
3. Switch to that profile.
4. Start that learner's own placement and course.
5. Return to `/profiles` to switch learners.

Each profile has its own courses, progress, practice history, and memory graph. Owner-only operations such as API key management remain restricted to the owner/admin profile.

### Planned teacher mode

Teacher mode should extend the profile model without turning Sotto into a replacement teacher:

1. The teacher self-hosts or school-hosts the instance.
2. The teacher creates one profile per student.
3. The teacher assigns homework as private rehearsal: scenarios, target vocabulary, source material, speaking prompts, writing prompts, or catch-up practice.
4. Each student completes the assignment in their own profile, with retries allowed.
5. Sotto captures attempts, scores, difficult words, questions asked, and suggested follow-ups.
6. The teacher reviews the follow-up queue before class and decides what to reteach, skip, or discuss live.

The boundary is intentional. Sotto should help teachers prepare classes and follow up with each student; it should not claim to certify final ability, replace teacher judgment, or make curriculum decisions without teacher review.

## 11. Maintenance Flow

### Local install

```bash
cd ~/.sotto
docker compose logs -f
docker compose pull
docker compose up -d
```

### VPS install

```bash
cd ~/sotto
SOTTO_ENV_FILE=~/sotto/.env.production bash scripts/deploy.sh
```

### Backups

Back up both Postgres and the selected storage backend. A database backup without generated audio, recordings, and workbook files is not a complete restore path.

For the default VPS scripts:

```bash
mkdir -p ~/backups
(crontab -l 2>/dev/null; echo "0 3 * * * ~/sotto/scripts/backup.sh") | crontab -
```

Test restore before treating the deployment as production.

## Troubleshooting

| Problem                              | Check                                               | Fix                                                                                                        |
| ------------------------------------ | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| App does not open locally            | Containers and port `3000`                          | `docker compose ps`, then `docker compose logs -f`                                                         |
| Setup asks for a provider capability | Saved provider selection and credential or base URL | Complete the provider card in `/welcome` or Admin                                                          |
| Class stays in composing/generating  | Redis, worker process, provider logs                | Start workers with `npm run dev:workers` or inspect compose worker logs                                    |
| Listening audio never becomes ready  | TTS provider and storage                            | Verify the saved TTS credential, storage configuration, and storage write permissions                      |
| Speaking grading fails               | Browser mic permission and STT provider             | Allow microphone access and verify the saved STT provider                                                  |
| iPad cannot reach the server         | Network, tunnel, DNS, HTTPS                         | Use `/settings/devices`, a private tunnel, or Caddy with a real domain                                     |
| Workbook print looks wrong           | Browser print settings                              | Use `Save as PDF`, enable backgrounds if the browser offers it, and use the print-optimized worksheet page |
| Sourced class URL fails              | Source extraction                                   | Try a readable article URL, paste text into course notes, or use a topic chip                              |
| TUI cannot log in                    | Pairing code expiry or server URL                   | Generate a new code from `/settings/devices` and confirm the client can reach the URL                      |
| Live conversation is locked          | Google BYOK key                                     | Add a Google key with Gemini Live access                                                                   |

## Use Case Scripts

### A. First private course on a laptop

1. Install with the one-command script.
2. Choose OpenAI for AI, TTS, and STT.
3. Open `http://localhost:3000`.
4. Complete `/welcome`.
5. Take the placement test.
6. Click `Take a class`.
7. Complete the class sections.
8. Submit.
9. Review new memory items in `/memory`.

### B. Self-host on a domain, then study from iPad

1. Deploy to a VPS using [03-self-host-deployment.md](./03-self-host-deployment.md).
2. Confirm `https://your-domain.example/api/v1/health`.
3. Open `/welcome` and create the first course.
4. Open `/settings/devices` from a desktop browser.
5. Open the server URL on the iPad.
6. Add it to the home screen.
7. From `/learn`, start or resume a class.
8. Open `iPad workbook`.
9. Save as PDF into the annotation app.
10. Use QR/deep links to return to the web class for audio, speaking, writing, and submission.

### C. Build a class from a real source

1. Complete placement for the course.
2. Open `/learn`.
3. Expand `Class about...`.
4. Paste a source URL.
5. Wait for extraction and leveling.
6. Review the generated class.
7. Use the sources panel while answering reading/listening questions.
8. Submit and let the memory graph absorb new items.

### D. Run with no cloud AI

1. Start the local profile with Ollama, faster-whisper, and Kokoro.
2. Select Local AI, Local STT, and Kokoro in `/welcome` or Admin.
3. Pull a multilingual model in Ollama.
4. Run `npm run dev` or the local compose stack.
5. Create the course and class normally.
6. Expect generation speed to depend on local hardware.

### E. Use terminal study while coding

1. Run the web app.
2. Open `/settings/devices`.
3. Generate a pairing code.
4. Run `sotto login`.
5. Launch `sotto`.
6. Continue the same course, class, practice, or exam from a terminal.

## Completion Checklist

A self-hosted learner flow is fully working when:

- The app opens from the host machine.
- The app opens from the learner's iPad/phone or PWA URL.
- Provider readiness is explicit for AI, TTS, and STT.
- A course can be created through placement or manual level selection.
- `Take a class` creates or resumes a class.
- Listening audio can play.
- Speaking recording can upload and receive a score.
- Writing can be submitted and scored.
- A class can be submitted and pass/fail behavior is visible.
- The workbook opens at `/classes/[classId]/worksheet`.
- `Save as PDF` works from the workbook page.
- QR/deep links return from the workbook to the web class.
- Practice updates due counts or memory state.
- `/memory` shows course vocabulary/grammar.
- `/settings/devices` can mint a pairing code or API key.
- Backups cover both database and storage.
