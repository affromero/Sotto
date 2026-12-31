## Tracking issue

<!-- Required for every PR, including documentation and dependency updates.
Search existing issues first. Reuse the relevant issue or open one describing
the problem, expected behavior, and acceptance criteria before opening this PR.
Link the real issue below. Use "Closes #123" only if this PR fully resolves it;
use "Related to #123" for partial work and list what remains. -->

## Summary

<!-- Describe what changes for users. -->

## Problem

<!-- Explain the problem and its impact. For bugs, include reproduction steps,
expected behavior, and actual behavior. -->

## Approach

<!-- Explain the fix and why you chose it. Note alternatives or tradeoffs that
matter to a reviewer. -->

## Scope and remaining work

<!-- State what is complete, what is unfinished, and known limitations.
List concrete follow-up tasks, or write "None." Keep incomplete PRs in draft. -->

## Verification

<!-- Paste exact commands and results. List failed or skipped checks and explain
why any check was not run. For bug fixes, identify the regression test and
whether it fails before the fix and passes afterward. -->

- [ ] `npm run ci` passes
- [ ] Tests were added or updated for changed behavior, or an explanation is provided
- [ ] Documentation was updated where needed

## Before and after

<!-- Include labeled Before and After screenshots or recordings for each
changed flow on the affected mobile and desktop layouts. Match the task,
sample data, theme and viewport. For new screens, show the previous workflow
or mark the screen as new if there was no equivalent. Include a GIF for new
features. A labeled comparison GIF covers both requirements. Verify the media
renders in the PR. For nonvisual changes, write "Not applicable". -->

## Self-hosting and release impact

<!-- Describe learner, self-hosting, or admin impact. Note new environment
variables, schema changes, upgrade steps, Docker images, and native client or
download changes. Write "None" if there is no release impact. -->

- [ ] New environment variables are documented in `.env.example`,
      `.env.oss.example`, and relevant docs, or none were added
- [ ] Database changes are covered by Prisma migration or deploy notes, or none were made
- [ ] Desktop, iOS, TUI, download, and versioning impact is covered where applicable

## Checklist

- [ ] I searched for related issues or PRs
- [ ] No secrets, local environment files, private user data, or generated credentials are included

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
