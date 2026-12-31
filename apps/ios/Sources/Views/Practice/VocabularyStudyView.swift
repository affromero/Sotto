import SwiftUI

struct VocabularyStudyView<Context: View>: View {
    @EnvironmentObject private var model: SottoAppModel
    @Environment(\.sottoLayout) private var layout
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ObservedObject var progress: LearningProgressStore
    @Binding var blocksDismissal: Bool
    @Binding var draftDurable: Bool
    let start: SottoPracticeStart
    let activityOwner: SottoLearnerIdentity?
    let closing: Bool
    let closeError: String?
    @ViewBuilder var context: () -> Context
    @State private var hasRoomForRatings = true
    @State private var index = 0
    @State private var drafts: [String: String] = [:]
    @State private var pending: SottoVocabularyAction?
    @State private var restored = false
    @State private var busy = false
    @State private var error: String?
    @State private var conflict = false
    @State private var confirmingReload = false
    @State private var recoveredDrafts = false
    @State private var draftStorageFailed = false
    @State private var lastMeaning = false
    @State private var live = false
    @State private var pauseAfterSet = false
    @State private var recapReady = false
    @AccessibilityFocusState private var promptFocused: Bool
    @AccessibilityFocusState private var correctionFocused: Bool
    @State private var practice: VocabularyExtraPractice.Kind?
    @State private var actionTask: Task<Void, Never>?

    private var session: SottoPracticeStart {
        model.practiceStart?.sessionId == start.sessionId ? (model.practiceStart ?? start) : start
    }
    private var mode: SottoVocabularyMode? { SottoVocabularyMode(rawValue: session.mode ?? "") }
    private var cards: [SottoVocabularyCard] { session.cards ?? [] }
    private var actionScope: String { "action/\(start.courseId ?? "")/\(start.sessionId)" }
    private var draftScope: String { "draft/\(start.courseId ?? "")/\(start.sessionId)" }
    private var locked: Bool { closing || busy || !restored || conflict || recoveredDrafts || draftStorageFailed }
    private var canRate: Bool { session.selfRatingSupported == true && !locked && pending == nil }
    private var misses: [SottoVocabularyFeedback] {
        if session.focus == .swipe { return model.vocabularyMisses(for: session) }
        return cards.compactMap(\.feedback).filter { mode == .flashcards ? $0.selfRating == "UNKNOWN" : $0.correct == false }
    }

    private var dockedCard: SottoVocabularyCard? {
        guard hasRoomForRatings, dynamicTypeSize <= .xLarge, restored,
              mode == .flashcards, practice == nil, session.receipt == nil,
              cards.indices.contains(index), cards[index].feedback == nil,
              !conflict, !recoveredDrafts, !draftStorageFailed, pending == nil || busy else { return nil }
        return cards[index]
    }

