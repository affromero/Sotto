# Provider Extension Guide

Date: 2027-01-02

> **Summary**: Add local LLM, STT, and TTS models to Sotto with the least possible code. Prefer OpenAI-compatible local servers for LLM and STT, and the Sotto local TTS sidecar contract for TTS. Only write a native provider adapter when a model or vendor cannot fit those simple HTTP shapes.

## Gemini and Qwen speech

Choose a provider separately for spoken lessons and transcription. Sotto
only sends a request to the selected service. A successful key check does
not guarantee that the account can run every model.

| Service                                                                                  | Sotto model                | Credential                                                                                                           | Course languages                                                                                   |
| ---------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [Gemini speech](https://ai.google.dev/gemini-api/docs/speech-generation)                 | `gemini-3.8-flash-tts`     | Google AI Studio                                                                                                     | All 30                                                                                             |
| [Gemini transcription](https://ai.google.dev/gemini-api/docs/transcription)              | `gemini-transcribe-1`      | Google AI Studio                                                                                                     | All 30                                                                                             |
| [Qwen speech](https://www.alibabacloud.com/help/en/model-studio/qwen-audio-tts-http-api) | `qwen-audio-3.1-tts-flash` | [Model Studio in Singapore](https://www.alibabacloud.com/help/en/model-studio/singapore-regional-access-information) | Chinese, English, French, German, Indonesian, Italian, Japanese, Korean, Portuguese and Vietnamese |

Save the Google key once. Gemini text, speech, transcription and Live share
the same credential. Replacing it affects every selected Google service.
Sotto sends lesson text or recordings inline to the
[Interactions API](https://ai.google.dev/gemini-api/docs/interactions)
with `store: false`. Transcription accepts recordings up to 14 MiB before
encoding. Shorten a larger recording and try again.

Qwen uses four [multilingual voices](https://www.alibabacloud.com/help/en/model-studio/qwen-audio-tts-voice-list)
in Singapore. Choose 0.85×, 1× or 1.15× in **Settings > Speech models**.
Each speed selects the same upstream model with a different synthesis rate.
Existing audio keeps its original speed.

If either speech service returns HTTP 429 with a valid `Retry-After`, Sotto
shares the wait across workers using that credential for up to 24 hours.
Retry after the indicated delay. Other credentials remain available.
Check the provider dashboard for charges. Sotto has no price estimate for
these models.

### Upgrade and verification

Upgrade web and workers together. Wait for the old processes to exit before
enabling either provider. Older versions may not understand the new keys,
models or queued audio requests. Before rolling back, check saved selections
and pending work against the older catalog. Established production stacks
require a [runtime compatibility review](./03-self-host-deployment.md#reviewed-runtime-compatibility).

Run these checks against recorded response shapes without a paid request.

```bash
npm run speech:config:check
npm test --workspace=@sotto/web -- --run tests/lib/providers/speech/ tests/lib/tts-language-support.test.ts tests/app/welcome-provider-map.test.ts
```

For optional live authentication checks, supply `SOTTO_TEST_GOOGLE_AI_API_KEY`
or `SOTTO_TEST_QWEN_SINGAPORE_API_KEY` to the test process only. The checks
contact the selected provider without sending lesson text or recordings.
Save runtime credentials in Sotto.

```bash
npm test --workspace=@sotto/web -- --run tests/smoke/connectivity.test.ts -t 'verifies .* authentication for (google|qwen)'
```

## Fish Audio

Choose **Fish Audio** in Settings or onboarding and save its API key. Fish
defaults to **S2.1 Pro Free**, a developer API model available at $0 under
fair-use limits. Fish currently guarantees that free window through November
30, 2026; see its [free API announcement](https://fish.audio/blog/s2-1-pro-free-api/).
Sotto stops free-model calls at the end of that guaranteed window until its
availability metadata is reverified. It never switches an expired free choice
to a paid model.
**Drama 3**, **S2.1 Pro**, and **S2 Pro** are explicit paid
choices. Website membership credits and API credit are separate balances.
Cartesia remains available alongside Fish.

Fish documents 83 languages for Drama 3 and S2.1 Pro, including all 30 Sotto
course languages. Language detection is automatic. The verified official voice
pool supplies eight distinct voices for teaching and conversation. Bracket
directions and inline cues are preserved. Language switching within a Drama
line is experimental and depends on the voice and language pair.

Verified on 2026-10-14: S2.1 Pro and S2 Pro cost $15 per million UTF-8 bytes.
Drama 3's launch rate is $10 through November 12, 2026, then its published list
rate is $50. Usage estimates count UTF-8 bytes and expire that promotion.
See [models](https://docs.fish.audio/developer-guide/models-pricing/models-overview),
[pricing](https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits),
and [Drama 3](https://fish.audio/blog/fish-audio-drama-3/).

Provider keys are saved through Sidedoor's credential flow. An operator's
`FISH_AUDIO_API_KEY` in Infisical does not register a runtime credential.
Credential validation lists only the authenticated account's voices and does
not generate audio. Unknown Fish model IDs fail before a request because Fish's
API silently serves its paid default for unknown model headers. Paid errors
surface directly and do not disable the free model or change providers.

To exercise Sotto's authenticated preview route against the live free API,
provide `FISH_AUDIO_API_KEY`, set `FISH_AUDIO_LIVE_TESTS=1`, and run:

```bash
npm test --workspace=@sotto/web -- --run tests/api/sidedoor/speech-credentials/part-02.test.ts
```

This also requires the isolated local `SIDEDOOR_TEST_DATABASE_URL` and Redis
test services. The live test sends one short German line, uses temporary
credential storage, and skips unless explicitly enabled. Regular CI sends no
Fish requests.

## Meta Muse

Choose **Meta (Muse)** in provider settings or **Muse Spark** during onboarding,
save your Meta Model API key, and explicitly select **Muse Spark 1.3 (Standard)**.
Existing provider defaults stay unchanged. The integration uses Sidedoor's
OpenAI-compatible transport at `https://api.meta.ai/v1`, including structured
output, streaming, cancellation and normalized token usage.

Metadata verified against Meta documentation on 2026-09-27: Standard input costs
$1.25 per million tokens and output costs $4.25. Its context is 1,048,576 tokens.
The published Chat Completions schema accepts `max_completion_tokens` but does
not state a numeric output ceiling, so the catalog records that limit as unknown.
Contributor models permit training on prompts and completions and are excluded
from Sotto's model choices. See [models](https://dev.meta.ai/docs/models),
[pricing](https://dev.meta.ai/docs/pricing-rate-limits), and the
[request schema](https://dev.meta.ai/docs/api-reference/chat-completions/schemas).

This integration supports text and images. Hosted search is unavailable through
the selected Chat Completions transport. Spark 1.3 audio understanding is degraded
according to Meta. Muse Voice Transcribe is a separate API with turn timestamps
and no word timestamps; it is not registered as a Sotto pronunciation provider.
Serve Muse Glimmer through the existing local OpenAI-compatible provider.

### Repeatable learning evaluation

Run the synthetic fixtures without network access:

```bash
npx tsx apps/web/scripts/learning-evaluation/run.ts
```

To measure the selected model, set a credential in an environment variable and
explicitly enable live requests. This sends only the checked-in synthetic prompts:

```bash
npx tsx apps/web/scripts/learning-evaluation/run.ts --live --provider meta \
  --model muse-spark-1.3 --api-key-env META_EVALUATION_KEY --repetitions 3
```

The JSON report includes every response, failed checks, measured latency, token
usage and an uncached cost estimate where catalog pricing exists. Fixture reports
mark performance and cost as unmeasured. A failed request stops the run; it never
switches providers. Each case repeats to expose inconsistent grading.

Checks cover structured output, requested vocabulary, passage length, literal
answer support, agreement correction and overcorrection of a valid answer.
They are limited proxies. Human review of language accuracy, CEFR level and
teaching value is required before changing a production default. No live quality
result is implied by fixture success.

## Compare subscription models

For a cross-language check, use the [language learning benchmark v0.1.0](https://github.com/SottoFM/language-learning-benchmark/releases/tag/v0.1.0).
It contains 168 original exercises in English, French, German and Spanish.
The script checks the file against a fixed SHA-256 before contacting a client.
Installation and normal lessons never fetch it.

| Check                                                                                         | What it measures                                                           |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Provider evaluation above                                                                     | Structured responses to three short tasks                                  |
| Independent benchmark                                                                         | Grading and reading on 96 items, plus 72 teaching answers for blind review |
| [German teaching cases](../apps/web/tests/lib/classes/preparation/benchmark/teaching.test.ts) | Whether a model can complete real lesson steps and explain the answer      |

### Try the exchange offline

Watch the example on [desktop](assets/learning-evaluation/desktop.gif) or
[mobile](assets/learning-evaluation/mobile.gif). Both show a stop after 12
answers and a restart. The commands below do the same work in one run.

From the repository root, after [local setup](04-local-development.md), save the
[request file](https://github.com/SottoFM/language-learning-benchmark/releases/download/v0.1.0/requests.json)
as `../requests.json`. Choose a new output directory outside any checkout.

```bash
tutor() {
  node_modules/.bin/tsx --tsconfig apps/web/tsconfig.json \
    apps/web/scripts/learning-evaluation/benchmark.ts --requests ../requests.json "$@"
}
tutor --fixture --out ../practice
```

The fixture uses scripted answers. It tests the exchange and has no measured cost
or speed. For scoring only, unpack the
[matching source](https://github.com/SottoFM/language-learning-benchmark/archive/596487a70acf8900e87b391a6622e773c92cccaf.tar.gz)
beside Sotto as `../benchmark`. Use Node.js 22.13 or later.

```bash
node ../benchmark/bench.mjs import ../practice/responses.json --out ../checked
node ../benchmark/bench.mjs report ../checked --out ../practice.html
```

### Use a local subscription

Use a dedicated CLI account on an idle machine. Keep API keys and remote bridge
settings out of the shell. Choose a model and effort listed by your client.
For Antigravity, the effort is part of the model ID, as in
`agy:gemini-4-neon-medium`. The script checks both the five-hour and weekly
allowances for that family. For Claude Code, the client may list an alias
such as `claude-code:haiku#effort=medium`. An alias can change versions.
Use a versioned ID for comparisons over time when the client offers one.

```bash
model='codex:gpt-6.1-terra#effort=medium'
tutor --check --model "$model"
```

`--check` looks up the client and usage without generating an answer.
Only run the next commands when you intend to use subscription allowance.
The first saves up to 12 answers. The second continues through the remaining
questions. Use a different output directory for each model.

```bash
tutor --live --model "$model" --limit 12 --out ../sample
tutor --live --model "$model" --limit 156 --out ../sample --resume
```

Exit code 2 means a partial run or a recorded failure. An adapter error stops
the batch. A recorded failure remains in the results on resume. Exit code 1
means a check or write failed. If `.active` remains, check for a running writer
or a request whose result was lost before starting another run.

Each request checks the current subscription and leaves a 30% reserve.
A single request can cross that threshold. The script never switches clients.
The model ID records the requested configuration. Keep `responses.json` private.
[Import each completed file and prepare blind reviews](https://github.com/SottoFM/language-learning-benchmark/blob/v0.1.0/docs/running.md).
A subscription does not supply per-answer invoices. Incomplete usage leaves cost
unknown. Compare results within the same client setup.

## Local provider contracts

Most local models should need **zero app code**.

| Capability  | Best local contract                | Saved Sotto configuration                      | Code needed |
| ----------- | ---------------------------------- | ---------------------------------------------- | ----------- |
| LLM         | OpenAI-compatible chat completions | Local provider, base URL, and model            | No          |
| STT         | OpenAI-compatible transcriptions   | Local provider, base URL, and model            | No          |
| TTS         | Sotto local TTS sidecar            | Local provider, base URL, model, and voice IDs | No          |
| Bundled TTS | Kokoro sidecar                     | Kokoro provider and base URL                   | No          |

The rule is: if your local model can sit behind one of these contracts, do that instead of adding a provider.

## Local LLM Recipe

Run any OpenAI-compatible local inference server such as Ollama, vLLM, LM Studio, or llama.cpp server.

In the welcome flow or Admin settings, choose **Local**, save the server base URL such as `http://localhost:11434/v1`, and enter the served model such as `qwen3`. Save a credential there as well if the server requires one. The model ID does not need to exist in Sotto's registry.

## Local STT Recipe

Run any OpenAI-compatible Whisper/transcription server that serves:

```text
POST /v1/audio/transcriptions
```

Choose **Local** for speech recognition, save a base URL such as `http://localhost:8001/v1`, and enter the served model such as `deepdml/faster-whisper-large-v3-turbo-ct2`. Save a credential if the server requires one.

Sotto sends audio files through the OpenAI SDK with `response_format=verbose_json` and requests word and segment timestamps where the server supports them. If the server only returns text, pronunciation scoring still works with a simpler fallback path.

## Local TTS Recipe

Run a small HTTP sidecar around any TTS model. Choose **Local** for your own model or **Kokoro** for the bundled service, then save the base URL, optional model, accepted voice IDs, and optional credential in Sotto. The usual local base URL is `http://localhost:8000`.

## Local TTS Sidecar Contract

Your server should implement three endpoints.

### `GET /health`

Response:

```json
{ "status": "ok" }
```

### `GET /voices`

Response:

```json
{
  "voices": [
    { "id": "voice_a", "label": "Voice A", "gender": "female", "description": "warm narrator" },
    { "id": "voice_b", "label": "Voice B", "gender": "male", "description": "clear explainer" }
  ]
}
```

Only `id` is required. Sotto uses `label` or `name` for display when present.

### `POST /tts`

Request:

```json
{
  "text": "Hola, como estas?",
  "voice": "voice_a",
  "language": "es",
  "model": "my-local-model"
}
```

Required fields: `text`, `voice`.

Optional fields: `language`, `model`. Sidecars may ignore optional fields.

Response: raw audio bytes. Prefer `audio/wav`, `audio/mpeg`, `audio/ogg`, or `audio/flac` as the `Content-Type`.

Authentication is optional. When you save a credential for the local TTS provider, Sotto sends `Authorization: Bearer <credential>`.

## Minimal TTS Sidecar Skeleton

```python
from fastapi import FastAPI, Response
from pydantic import BaseModel

app = FastAPI()

class TtsRequest(BaseModel):
    text: str
    voice: str
    language: str | None = None
    model: str | None = None

@app.get("/health")
def health():
    return {"status": "ok"}

@app.get("/voices")
def voices():
    return {"voices": [{"id": "default", "label": "Default"}]}

@app.post("/tts")
def tts(req: TtsRequest):
    audio = synthesize_with_your_model(
        text=req.text,
        voice=req.voice,
        language=req.language,
        model=req.model,
    )
    return Response(content=audio, media_type="audio/wav")
```

## When Code Is Required

Add a native provider only when the model or vendor cannot reasonably fit the local contracts.

### Native TTS Provider Checklist

1. Add the provider ID and metadata to `apps/web/src/lib/providers/tts-registry.ts`.
2. Add `apps/web/src/lib/providers/tts/<provider>.provider.ts` implementing `TtsProvider`.
3. Add the lazy import and `createTtsProviderAsync` case in `apps/web/src/lib/providers/tts.ts`.
4. Add credential capture and request policy handling in `apps/web/src/lib/tts-generation.ts`.
5. Add voice pool support in `apps/web/src/lib/providers/tts-voices.ts`, `voice-catalog.ts`, and `voice-assigner.ts` if it has preset voices.
6. Add validation/display support in `apps/web/src/lib/validations.ts` and `packages/shared/src/provider-display.ts`.
7. Add or update tests for registry DTOs, provider construction, voice catalog, voice assignment, admin test-model, and connectivity smoke tests.

### Native STT Provider Checklist

1. Add the provider ID and metadata to `apps/web/src/lib/providers/stt-registry.ts`.
2. Add a provider class in `apps/web/src/lib/providers/stt.ts` implementing `SttProvider`.
3. Add a `createSttProvider` switch case.
4. Add credential capture and request policy handling for the provider.
5. Add the provider to `apps/web/src/lib/providers/ai-registry.ts` as an STT-only provider with an empty model list when it needs a saved credential.
6. Add validation/display support in `apps/web/src/lib/validations.ts`, `packages/shared/src/provider-display.ts`, `/api/v1/stt-providers`, and admin test-model routes.
7. Add tests in `apps/web/tests/lib/stt-providers.test.ts`, admin model tests, and any route tests that validate provider enums.

## Acceptance Checks

For no-code local additions:

```bash
curl http://localhost:8000/health
curl http://localhost:8000/voices
curl -X POST http://localhost:8000/tts \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello from Sotto","voice":"default","language":"en"}' \
  --output sample.wav
```

Then run the relevant app checks:

```bash
npm run type-check
npm test -- --run apps/web/tests/lib/providers.test.ts apps/web/tests/lib/stt-providers.test.ts
```
