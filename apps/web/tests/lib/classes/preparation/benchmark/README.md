# German A2 teaching benchmark

`de-a2-teaching-v2` tests Sotto's production teaching generation and review on two shipped German lessons for English speakers. The Directions rubric checks how the lesson explains the route, destination, and preposition case. Use it to compare a new model or reasoning effort before relying on it for class preparation. [Dataset and runner](teaching.test.ts) · [Dated model results](../../../../../../../docs/background-preparation.md#internal-results)

Run from the repository root with a local Codex, Claude Code or Antigravity subscription, a disposable PostgreSQL database named `sidedoor_test` with pgvector, and disposable Redis. Set `SIDEDOOR_TEST_DATABASE_URL` and `REDIS_URL` to those services.

```bash
SOTTO_TEACHING_BENCHMARK_MODEL='claude-code:claude-haiku-5-5#effort=medium' \
SOTTO_TEACHING_BENCHMARK_CASE='a2-transport-directions' \
  npm test -- --run tests/lib/classes/preparation/benchmark/teaching.test.ts
```

For Antigravity, use the exact ID from `agy models`, including the effort suffix when listed, for example `agy:gemini-4-neon-medium`. Gemini models share one allowance. Claude and GPT models share another. Sotto checks both the five-hour and weekly windows of the selected group before each request.

Use `claude-code:claude-sonnet-5-5#effort=medium` to compare Sonnet at the same effort. Use `codex:gpt-6.1-terra#effort=high` to repeat the Terra run. Omit `SOTTO_TEACHING_BENCHMARK_CASE` to run both lessons. Each case can dispatch up to six model requests, including one repair. The reserve defaults to 30%. For an authorized no-reserve run, set `SOTTO_TEACHING_BENCHMARK_RESERVE=0` on the test command. Normal CI validates the dataset entries without making subscription calls.

1. Save the JSON output, UTC date, repository SHA, exact model ID, and effort. When testing a rolling alias, also capture the resolved model ID when the CLI reports it.
2. Check the generated teaching against each case's independent criteria in `Teaching assessment`. The model receives the shipped lesson inputs. The criteria are for the reviewer.
3. Record production acceptance, reference review, requests, and reported input and output tokens. A dataset pass requires both lessons to pass production and reference review. Record reserve and meter stops as blocked and leave the model quality untested.

Use the [full-class benchmark](../../../../../../../docs/background-preparation.md#full-class-benchmark) to measure end-to-end token use and completion. When comparing class cost, use the same model, effort, lesson, and speech settings on both revisions.
