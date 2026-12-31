## Tracking issue

<!-- Required for every PR, including documentation and dependency updates.
Search existing issues first. Reuse the relevant issue or open one describing
the problem, expected behavior, and acceptance criteria before opening this PR.
Link the real issue below. Use "Closes #123" only if this PR fully resolves it;
use "Related to #123" for partial work and list what remains. -->

## Summary

<!-- What provider/model language support changed, and why? -->

## Problem and approach

<!-- Describe the incorrect or missing behavior, how to reproduce it, and the
expected result. Explain how this change addresses it and any tradeoffs. -->

## Scope and remaining work

<!-- State what is complete, what is unfinished, and known limitations.
List concrete follow-up tasks, or write "None." Keep incomplete PRs in draft. -->

## Provider Or Model

- Provider:
- Model:
- Capability: TTS / STT
- Added languages:
- Removed languages:

## Source Evidence

<!-- Link official provider docs, model cards, API references, or changelog entries. -->

-

## Config Checklist

- [ ] Updated `apps/web/src/lib/speech-language-support.config.jsonc`
- [ ] Ran `npm run speech:config`
- [ ] Ran `npm run speech:config:check`
- [ ] Confirmed generated `apps/web/src/lib/speech-language-support.config.json` changed as expected
- [ ] Updated provider registry model metadata when adding or changing a model
- [ ] Added provider-specific language-code aliases if the API does not use Sotto's ISO 639-1 code

## Validation

<!-- Paste exact commands and results, including failures. Explain skipped
checks and checks not run. Identify regression coverage for bug fixes. -->

- [ ] `npm run ci` passes

- [ ] Ran focused tests:

```bash
npm run test --workspace=@sotto/web -- tests/lib/tts-language-support.test.ts tests/lib/stt-providers.test.ts tests/app/welcome-provider-map.test.ts
```

- [ ] For welcome badge changes, verified the selected-language badge matches actual provider/model support

## Notes

<!-- Any limitations, unsupported languages, or provider-specific caveats. -->

## Before and after

<!-- Include labeled Before and After screenshots or recordings for each
changed flow on the affected mobile and desktop layouts. Match the task,
sample data, theme and viewport. For new screens, show the previous workflow
or mark the screen as new if there was no equivalent. Include a GIF for new
features. A labeled comparison GIF covers both requirements. Verify the media
renders in the PR. For nonvisual changes, write "Not applicable". -->

## Checklist

- [ ] I searched for related issues or PRs
- [ ] Documentation and release notes cover configuration or compatibility changes
- [ ] No secrets, local environment files, private learner data, or generated credentials are included

## Review assistance

Choose one option if you have a preference. Leaving this blank or omitting
the section means no preference. In that case, maintainers may make follow-up
changes within the PR's scope, including with AI agents, without asking first.

- [ ] No preference.
- [ ] Maintainers may use AI agents to prepare changes. I'd like to review them.
- [ ] Maintainers may finish the work with AI agents without further review from me.
- [ ] I'll make the changes myself. Please leave review comments only.
- [ ] Please ask me before preparing changes.

<!-- Note any constraints, acceptance criteria, or files to leave unchanged. -->

Maintainers will respect stated limits and ask if instructions conflict.
Merge decisions are separate.

## Contribution licensing

Applies only to new work covered by the contribution licensing section of
CONTRIBUTING.md. Separately licensed components retain their own terms. Identify
third-party work and its license.

- [ ] I own, or am authorized by the copyright owner to contribute, the new
      first-party work in this PR under PolyForm Noncommercial 1.0.0 in the root
      LICENSE. I have read the contribution licensing section of CONTRIBUTING.md
      and identified any third-party or separately licensed material and its terms.
