import SwiftUI

struct VocabularyRefillView: View {
    @EnvironmentObject private var model: SottoAppModel
    @Environment(\.scenePhase) private var scenePhase
    let courseId: String
    let sessionId: String?
    var focused = false
    var live = false
    var cyclingSaved = false
    var onReplay: (() -> Void)?
    let onContinue: (SottoPracticeStart) -> Void
    @State private var result: SottoVocabularyRefillResponse?
    @State private var checking = false
    @State private var opening = false
    @State private var advancing = false
    @State private var openFailed = false
    @State private var error: String?
    @State private var task: Task<Void, Never>?
    @State private var requestVersion = 0
    @State private var checkedOnce = false
    @State private var owner: SottoLearnerIdentity?

    private var swipe: Bool { focused || sessionId == nil }
    private var ready: Bool {
        guard let result else { return false }
        return result.status == "READY" || (swipe && result.status == "NOT_NEEDED" && result.nextSwipeId != nil)
    }
    private var saved: Bool { focused && sessionId != nil && result?.nextSwipeId != nil && !ready }
    private var feeNotice: String {
        sessionId == nil
            ? "Your model prepares the first set. Sotto shares recent words with it for automatic refills. Provider fees may apply."
            : "Preparing more words sends recent words to your model. Provider fees may apply."
    }

    var body: some View {
        Group {
            if result?.status != "NOT_NEEDED" || error != nil || swipe {
                VStack(alignment: .leading, spacing: 12) {
                    if opening {
                        ProgressView(advancing ? "Opening your next set automatically…" : "Opening your next words…")
                    } else {
                        if checking {
                            ProgressView(result == nil ? "Checking for more words…" : "Preparing new words…")
                            if advancing {
                                Text("Your next set opens automatically when ready.")
                                    .font(.callout).foregroundStyle(SottoTheme.muted)
                            }
                        }
                        if saved, result?.status == "AVAILABLE", !checking, error == nil {
                            Text("You’ve seen all your new words. Keep swiping without changing your review dates.")
                                .font(.callout).foregroundStyle(SottoTheme.muted)
                        }
                        if let result, ready || saved {
                            Button(openFailed ? "Retry opening words" : saved ? "Swipe saved words" : "Continue with new words") {
                                open(result)
                            }
                            .buttonStyle(.borderedProminent).tint(SottoTheme.primary).controlSize(.large)
                        } else if result?.status == "NOT_NEEDED" {
                            Text("Return to your dictionary to start another set.").foregroundStyle(SottoTheme.muted)
                        }
                        if result?.status == "FAILED" {
                            Text(result?.error ?? "New words could not be prepared.")
                                .font(.callout).foregroundStyle(SottoTheme.rose)
                        }
                        if let error { Text(error).font(.callout).foregroundStyle(SottoTheme.rose) }
                        if !checking && !openFailed {
                            if error != nil {
                                Button("Check new words") { check() }.buttonStyle(.bordered).controlSize(.large)
                            } else if result?.status == "AVAILABLE" || (result?.status == "FAILED" && result?.canRetry == true) {
                                Text(feeNotice)
                                    .font(.callout).foregroundStyle(SottoTheme.muted)
                                Button(result?.status == "AVAILABLE" ? "Prepare new words" : "Try again") {
                                    check(prepare: true, retry: result?.status == "FAILED")
                                }
                                .buttonStyle(.bordered).controlSize(.large)
                                .accessibilityHint(Text(feeNotice))
                            }
                        }
                    }
                    if let onReplay, opening || (!ready && !saved) || openFailed {
                        Button("Keep swiping these words") {
                            cancel()
                            onReplay()
                        }
                        .buttonStyle(.bordered).controlSize(.large)
                    }
                }
            }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { cancel(); return }
            if owner == nil, let client = model.makeClient() { owner = SottoLearnerIdentity(client) }
            let automatic = focused && live && !checkedOnce
            checkedOnce = true
            let mayPrepare = model.practiceStart?.allowsAutomaticVocabularyRefill == true
            check(prepare: automatic && !cyclingSaved && mayPrepare, automatic: automatic)
        }
        .onDisappear { cancel() }
    }

    private func cancel() {
        requestVersion += 1
        task?.cancel()
        task = nil
        checking = false
        opening = false
    }

