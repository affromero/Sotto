# Changelog

## [0.3.0] - 2026-12-09

This release adds partner games, learning maps, native vocabulary study, beginner prerequisites, and configurable class review controls across Sotto. Desktop installers remain unsigned. The `sotto` terminal client ships separately at `sotto-v0.3.0`, and iOS 1.2.0 (30) follows its separate App Store submission process.

### Added

- Partner games across web, iOS, and Android: invite a partner by code, link, or QR to play prediction cards, describe and guess challenges, and secret missions, with private phrase notebooks, blocking, reporting, owner review tools, and Apple universal link support. ([#294](https://github.com/affromero/Sotto/pull/294), [#295](https://github.com/affromero/Sotto/pull/295), [#313](https://github.com/affromero/Sotto/pull/313), [#346](https://github.com/affromero/Sotto/pull/346), closes [#289](https://github.com/affromero/Sotto/issues/289), [#292](https://github.com/affromero/Sotto/issues/292), and [#345](https://github.com/affromero/Sotto/issues/345))
- Learning maps, source-focused practice, original PDF document retention, and explicit level advancement across web, iOS, TUI, and MCP. ([#290](https://github.com/affromero/Sotto/pull/290), [#278](https://github.com/affromero/Sotto/pull/278), closes [#288](https://github.com/affromero/Sotto/issues/288))
- Vocabulary study across web and iOS with swipeable flashcards, recall practice, pronunciation audio, searchable course dictionaries, word refill, and mastery-paced review. ([#279](https://github.com/affromero/Sotto/pull/279), [#284](https://github.com/affromero/Sotto/pull/284), [#359](https://github.com/affromero/Sotto/pull/359), [#365](https://github.com/affromero/Sotto/pull/365), [#367](https://github.com/affromero/Sotto/pull/367), closes [#277](https://github.com/affromero/Sotto/issues/277), [#280](https://github.com/affromero/Sotto/issues/280), [#358](https://github.com/affromero/Sotto/issues/358), [#364](https://github.com/affromero/Sotto/issues/364), and [#366](https://github.com/affromero/Sotto/issues/366))
- Beginner A1 prerequisite teaching before practice, optional native-language lesson help, clearer class layouts with illustrations, and per-turn dialogue replay. ([#332](https://github.com/affromero/Sotto/pull/332), [#336](https://github.com/affromero/Sotto/pull/336), [#357](https://github.com/affromero/Sotto/pull/357), [#361](https://github.com/affromero/Sotto/pull/361), [#370](https://github.com/affromero/Sotto/pull/370), closes [#331](https://github.com/affromero/Sotto/issues/331), [#335](https://github.com/affromero/Sotto/issues/335), and [#355](https://github.com/affromero/Sotto/issues/355), reported by @LittleHaku)
- Configurable class review rigor, reasoning effort controls, prompt splitting, subscription allowance reservation, and preparation failure diagnostics to reduce Codex Plus usage consumption. ([#475](https://github.com/affromero/Sotto/pull/475), [#480](https://github.com/affromero/Sotto/pull/480), [#481](https://github.com/affromero/Sotto/pull/481), reported by @theidlebranch)
- Local TTS voice discovery and previews, MCP episode status/limit filters and course vocabulary listing, and YouTube live and YouTube Music URL extraction. ([#253](https://github.com/affromero/Sotto/pull/253), [#442](https://github.com/affromero/Sotto/pull/442), [#447](https://github.com/affromero/Sotto/pull/447), closes [#251](https://github.com/affromero/Sotto/issues/251), [#252](https://github.com/affromero/Sotto/issues/252), [#441](https://github.com/affromero/Sotto/issues/441), and [#443](https://github.com/affromero/Sotto/issues/443), reported by @rvira) Thanks @rvira.

### Fixed

- Placement tests now open valid responses reliably and resume retained quizzes across web, iOS, and TUI clients. ([#354](https://github.com/affromero/Sotto/pull/354), [#356](https://github.com/affromero/Sotto/pull/356), closes [#353](https://github.com/affromero/Sotto/issues/353), reported by @LittleHaku) Thanks @LittleHaku.
- SSRF validation blocks IPv4-mapped IPv6, `fe80::/10`, and `*.localhost` addresses, `splitTextForTts` guards against non-positive `maxChars` loops, and `wordCountBounds` clamps minimum word counts for short durations. ([#398](https://github.com/affromero/Sotto/pull/398), [#399](https://github.com/affromero/Sotto/pull/399), [#438](https://github.com/affromero/Sotto/pull/438), [#453](https://github.com/affromero/Sotto/pull/453), closes [#396](https://github.com/affromero/Sotto/issues/396), [#397](https://github.com/affromero/Sotto/issues/397), and [#437](https://github.com/affromero/Sotto/issues/437), reported by @rvira) Thanks @rvira.
- Speaking pronunciation alignment handles non-spaced Japanese and Chinese words, and audio format sniffing detects raw ADTS AAC streams. ([#403](https://github.com/affromero/Sotto/pull/403), [#406](https://github.com/affromero/Sotto/pull/406), closes [#400](https://github.com/affromero/Sotto/issues/400) and [#402](https://github.com/affromero/Sotto/issues/402), reported by @rvira)
- Mobile class preparation recovery, quiz retries, Safari PWA standalone mode and service-worker cache scoping, iPad Apple Pencil workbook scrolling alongside finger scrolling, on-demand pairing camera permission, and Local Network Settings recovery. ([#301](https://github.com/affromero/Sotto/pull/301), [#302](https://github.com/affromero/Sotto/pull/302), [#334](https://github.com/affromero/Sotto/pull/334), [#338](https://github.com/affromero/Sotto/pull/338), [#479](https://github.com/affromero/Sotto/pull/479), [#486](https://github.com/affromero/Sotto/pull/486), closes [#333](https://github.com/affromero/Sotto/issues/333), [#337](https://github.com/affromero/Sotto/issues/337), and [#485](https://github.com/affromero/Sotto/issues/485))
- Local file access enforces selected profile ownership, OpenAI voices stay compatible with the chosen model, failed class cleanup preserves shared media, and web Docker builds exclude Playwright E2E tests. ([#322](https://github.com/affromero/Sotto/pull/322), [#328](https://github.com/affromero/Sotto/pull/328), [#375](https://github.com/affromero/Sotto/pull/375), [#483](https://github.com/affromero/Sotto/pull/483), closes [#317](https://github.com/affromero/Sotto/issues/317), [#374](https://github.com/affromero/Sotto/issues/374), and [#482](https://github.com/affromero/Sotto/issues/482))

### Changed

- Adopted PolyForm Noncommercial 1.0.0 licensing with consolidated third-party notices, removed Sentry, documented Node.js 24.x for contributors, updated Sidedoor to 0.6.0, and patched npm, Rust, Python, and desktop dependencies. ([`d7c6de7b`](https://github.com/affromero/Sotto/commit/d7c6de7b), [`1ea31d58`](https://github.com/affromero/Sotto/commit/1ea31d58), [#268](https://github.com/affromero/Sotto/pull/268), [#319](https://github.com/affromero/Sotto/pull/319), [#323](https://github.com/affromero/Sotto/pull/323), [#385](https://github.com/affromero/Sotto/pull/385), [#387](https://github.com/affromero/Sotto/pull/387), [#395](https://github.com/affromero/Sotto/pull/395), [#409](https://github.com/affromero/Sotto/pull/409), [#445](https://github.com/affromero/Sotto/pull/445), [#468](https://github.com/affromero/Sotto/pull/468), [#470](https://github.com/affromero/Sotto/pull/470), [#477](https://github.com/affromero/Sotto/pull/477), closes [#318](https://github.com/affromero/Sotto/issues/318), [#320](https://github.com/affromero/Sotto/issues/320), [#384](https://github.com/affromero/Sotto/issues/384), [#386](https://github.com/affromero/Sotto/issues/386), [#394](https://github.com/affromero/Sotto/issues/394), [#408](https://github.com/affromero/Sotto/issues/408), [#439](https://github.com/affromero/Sotto/issues/439), [#467](https://github.com/affromero/Sotto/issues/467), [#469](https://github.com/affromero/Sotto/issues/469), and [#476](https://github.com/affromero/Sotto/issues/476), Node.js docs reported by @rvira)
- Hardened guarded production and App Review deployments with provider continuity checks, queue verification, and append-only migration admission during held review supersession. ([#342](https://github.com/affromero/Sotto/pull/342), [#420](https://github.com/affromero/Sotto/pull/420), [#484](https://github.com/affromero/Sotto/pull/484))

### Upgrading

- Back up PostgreSQL, retained uploads, and configuration before upgrading from 0.2.0. This release includes additive Prisma migrations (learning maps, partner games, vocabulary study, and class preparation diagnostics) and Sidedoor 0.6.0. Apply migrations before starting the new web and worker containers. ([deployment guide](https://github.com/affromero/Sotto/blob/main/docs/03-self-host-deployment.md))
- Pin self-hosted web and worker images to the same verified source revision and verify the matching OSS image publication for this commit. ([release guide](https://github.com/affromero/Sotto/blob/main/docs/releases.md))

## [0.2.0] - 2026-10-16

This release expands class teaching, recovery, and native learning. Desktop installers remain unsigned. iOS 1.1.1 (20) follows its separate App Store submission process; this GitHub release does not publish an iOS IPA or terminal-client binaries.

### Added

- Newly prepared classes teach the topic before assessment with explanations, worked examples, common mistakes, and guided practice. Questions use the accepted lesson, and imported vocabulary targets new or missed words grounded in the course material. ([#230](https://github.com/affromero/Sotto/pull/230), closes [#224](https://github.com/affromero/Sotto/issues/224) and [#229](https://github.com/affromero/Sotto/issues/229))
- New course uploads retain originals separately from editable notes. Long documents retain their extracted text, and generation samples named passages across the retained documents. ([#217](https://github.com/affromero/Sotto/pull/217), [#230](https://github.com/affromero/Sotto/pull/230))
- Failed grammar, reading, and listening sections can generate fresh questions about missed concepts while preserving the rest of the class. ([#226](https://github.com/affromero/Sotto/pull/226), closes [#223](https://github.com/affromero/Sotto/issues/223))
- Native Pencil homework supports reviewing interpreted marks before updating answers or writing drafts, with retained ink and explicit consent. ([#104](https://github.com/affromero/Sotto/pull/104), [#215](https://github.com/affromero/Sotto/pull/215), [#225](https://github.com/affromero/Sotto/pull/225))
- Speech options include Fish Audio and explicit local Piper speech and Whisper Small transcription. Admin defaults and local recovery controls use the selected provider. ([#218](https://github.com/affromero/Sotto/pull/218), [#193](https://github.com/affromero/Sotto/pull/193), [#195](https://github.com/affromero/Sotto/pull/195), [#232](https://github.com/affromero/Sotto/pull/232))
- Administrators can change Local and OpenAI-compatible endpoints, models, and credentials from Settings after onboarding. ([#144](https://github.com/affromero/Sotto/pull/144), closes [#143](https://github.com/affromero/Sotto/issues/143), reported by @srsatt) Thanks @srsatt.

### Fixed

- Desktop release assets retain all three platform manifests and valid installer references. Update notices compare stable versions numerically, and default desktop links follow the app version. ([#246](https://github.com/affromero/Sotto/pull/246))
- Class notes follow one reading order, and native light, dark, and larger-text layouts keep practice actions, settings, pairing forms, and white workbook paper readable. ([#222](https://github.com/affromero/Sotto/pull/222), [#238](https://github.com/affromero/Sotto/pull/238), closes [#221](https://github.com/affromero/Sotto/issues/221) and [#237](https://github.com/affromero/Sotto/issues/237))
- Practice distinguishes preparing, resumable, failed, and cancelled attempts, retaining server progress when the practice screen closes. ([#241](https://github.com/affromero/Sotto/pull/241), closes [#240](https://github.com/affromero/Sotto/issues/240))
- Listening supports seeking, replaying individual turns, and replaying one speaker. Closing an idle native Live screen releases only audio resources that it acquired. ([#230](https://github.com/affromero/Sotto/pull/230), [#242](https://github.com/affromero/Sotto/pull/242), closes [#239](https://github.com/affromero/Sotto/issues/239))
- Introduction repairs keep example references attached to the corrected material. ([#212](https://github.com/affromero/Sotto/pull/212), closes [#211](https://github.com/affromero/Sotto/issues/211), reported by @hardyyb2) Thanks @hardyyb2.
- Teaching reviews retain passage evidence, speaker attribution, and approved material during bounded correction. Reading vocabulary credit follows assessed passage evidence. ([#163](https://github.com/affromero/Sotto/pull/163), [#174](https://github.com/affromero/Sotto/pull/174), [#198](https://github.com/affromero/Sotto/pull/198), [#204](https://github.com/affromero/Sotto/pull/204), [#206](https://github.com/affromero/Sotto/pull/206))
- Class preparation and full practice keep durable failure outcomes and recovery state. Audio completion shares database-write admission without repeating completed speech generation. ([#120](https://github.com/affromero/Sotto/pull/120), [#148](https://github.com/affromero/Sotto/pull/148), [#178](https://github.com/affromero/Sotto/pull/178), [#228](https://github.com/affromero/Sotto/pull/228))
- Standalone web images retain the storage package required by their native lock dependency. Test arguments reach the web workspace, and offline speech qualification uses reproducible input while keeping the complete reference-sentence check. ([#235](https://github.com/affromero/Sotto/pull/235), [#236](https://github.com/affromero/Sotto/pull/236))

### Changed

- Source checks run in parallel, native checks select the affected surface, and production artifacts include digest-bound image measurements and runtime evidence. Guarded deployment preserves existing provider activation only with an explicit compatibility review. ([#219](https://github.com/affromero/Sotto/pull/219), [#234](https://github.com/affromero/Sotto/pull/234))
- Runtime images and CI use Node.js 24. Provider authority, dependency updates, and secret-scanning checks include the current reviewed fixes. ([#122](https://github.com/affromero/Sotto/pull/122), [#207](https://github.com/affromero/Sotto/pull/207), [#232](https://github.com/affromero/Sotto/pull/232), [#244](https://github.com/affromero/Sotto/pull/244))

### Upgrading

- Legacy course attachments saved only as filenames have no retained source text. Re-upload those files before preparing a class that uses them. Original-file retention applies to new uploads. ([#217](https://github.com/affromero/Sotto/pull/217), [#230](https://github.com/affromero/Sotto/pull/230))
- Back up PostgreSQL, retained uploads, and configuration before upgrading from 0.1.0. Use the supported self-host update flow so migrations, Sidedoor access conversion, and finalization run in the required order. Hosted blue-green deployments need a separate migration procedure when schema hashes differ. ([#148](https://github.com/affromero/Sotto/pull/148), [#217](https://github.com/affromero/Sotto/pull/217), [deployment guide](https://github.com/affromero/Sotto/blob/main/docs/03-self-host-deployment.md))
- Pin self-hosted web and worker images to the same verified source revision. The GitHub tag does not add SemVer image aliases; check the successful OSS publication for that revision. ([release guide](https://github.com/affromero/Sotto/blob/main/docs/releases.md))

## [0.1.0] - 2026-09-27

Sotto's first official GitHub release includes work from our first external contributor, Anton Sannikov (@asannikov).

Desktop installers are unsigned. The iOS and terminal clients remain available in source; this release does not publish an App Store build or separate terminal-client binaries.

### Added

- Self-hosted language practice with CEFR courses, class sessions, and your own AI providers. ([#3](https://github.com/affromero/Sotto/pull/3))
- Desktop host installers for macOS, Windows, and Linux, with versioned and commit-pinned download channels. ([#61](https://github.com/affromero/Sotto/pull/61))
- Native iPad course workspaces, class resume support, and shared loading states. ([`632ad8ee`](https://github.com/affromero/Sotto/commit/632ad8ee), [`b6fc3352`](https://github.com/affromero/Sotto/commit/b6fc3352))
- Release diagnostics for version metadata, download checks, log collection, and issue reports. ([`fbb67b5e`](https://github.com/affromero/Sotto/commit/fbb67b5e))

### Fixed

- Setup honors the learner's selected AI provider and passes it to curriculum generation. Speech settings load before lesson generation, ElevenLabs output works on lower plans, and setup includes Russian as a native language. ([#96](https://github.com/affromero/Sotto/pull/96)) Thanks @asannikov.
- Local model generation retains the configured endpoint after setup and during episode generation. ([#100](https://github.com/affromero/Sotto/pull/100), closes [#97](https://github.com/affromero/Sotto/issues/97))
- Class resume reports missing presentation material instead of regenerating the whole class. Web and iPad use the shared Sotto loading mark. ([`b6fc3352`](https://github.com/affromero/Sotto/commit/b6fc3352))
- Household access supports local Admin setup, shared passwords, remembered passkeys, and resumed sessions. ([#87](https://github.com/affromero/Sotto/pull/87), [#91](https://github.com/affromero/Sotto/pull/91))
- Self-hosted installation and updates preserve configuration, verify matching image revisions, and reject unhealthy startup. ([#61](https://github.com/affromero/Sotto/pull/61))

### Changed

- Manual releases validate versions, changelog notes, tags, and CI at the release commit before publishing. ([#101](https://github.com/affromero/Sotto/pull/101), closes [#98](https://github.com/affromero/Sotto/issues/98))
- Updated application dependencies and build actions, including aligned React and React DOM versions. ([#95](https://github.com/affromero/Sotto/pull/95), [#94](https://github.com/affromero/Sotto/pull/94))