    private var pageInset: CGFloat { layout == .compact ? 16 : 24 }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                context()
                study
                if let closeError { Text(closeError).foregroundStyle(SottoTheme.rose) }
            }
            .padding(pageInset)
            .frame(maxWidth: 670, alignment: .leading)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let dockedCard {
                ratingActions(dockedCard)
                    .padding(.horizontal, pageInset)
                    .padding(.vertical, 12)
                    .frame(maxWidth: 670)
                    .background(SottoTheme.paper)
            }
        }
        .onGeometryChange(for: Bool.self) { $0.size.height >= 540 } action: { hasRoomForRatings = $0 }
    }

    private var study: some View {
        VStack(alignment: .leading, spacing: 16) {
            if mode == nil {
                Text("This vocabulary mode is not supported by this version of the app.")
            } else if !restored {
                if error == nil { ProgressView("Checking saved work…") }
                else { Button("Retry loading saved work") { restore() }.buttonStyle(SottoSecondaryButtonStyle()) }
            } else if let practice {
                let words = practice == .recall && !misses.isEmpty ? misses : cards.compactMap(\.feedback)
                VocabularyExtraPractice(session: session, words: words, kind: practice) { self.practice = nil }
            } else if let receipt = session.receipt, pending == nil, !locked, !lastMeaning {
                VStack(alignment: .leading, spacing: 16) {
                    recap(receipt)
                }
                .task {
                    guard live, !pauseAfterSet, session.focus == .swipe else { return }
                    // Skip flashing the previous results while a ready batch opens.
                    do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
                    recapReady = true
                }
            } else if cards.indices.contains(index) {
                activeCard(cards[index])
            } else {
                Text("This vocabulary session could not be read. Reopen it to try again.")
            }
            recovery.buttonStyle(SottoSecondaryButtonStyle()).controlSize(.large)
        }
        .task { if !restored { restore() } }
        .onDisappear { actionTask?.cancel() }
        .onChange(of: busy) { _, _ in blocksDismissal = busy || draftStorageFailed }
        .onChange(of: draftStorageFailed) { _, _ in
            blocksDismissal = busy || draftStorageFailed
            draftDurable = !draftStorageFailed
        }
        .confirmationDialog("Load saved progress?", isPresented: $confirmingReload, titleVisibility: .visible) {
            Button("Load saved progress") { Task { await reload(resolveAction: true) } }
            Button("Keep this screen", role: .cancel) {}
        } message: {
            Text("This replaces the drafts on this screen with the latest saved work and resolves the pending response.")
        }
    }

    @ViewBuilder
    private func recap(_ receipt: SottoVocabularyReceipt) -> some View {
        let showDetails = session.focus != .swipe || !live || pauseAfterSet || recapReady
        if showDetails {
            Text(session.focus == .swipe ? "This set" : "Session complete")
                .font(.title2.bold()).accessibilityAddTraits(.isHeader)
        }
        if mode == .flashcards {
            if showDetails {
                if let summary = session.ratingSummary {
                    Text("\(summary.known) known · \(summary.unknown) still learning")
                    if summary.studied > 0 { Text("\(summary.studied) previously studied without a rating.") }
                } else {
                    Text("\(receipt.studied) words studied.")
                }
                if session.practiceOnly == true { Text("Your review dates stayed the same.").foregroundStyle(SottoTheme.muted) }
            }
            if session.courseNotesOnly != true, let courseId = session.courseId {
                VocabularyRefillView(courseId: courseId, sessionId: session.sessionId,
                    focused: session.focus == .swipe, live: live && !pauseAfterSet,
                    cyclingSaved: model.isCyclingSavedWords(for: session),
                    onReplay: session.focus == .swipe ? { beginPractice(.swipe) } : nil) { next in
                        guard !closing, model.practiceStart?.sessionId == session.sessionId else { return }
                        if session.focus == .swipe {
                            model.continueVocabularyStudy(next, from: session)
                        } else {
                            model.presentVocabularyStudy(next, courseId: courseId)
                        }
                    }
            }
        } else {
            Text("\(receipt.correct) of \(receipt.total) correct this round")
            if !misses.isEmpty {
                Text("Practice missed words now. Come back later to see what you remember.")
                    .foregroundStyle(SottoTheme.muted)
            }
        }
        if showDetails && !cards.isEmpty {
            Button(misses.isEmpty ? "Test yourself again" : "Practice \(misses.count) \(misses.count == 1 ? "word" : "words") again") {
                beginPractice(.recall)
            }
            .buttonStyle(.bordered).tint(SottoTheme.primary).controlSize(.large)
        }
        if showDetails && !misses.isEmpty {
            Text(session.focus == .swipe ? "Recent words to revisit" : "Words to revisit")
                .font(.headline).accessibilityAddTraits(.isHeader)
            ForEach(Array(misses.enumerated()), id: \.offset) { _, feedback in
                VStack(alignment: .leading, spacing: 4) {
                    Text(feedback.lemma).font(.headline)
                    Text(feedback.meaning).foregroundStyle(SottoTheme.muted)
                }
            }
        }
    }

    private func beginPractice(_ kind: VocabularyExtraPractice.Kind) {
        guard !locked, pending == nil else { return }
        if session.receipt != nil { live = false }
        practice = kind
    }

    @ViewBuilder
    private func activeCard(_ card: SottoVocabularyCard) -> some View {
        let reviewed = cards.filter { $0.feedback != nil }.count
        HStack {
            Label(mode?.title ?? "Vocabulary", systemImage: mode == .flashcards ? "rectangle.stack.fill" : "textformat")
                .font(.headline).foregroundStyle(SottoTheme.primary)
            Spacer()
            Text("\(index + 1) / \(cards.count)").font(.headline.monospacedDigit())
                .foregroundStyle(SottoTheme.muted)
                .fixedSize(horizontal: true, vertical: false)
                .accessibilityLabel("Word \(index + 1) of \(cards.count)")
        }
        ProgressView(value: Double(reviewed), total: Double(cards.count))
            .tint(SottoTheme.primary)
            .scaleEffect(x: 1, y: 1.8)
            .frame(height: 8)
            .accessibilityLabel("Words reviewed")
            .accessibilityValue("\(reviewed) of \(cards.count)")
        if session.practiceOnly == true {
            Text("Swipe through familiar words. Your review dates stay the same.")
                .font(.callout).foregroundStyle(SottoTheme.muted)
        }
        VocabularyCardSurface(canSwipe: mode == .flashcards && card.feedback == nil && canRate,
                              rate: { rate(card, known: $0) }) {
            if card.feedback == nil {
                Text(mode == .word ? "Find the word" : mode == .flashcards ? "Meet this word" : "What does this mean?")
                    .font(.callout.weight(.medium)).foregroundStyle(SottoTheme.muted)
            }
            Text(card.prompt)
                .font(.system(mode == .listening ? .title2 : .largeTitle, design: .serif, weight: .semibold))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .foregroundStyle(SottoTheme.ink).textSelection(.enabled)
                .accessibilityAddTraits(.isHeader)
                .accessibilityValue("Word \(index + 1) of \(cards.count)")
                .accessibilityFocused($promptFocused)
                .onAppear { promptFocused = card.feedback == nil }
            if mode != .word || card.feedback != nil {
                VocabularyPronunciation(path: "/api/v1/practice/\(start.sessionId)/vocabulary/\(card.id)/audio")
            }
            if mode == .flashcards {
                VocabularyExamplesView(sessionId: start.sessionId, cardId: card.id, revealed: card.feedback != nil)
            }
            if let feedback = card.feedback {
                correction(feedback)
                let next = cards.firstIndex(where: { $0.feedback == nil })
                if !lastMeaning || !pauseAfterSet {
                    Button {
                        if lastMeaning { lastMeaning = false }
                        else if let next { index = next }
                        else { submit("COMPLETE", card: card) }
                    } label: {
                        Text(next != nil || lastMeaning ? "Next word" : "Finish session").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent).tint(SottoTheme.primary).controlSize(.large)
                    .disabled(locked || pending != nil)
                }
                if lastMeaning {
                    Button("See results") {
                        live = false
                        lastMeaning = false
                    }
                    .buttonStyle(.bordered).controlSize(.large)
                    .disabled(locked || pending != nil)
                }
            } else if mode == .flashcards {
                if session.selfRatingSupported != true {
                    Text("Update your Sotto server to use flashcard ratings.")
                        .font(.callout).foregroundStyle(SottoTheme.rose)
                }
            } else if let mode {
                VocabularyRecallControls(mode: mode, answer: Binding(
                    get: { drafts[card.id] ?? "" },
                    set: { value in
                        guard !locked, pending == nil else { return }
                        drafts[card.id] = String(value.prefix(1000))
                        saveDrafts()
                    }
                ), check: { submit("ANSWER", card: card) }, reveal: { submit("REVEAL", card: card) })
                .disabled(locked || pending != nil)
            }
        }
        .id(card.id)
        if mode == .flashcards, card.feedback == nil, dockedCard == nil, pending == nil {
            ratingActions(card)
        }
        if canRate && session.focus == .swipe && card.feedback == nil && !misses.isEmpty {
            Button("Recall \(misses.count) \(misses.count == 1 ? "word" : "words")") { beginPractice(.recall) }
                .buttonStyle(.bordered).controlSize(.large)
        }
        if session.focus == .swipe, session.receipt == nil, session.selfRatingSupported == true {
            Toggle("Pause after this set", isOn: $pauseAfterSet)
                .font(.callout)
                .tint(SottoTheme.primary)
                .frame(minHeight: 44)
                .disabled(locked)
                .accessibilityHint("Show results without opening another set or requesting more words.")
        }
    }

    private func ratingActions(_ card: SottoVocabularyCard) -> some View {
        VStack(spacing: 10) {
            VocabularyRatingButtons { known in rate(card, known: known) }.disabled(!canRate)
            Text("Swipe left to reveal and mark as still learning, or right if you know it.")
                .font(.subheadline).foregroundStyle(SottoTheme.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private func correction(_ feedback: SottoVocabularyFeedback) -> some View {
        let flashcard = mode == .flashcards
        let positive = flashcard ? feedback.selfRating == "KNOWN" : feedback.correct == true
        let answer = mode == .word ? feedback.lemma : feedback.meaning
        Divider()
        Text(flashcard ? (positive ? "Known" : feedback.selfRating == "UNKNOWN" ? "Still learning" : "Meaning")
             : positive ? "Recalled" : "Keep practicing")
            .font(.headline).foregroundStyle(positive ? SottoTheme.success : SottoTheme.amber)
            .accessibilityValue(answer)
            .accessibilityFocused($correctionFocused)
            .onAppear { correctionFocused = true }
        if feedback.outcome == "ANSWERED", feedback.answer != answer {
            VStack(alignment: .leading, spacing: 4) {
                Text("Your answer").font(.subheadline).foregroundStyle(SottoTheme.muted)
                Text(feedback.answer)
            }
        }
        if mode == .listening { Text(feedback.lemma).font(.title3) }
        Text(answer).font(.title2.weight(.medium)).foregroundStyle(SottoTheme.ink).textSelection(.enabled)
        if !flashcard && mode != .word {
            let alternatives = (feedback.acceptedMeanings ?? []).filter { $0 != answer && $0 != feedback.answer }
            if !alternatives.isEmpty {
                VStack(spacing: 4) {
                    Text("Also accepted").font(.subheadline).foregroundStyle(SottoTheme.muted)
                    Text(alternatives.joined(separator: " · ")).font(.callout)
                }
            }
        }
        if feedback.scheduleUnchanged == true {
            Text(flashcard ? "Your review date stayed the same." : "Another review already set the next date.")
                .font(.callout).foregroundStyle(SottoTheme.muted)
        } else if feedback.outcome == "REVEALED" && !flashcard {
            Text("Revealing an answer schedules more practice.").font(.callout).foregroundStyle(SottoTheme.muted)
        } else if feedback.selfRating == "UNKNOWN" {
            Text("Say the word and its meaning together.").font(.callout).foregroundStyle(SottoTheme.muted)
        }
    }

    @ViewBuilder
    private var recovery: some View {
        if busy { ProgressView("Saving…") }
        if let pending, !busy, cards.indices.contains(index) {
            Button("Retry saved response") {
                submit(pending.action, card: cards[index], rating: pending.rating, retry: true)
            }
            .buttonStyle(.borderedProminent).controlSize(.large)
            .disabled(locked)
        }
        if conflict {
            Button("Check saved progress") { confirmingReload = true }.disabled(busy)
        }
        if recoveredDrafts {
            Text("This device has a draft that differs from the latest saved work.")
            Button("Use this device’s draft") { progress.resume(); recoveredDrafts = false; saveDrafts() }
            Button("Use the server draft") { Task { await reload(resolveAction: false) } }
        }
        if draftStorageFailed {
            Button("Retry saving this draft") { progress.resume(); saveDrafts() }
            Button("Discard this draft", role: .destructive) { Task { await reload(resolveAction: false) } }
        }
        if let error { Text(error).foregroundStyle(SottoTheme.rose) }
        LearningSaveFailureView(progress: progress)
    }

    private func current(_ client: SottoAPIClient) -> Bool {
        !Task.isCancelled && model.isCurrentLearningClient(client) &&
        activityOwner == SottoLearnerIdentity(client) && model.practiceStart?.sessionId == start.sessionId &&
        client.profileId == start.profileId && start.courseId == model.practiceStart?.courseId
    }

    private func verified(_ response: SottoPracticeStart, client: SottoAPIClient) -> Bool {
        guard let courseId = start.courseId else { return false }
        return response.isValidVocabularyStudy(courseId: courseId, profileId: client.profileId, sessionId: start.sessionId)
            && response.mode == start.mode && response.focus == start.focus && response.practiceOnly == start.practiceOnly
            && (response.courseNotesOnly == true) == (start.courseNotesOnly == true)
            && response.cards?.map(\.id) == cards.map(\.id)
    }

    private func restore() {
        guard let client = model.makeClient(), current(client), verified(session, client: client) else {
            error = "The learner or saved session changed. Reopen vocabulary to continue."
            return
        }
        live = session.receipt == nil
        let saved = session.writingDrafts ?? [:]
        drafts = saved
        index = cards.firstIndex(where: { $0.feedback == nil }) ?? max(0, cards.count - 1)
        do {
            // Resuming the verified successor can resolve a lost swipe admission reply.
            if session.focus == .swipe, let courseId = session.courseId {
                let admission = VocabularyPendingStore(client: client, scope: "admission/\(courseId)")
                if let request = try admission.load(SottoVocabularyAdmission.self),
                   request.requestId == session.sessionId, request.focus == .swipe, request.mode == .flashcards,
                   request.wordIds == nil, request.courseNotesOnly != true {
                    try admission.clear()
                }
            }
            pending = try VocabularyPendingStore(client: client, scope: actionScope).load(SottoVocabularyAction.self)
            // A recovered rating confirms that word only. The previous pause choice is not stored.
            if session.focus == .swipe, pending?.action == "RATE" { pauseAfterSet = true }
            if let itemId = pending?.itemId {
                guard let savedIndex = cards.firstIndex(where: { $0.id == itemId }) else {
                    throw SottoAPIError.message("This saved response belongs to a different card.")
                }
                index = savedIndex
            }
            let storedDraft = VocabularyPendingStore(client: client, scope: draftScope)
            if let local = try storedDraft.load([String: String].self) {
                if local != saved { drafts = local; recoveredDrafts = true }
                else {
                    try storedDraft.clear()
                    if progress.isSuspended, let revision = session.progressRevision {
                        progress.replacePendingWithServerRevision(revision)
                    }
                }
            }
            restored = true
            error = nil
        } catch { self.error = error.localizedDescription }
    }

    private func saveDrafts() {
        guard mode != .flashcards, let client = model.makeClient(), current(client) else { return }
        do {
            try VocabularyPendingStore(client: client, scope: draftScope).replace(drafts)
            draftStorageFailed = false
            error = nil
            progress.update(answers: [:], writingDrafts: drafts)
        } catch { draftStorageFailed = true; self.error = error.localizedDescription }
    }

    private func rate(_ card: SottoVocabularyCard, known: Bool) {
        guard canRate, card.feedback == nil else { return }
        submit("RATE", card: card, rating: known ? "KNOWN" : "UNKNOWN")
    }

    private func submit(_ action: String, card: SottoVocabularyCard, rating: String? = nil, retry: Bool = false) {
        guard !locked, retry == (pending != nil), cards.indices.contains(index), cards[index].id == card.id,
              let client = model.makeClient(), current(client) else { return }
        busy = true
        error = nil
        actionTask = Task {
            defer { busy = false }
            let store = VocabularyPendingStore(client: client, scope: actionScope)
            do {
                let revision = try await progress.flushRevision()
                guard current(client) else { return }
                let input = pending ?? SottoVocabularyAction(action: action, expectedRevision: revision,
                    itemId: action == "COMPLETE" ? nil : card.id,
                    answer: action == "ANSWER" ? (drafts[card.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines) : nil,
                    rating: action == "RATE" ? rating : nil)
                try store.save(input)
                pending = input
                let response = try await client.vocabularyAction(sessionId: start.sessionId, action: input)
                guard current(client) else { return }
                guard verified(response, client: client), let revision = response.progressRevision,
                      revision > input.expectedRevision, confirmed(input, in: response) else {
                    throw SottoAPIError.message("The saved vocabulary response could not be verified. Retry the same response.")
                }
                guard try store.load(SottoVocabularyAction.self) == input else {
                    throw SottoAPIError.message("The saved response changed. Reopen vocabulary to check it.")
                }
                try VocabularyPendingStore(client: client, scope: draftScope).clear()
                try store.clear()
                progress.acceptRevision(revision)
                drafts = response.writingDrafts ?? drafts
                if response.focus == .swipe, response.receipt != nil {
                    live = live && session.finishesSwipe(input, resultingRevision: revision)
                }
                model.practiceStart = response
                if input.action == "RATE", input.rating == "KNOWN",
                   let next = response.cards?.firstIndex(where: { $0.feedback == nil }) {
                    index = next
                }
                lastMeaning = live && input.rating == "UNKNOWN" && response.focus == .swipe && response.receipt != nil
                pending = nil
                error = nil
            } catch let failure as SottoAPIError {
                guard current(client) else { return }
                if case let .http(status, _) = failure {
                    if status == 409 { conflict = true }
                    else if [400, 422].contains(status), let pending {
                        do {
                            if try store.load(SottoVocabularyAction.self) == pending {
                                try store.clear()
                                self.pending = nil
                            }
                        } catch { self.error = error.localizedDescription; return }
                    }
                }
                error = failure.localizedDescription
            } catch {
                if current(client) { self.error = error.localizedDescription }
            }
        }
    }

    private func confirmed(_ input: SottoVocabularyAction, in response: SottoPracticeStart) -> Bool {
        if input.action == "COMPLETE" { return response.receipt != nil }
        guard let feedback = response.cards?.first(where: { $0.id == input.itemId })?.feedback else { return false }
        switch input.action {
        case "RATE":
            if response.focus == .swipe, response.cards?.allSatisfy({ $0.feedback != nil }) == true,
               response.receipt == nil { return false }
            return feedback.outcome == "STUDIED" && feedback.selfRating == input.rating
        case "ANSWER": return feedback.outcome == "ANSWERED" && feedback.answer == input.answer
        case "REVEAL": return feedback.outcome == "REVEALED" || (mode == .flashcards && feedback.outcome == "STUDIED")
        default: return false
        }
    }

    private func reload(resolveAction: Bool) async {
        guard !busy, let client = model.makeClient(), current(client) else { return }
        busy = true
        defer { busy = false }
        await progress.suspend()
        do {
            guard current(client) else { throw CancellationError() }
            let latest = try await client.fetchPractice(sessionId: start.sessionId)
            guard current(client) else { throw CancellationError() }
            guard verified(latest, client: client), let revision = latest.progressRevision else {
                throw SottoAPIError.message("The saved vocabulary session could not be read.")
            }
            let store = VocabularyPendingStore(client: client, scope: actionScope)
            guard try store.load(SottoVocabularyAction.self) == pending else {
                throw SottoAPIError.message("The saved response changed. Reopen vocabulary to check it.")
            }
            try VocabularyPendingStore(client: client, scope: draftScope).clear()
            if resolveAction {
                try store.clear()
                pending = nil
                conflict = false
            }
            progress.replacePendingWithServerRevision(revision)
            drafts = latest.writingDrafts ?? [:]
            recoveredDrafts = false
            draftStorageFailed = false
            model.practiceStart = latest
            if pending == nil {
                let restoredCards = latest.cards ?? []
                index = restoredCards.firstIndex(where: { $0.feedback == nil }) ?? max(0, restoredCards.count - 1)
            }
            if latest.receipt != nil { live = false }
            error = nil
        } catch {
            progress.resumeWithoutSaving()
            if current(client) { self.error = error.localizedDescription }
        }
    }
}