    private func current(_ client: SottoAPIClient, version: Int) -> Bool {
        guard !Task.isCancelled, scenePhase == .active, requestVersion == version,
              owner == SottoLearnerIdentity(client), model.isCurrentLearningClient(client) else { return false }
        guard let sessionId else { return model.vocabularyCourseId == courseId }
        guard let session = model.practiceStart else { return false }
        return session.sessionId == sessionId && session.courseId == courseId && session.receipt != nil
            && session.profileId == client.profileId && session.courseNotesOnly != true
            && session.mode == SottoVocabularyMode.flashcards.rawValue && (session.focus == .swipe) == focused
    }

    private func check(prepare: Bool = false, retry: Bool = false, automatic: Bool = false) {
        cancel()
        let version = requestVersion
        guard let client = model.makeClient(), current(client, version: version) else { return }
        result = nil
        error = nil
        openFailed = false
        advancing = automatic
        checking = true
        task = Task {
            defer { if requestVersion == version { checking = false } }
            do {
                var value = try await client.vocabularyRefill(courseId: courseId, sessionId: sessionId)
                guard current(client, version: version) else { return }
                if (prepare && !retry && value.status == "AVAILABLE") || (retry && value.status == "FAILED" && value.canRetry) {
                    guard let request = value.request, request.triggerSessionId == sessionId else {
                        throw SottoAPIError.message("The refill request could not be verified.")
                    }
                    let store = VocabularyPendingStore(client: client, scope: "admission/\(courseId)")
                    guard try store.load(SottoVocabularyAdmission.self) == nil else {
                        throw SottoAPIError.message("Reopen vocabulary to resolve your saved attempt before preparing more words.")
                    }
                    result = value
                    value = try await client.prepareVocabularyRefill(courseId: courseId, request: request)
                }
                var polls = 0
                while current(client, version: version) {
                    if value.status == "READY" { _ = try value.continuation() }
                    if swipe && (value.status == "READY" || value.nextSwipeId != nil) {
                        _ = try value.swipeContinuation(after: sessionId)
                    }
                    result = value
                    if automatic && focused && (ready || (cyclingSaved && saved)) {
                        open(value, automatic: true)
                        return
                    }
                    guard value.status == "PENDING" else { return }
                    guard polls < 180 else {
                        throw SottoAPIError.message("New words are still preparing. Check their status again.")
                    }
                    try await Task.sleep(for: .seconds(2))
                    guard current(client, version: version) else { return }
                    value = try await client.vocabularyRefill(courseId: courseId, sessionId: sessionId)
                    polls += 1
                }
            } catch {
                guard current(client, version: version) else { return }
                self.error = error.localizedDescription
            }
        }
    }

    private func open(_ value: SottoVocabularyRefillResponse, automatic: Bool = false) {
        guard !opening, let client = model.makeClient(), current(client, version: requestVersion) else { return }
        cancel()
        let version = requestVersion
        opening = true
        advancing = automatic
        error = nil
        openFailed = false
        task = Task {
            defer { if requestVersion == version { opening = false } }
            guard current(client, version: version) else { return }
            let store = VocabularyPendingStore(client: client, scope: "admission/\(courseId)")
            do {
                let requestId: UUID
                let wordIds: [String]
                if swipe {
                    requestId = try value.swipeContinuation(after: sessionId)
                    wordIds = []
                } else {
                    (requestId, wordIds) = try value.continuation()
                }
                let request = SottoVocabularyAdmission(requestId: requestId.uuidString.lowercased(),
                    mode: .flashcards, wordIds: swipe ? nil : wordIds, focus: swipe ? .swipe : nil)
                try store.save(request)
                let session = try await model.startVocabularyStudy(courseId: courseId, mode: .flashcards,
                    requestId: requestId, wordIds: wordIds, focus: request.focus)
                guard current(client, version: version) else { return }
                guard try store.load(SottoVocabularyAdmission.self) == request else {
                    throw SottoAPIError.message("The saved vocabulary request changed. Reopen vocabulary to continue.")
                }
                try store.clear()
                onContinue(session)
            } catch {
                guard current(client, version: version) else { return }
                openFailed = true
                self.error = error.localizedDescription
            }
        }
    }
}
