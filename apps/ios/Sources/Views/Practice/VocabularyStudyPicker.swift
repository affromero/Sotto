import SwiftUI

private let swipeFeeNotice = "After your last new word, Sotto automatically sends recent words to your configured model for more. Provider fees may apply."

extension SottoVocabularyMode {
    func customPracticeFocus(courseNotesOnly: Bool, selected: Set<String>) -> SottoVocabularyFocus? {
        self == .flashcards && !courseNotesOnly && selected.isEmpty ? .swipe : nil
    }
}

struct VocabularyStudyPicker: View {
    @EnvironmentObject private var model: SottoAppModel
    @Environment(\.dismiss) private var dismiss
    let courseId: String
    let onAdmitted: (SottoPracticeStart) -> Void

    @State private var mode: SottoVocabularyMode = .meaning
    @State private var preferredReview: SottoVocabularyMode = .meaning
    @State private var selected: Set<String> = []
    @State private var query: VocabularyDictionaryQuery
    @State private var dictionary: SottoDictionary?
    @State private var focusSearch = false
    @State private var editingWord: SottoDictionaryWord?
    @State private var courseTotal: Int?
    @State private var resumeSessionId: String?
    @State private var dictionaryError: String?
    @State private var pending: SottoVocabularyAdmission?
    @State private var pendingSessions: [String] = []
    @State private var restoredOwner: SottoLearnerIdentity?
    @State private var unavailableSession: String?
    @State private var confirmingDiscard = false
    @State private var busy = false
    @State private var error: String?

    init(courseId: String, initialCourseNotesOnly: Bool = false, onAdmitted: @escaping (SottoPracticeStart) -> Void) {
        self.courseId = courseId
        self.onAdmitted = onAdmitted
        _query = State(initialValue: VocabularyDictionaryQuery(courseNotesOnly: initialCourseNotesOnly))
    }

    private var courseTitle: String {
        guard let course = model.courses.first(where: { $0.id == courseId }) else { return "Vocabulary" }
        let name = course.curriculum?.title ?? languageName(course.targetLang)
        return "\(name) · \(course.currentLevel)"
    }

    private var disabled: Bool {
        busy || pending != nil || restoredOwner == nil || restoredOwner != model.courseRefreshIdentity
    }

    private var hasStudyWords: Bool {
        dictionary?.counts.hasStudyWords ?? (courseTotal != 0)
    }

    private var customFocus: SottoVocabularyFocus? {
        mode.customPracticeFocus(courseNotesOnly: query.courseNotesOnly, selected: selected)
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { scroll in
                studyForm
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Close") { dismiss() }.disabled(busy)
                        }
                        if dictionary != nil {
                            ToolbarItem(placement: .topBarTrailing) {
                                Button("Dictionary") {
                                    scroll.scrollTo(VocabularyDictionaryView.searchAnchor, anchor: .top)
                                    focusSearch = true
                                }
                                .disabled(busy)
                                .accessibilityHint("Jump to your saved words and search for a meaning.")
                            }
                        }
                    }
            }
            .navigationTitle("Vocabulary")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(busy)
            .navigationDestination(item: $editingWord) { word in
                VocabularyMeaningEditor(courseId: courseId, word: word) {
                    editingWord = nil
                    query.refresh += 1
                }
            }
            .task { restorePending() }
            .task(id: query) { await loadDictionary(query) }
            .onChange(of: query.courseNotesOnly) { _, notes in
                resumeSessionId = nil
                if notes { selected.removeAll() }
            }
            .onChange(of: selected) { _, next in
                if !next.isEmpty { query.courseNotesOnly = false }
            }
            .confirmationDialog("Discard this saved attempt?", isPresented: $confirmingDiscard,
                                titleVisibility: .visible) {
                Button("Discard saved attempt", role: .destructive, action: discardPending)
                Button("Keep saved attempt", role: .cancel) {}
            } message: {
                Text("This removes the request from this device. You won’t be able to retry it here. Any session already created on your server stays saved.")
            }
            .confirmationDialog("Remove saved local work?", isPresented: Binding(
                get: { unavailableSession != nil }, set: { if !$0 { unavailableSession = nil } }
            ), titleVisibility: .visible, presenting: unavailableSession) { sessionId in
                Button("Remove local work", role: .destructive) { removeUnavailable(sessionId) }
                Button("Keep local work", role: .cancel) {}
            } message: { _ in
                Text("This session is no longer available on the server. Removing its local response and draft cannot be undone.")
            }
        }
        .tint(SottoTheme.primary)
    }

    private var studyForm: some View {
        Form {
            if let error {
                Section {
                    Text(error).foregroundStyle(SottoTheme.rose)
                    if restoredOwner == nil { Button("Check saved work", action: restorePending) }
                }
            }

            if let pending {
                Section("Saved attempt") {
                    Text("\(courseTitle) · \(pending.mode.title)")
                    Button { Task { await start() } } label: {
                        Text("Retry saved attempt").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(SottoPrimaryButtonStyle())
                    Button("Discard saved attempt", role: .destructive) { confirmingDiscard = true }
                }
                .disabled(busy || restoredOwner == nil)
            }

            if busy { ProgressView("Opening vocabulary…") }
            savedSessions

            if let dictionary {
                Section {
                    VocabularyStudyOverview(
                        courseTitle: courseTitle, counts: dictionary.counts, total: courseTotal,
                        courseNotesOnly: query.courseNotesOnly,
                        onStart: { focus in Task { await start(focus: focus) } }
                    )
                    .disabled(disabled)
                    if !hasStudyWords, !query.courseNotesOnly, pending == nil,
                       !dictionary.materials.contains(where: { ["PENDING", "ACTIVE"].contains($0.status) }) {
                        VocabularyRefillView(courseId: courseId, sessionId: nil, onContinue: admit)
                            .disabled(disabled)
                    }
                }
                customPractice
            } else if dictionaryError == nil {
                ProgressView("Loading dictionary")
            }
            if let dictionaryError {
                Section {
                    Text(dictionaryError).foregroundStyle(SottoTheme.rose)
                    Button("Retry dictionary") { query.refresh += 1 }
                }
            }
            if let dictionary {
                VocabularyDictionaryView(
                    courseId: courseId, dictionary: dictionary,
                    selected: $selected, query: $query, focusSearch: $focusSearch, disabled: disabled,
                    onEdit: { editingWord = $0 },
                    onSupportSaved: {
                        preferredReview = preferredMode($0)
                        mode = preferredReview
                    }
                )
            }
        }
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .background(SottoTheme.paper)
        .safeAreaInset(edge: .bottom) { selectionActions }
    }

    @ViewBuilder private var savedSessions: some View {
        let local = pendingSessions.filter { !query.courseNotesOnly || $0 == resumeSessionId }
        if !local.isEmpty {
            Section("Saved responses to check") {
                ForEach(Array(local.enumerated()), id: \.element) { index, id in
                    Button("Resume vocabulary study") { Task { await resume(id) } }
                        .accessibilityValue("Saved response \(index + 1) of \(local.count)")
                }
            }
            .disabled(busy)
        }
        if let id = resumeSessionId, !local.contains(id), id != pending?.requestId {
            Button("Resume vocabulary study", systemImage: "play.circle") { Task { await resume(id) } }
                .disabled(busy)
        }
    }

    private var customPractice: some View {
        Section("Custom practice") {
            Toggle("Course notes only", isOn: $query.courseNotesOnly)
            if query.courseNotesOnly {
                Text("Practice only words from saved notes and uploaded materials.")
                    .font(.callout).foregroundStyle(SottoTheme.muted)
            }
            Picker("Practice mode", selection: $mode) {
                ForEach(SottoVocabularyMode.allCases) { option in
                    Text(option.title).tag(option)
                }
            }
            .pickerStyle(.menu)
            if selected.isEmpty && hasStudyWords {
                if customFocus == .swipe {
                    Text(swipeFeeNotice)
                        .font(.subheadline).foregroundStyle(SottoTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Button {
                    Task { await start() }
                } label: {
                    Label(query.courseNotesOnly ? "Practice course notes" : "Start practice", systemImage: "play.fill")
                        .font(.body.weight(.medium))
                        .frame(minHeight: 44)
                }
                .accessibilityHint(Text(swipeFeeNotice), isEnabled: customFocus == .swipe)
            }
        }
        .disabled(disabled)
    }

    @ViewBuilder private var selectionActions: some View {
        if hasStudyWords && !selected.isEmpty && pending == nil {
            SottoAdaptiveStack(verticalAlignment: .center, spacing: 8) {
                Button {
                    Task { await start() }
                } label: {
                    Text("Practice selection (\(selected.count))")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(SottoPrimaryButtonStyle())
                .accessibilityHint(mode.title)
                Button("Clear selection") { selected.removeAll() }
                    .frame(minHeight: 44)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
            .background(.regularMaterial)
            .disabled(disabled)
        }
    }

    private func preferredMode(_ support: String?) -> SottoVocabularyMode {
        switch support {
        case "WORD_RECALL": return .word
        case "LISTENING_RECOGNITION": return .listening
        default: return .meaning
        }
    }

    private func loadDictionary(_ request: VocabularyDictionaryQuery) async {
        guard let client = model.makeClient() else { return }
        do {
            if !request.search.isEmpty { try await Task.sleep(for: .milliseconds(200)) }
            repeat {
                let result = try await client.vocabularyDictionary(
                    courseId: courseId, search: String(request.search.prefix(100)),
                    state: request.filter, page: request.page, courseNotesOnly: request.courseNotesOnly
                )
                guard !Task.isCancelled, request == query, model.isCurrentLearningClient(client) else { return }
                preferredReview = preferredMode(result.vocabularySupport)
                if dictionary == nil && pending == nil { mode = preferredReview }
                courseTotal = result.counts.total ?? (request.isFiltered ? courseTotal : result.total)
                dictionary = result
                resumeSessionId = result.resumeSessionId
                dictionaryError = nil
                guard result.materials.contains(where: { ["PENDING", "ACTIVE"].contains($0.status) }) else { return }
                try await Task.sleep(for: .seconds(4))
            } while !Task.isCancelled
        } catch {
            guard !Task.isCancelled, request == query, model.isCurrentLearningClient(client) else { return }
            dictionaryError = error.localizedDescription
        }
    }

    private func admission(focus: SottoVocabularyFocus?) -> SottoVocabularyAdmission {
        let requestId = UUID().uuidString.lowercased()
        if let focus {
            let quickMode = focus == .swipe ? SottoVocabularyMode.flashcards : preferredReview
            return SottoVocabularyAdmission(requestId: requestId, mode: quickMode, focus: focus)
        }
        let notes = query.courseNotesOnly
        return SottoVocabularyAdmission(
            requestId: requestId, mode: mode,
            wordIds: notes || selected.isEmpty ? nil : selected.sorted(),
            courseNotesOnly: notes ? true : nil,
            focus: customFocus
        )
    }

    private func admit(_ session: SottoPracticeStart) {
        guard let client = model.makeClient(), restoredOwner == SottoLearnerIdentity(client),
              session.isValidVocabularyStudy(courseId: courseId, profileId: client.profileId,
                                             sessionId: session.sessionId) else {
            error = "This practice could not be verified for your course."
            return
        }
        onAdmitted(session)
        dismiss()
    }

    private func start(focus: SottoVocabularyFocus? = nil) async {
        guard !busy, let client = model.makeClient(), restoredOwner == SottoLearnerIdentity(client) else { return }
        busy = true
        defer { busy = false }
        let store = VocabularyPendingStore(client: client, scope: "admission/\(courseId)")
        let request = pending ?? admission(focus: focus)
        do {
            try store.save(request)
            pending = request
            guard let requestId = UUID(uuidString: request.requestId) else {
                throw SottoAPIError.message("The saved request identity is invalid.")
            }
            let response = try await model.startVocabularyStudy(
                courseId: courseId, mode: request.mode, requestId: requestId,
                wordIds: request.wordIds ?? [], courseNotesOnly: request.courseNotesOnly == true,
                focus: request.focus
            )
            guard !Task.isCancelled, model.isCurrentLearningClient(client) else { return }
            try clearPending(request, from: store)
            admit(response)
        } catch let failure as SottoAPIError {
            guard !Task.isCancelled, model.isCurrentLearningClient(client) else { return }
            if case let .http(status, _) = failure, [400, 409, 422].contains(status) {
                do { try clearPending(request, from: store) }
                catch { self.error = error.localizedDescription; return }
            }
            error = failure.localizedDescription
        } catch {
            guard !Task.isCancelled, model.isCurrentLearningClient(client) else { return }
            self.error = error.localizedDescription
        }
    }

    private func restorePending() {
        guard let client = model.makeClient() else {
            error = "Pair this device to study vocabulary."
            return
        }
        do {
            let store = VocabularyPendingStore(client: client, scope: "admission/\(courseId)")
            pending = try store.load(SottoVocabularyAdmission.self)
            pendingSessions = try store.pendingSessions(courseId: courseId)
            if let pending {
                mode = pending.mode
                selected = Set(pending.wordIds ?? [])
                query.courseNotesOnly = pending.courseNotesOnly == true
            }
            restoredOwner = SottoLearnerIdentity(client)
            error = nil
        } catch {
            restoredOwner = nil
            self.error = error.localizedDescription
        }
    }

    private func clearPending(_ request: SottoVocabularyAdmission, from store: VocabularyPendingStore) throws {
        guard try store.load(SottoVocabularyAdmission.self) == request else {
            restorePending()
            throw SottoAPIError.message("The saved attempt changed. Check your saved work before continuing.")
        }
        try store.clear()
        pending = nil
    }

    private func discardPending() {
        guard !busy, let pending, let client = model.makeClient(),
              restoredOwner == SottoLearnerIdentity(client) else { return }
        do {
            let store = VocabularyPendingStore(client: client, scope: "admission/\(courseId)")
            try clearPending(pending, from: store)
            error = nil
            query.refresh += 1
        } catch { self.error = error.localizedDescription }
    }

    private func resume(_ sessionId: String) async {
        guard !busy, let client = model.makeClient(), restoredOwner == SottoLearnerIdentity(client) else { return }
        busy = true
        defer { busy = false }
        do {
            let session = try await client.fetchPractice(sessionId: sessionId)
            guard !Task.isCancelled, model.isCurrentLearningClient(client) else { return }
            guard session.isValidVocabularyStudy(courseId: courseId, profileId: client.profileId, sessionId: sessionId),
                  !query.courseNotesOnly || session.courseNotesOnly == true else {
                throw SottoAPIError.message("This saved study is no longer available for this course or practice scope.")
            }
            admit(session)
        } catch let failure as SottoAPIError {
            guard !Task.isCancelled, model.isCurrentLearningClient(client) else { return }
            if case .http(404, _) = failure, pendingSessions.contains(sessionId) {
                unavailableSession = sessionId
            } else {
                error = failure.localizedDescription
            }
        } catch {
            guard !Task.isCancelled, model.isCurrentLearningClient(client) else { return }
            self.error = error.localizedDescription
        }
    }

    private func removeUnavailable(_ sessionId: String) {
        guard let client = model.makeClient(), restoredOwner == SottoLearnerIdentity(client) else { return }
        do {
            try VocabularyPendingStore(client: client, scope: "action/\(courseId)/\(sessionId)").clear()
            try VocabularyPendingStore(client: client, scope: "draft/\(courseId)/\(sessionId)").clear()
            pendingSessions.removeAll { $0 == sessionId }
            error = nil
        } catch { self.error = error.localizedDescription }
    }
}

struct VocabularyStudyOverview: View {
    let courseTitle: String
    let counts: SottoDictionary.Counts
    let total: Int?
    let courseNotesOnly: Bool
    let onStart: (SottoVocabularyFocus) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(courseTitle)
                .font(.system(.title2, design: .serif, weight: .semibold))
                .foregroundStyle(SottoTheme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if courseNotesOnly {
                Label("Course notes only", systemImage: "doc.text")
                    .foregroundStyle(SottoTheme.primary)
            }
            if total == 0 {
                Text("Your dictionary is empty.")
                    .foregroundStyle(SottoTheme.muted)
            } else if counts.hasStudyWords == false {
                Text(courseNotesOnly
                     ? "Add a meaning to a word from your notes to start practicing."
                     : "Add a meaning to a word in your dictionary to start practicing.")
                    .foregroundStyle(SottoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            } else if !courseNotesOnly {
                if counts.due == 0 {
                    if let raw = counts.nextDueAt,
                       let date = ISO8601DateFormatter.sottoInternet.date(from: raw)
                        ?? ISO8601DateFormatter().date(from: raw) {
                        Text("Next review \(date.formatted(date: .abbreviated, time: .shortened))")
                            .font(.callout).foregroundStyle(SottoTheme.muted)
                    } else {
                        Text("Nothing due").font(.callout).foregroundStyle(SottoTheme.muted)
                    }
                }
                if counts.due > 0 {
                    startAction(.due, title: "Review due", icon: "clock.arrow.circlepath",
                                detail: counts.due > 8 ? "\(counts.due) due, 8 at a time" : "\(counts.due) due")
                }
                startAction(.swipe, title: "Swipe words", icon: "rectangle.stack.fill",
                            detail: counts.unseen > 0 ? "\(counts.unseen) new" : "Saved words")
                Text(swipeFeeNotice)
                    .font(.subheadline).foregroundStyle(SottoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if let recall = counts.delayedRecall, recall.total > 0 {
                    Divider()
                    DisclosureGroup {
                        Text("Of your last 100 typed or listening checks, this counts only those at least 24 hours after the previous recorded review. Swipe ratings are excluded.")
                            .font(.footnote).foregroundStyle(SottoTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    } label: {
                        Text("You recalled \(recall.correct) of \(recall.total) after a day or more.")
                            .font(.callout.weight(.medium))
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(minHeight: 44)
                    }
                }
            }
        }
        .padding(.vertical, 8)
    }

    private func startAction(_ focus: SottoVocabularyFocus, title: String, icon: String, detail: String) -> some View {
        let primary = focus == .due || counts.due == 0
        return Button { onStart(focus) } label: {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) {
                    Label(title, systemImage: icon).font(.headline)
                    Spacer(minLength: 0)
                    Text(detail).font(.subheadline.weight(.medium)).monospacedDigit()
                }
                VStack(alignment: .leading, spacing: 4) {
                    Label(title, systemImage: icon).font(.headline)
                    Text(detail).font(.subheadline.weight(.medium)).monospacedDigit()
                }
            }
            .multilineTextAlignment(.leading)
            .foregroundStyle(primary ? SottoTheme.onPrimary : SottoTheme.primary)
            .padding(.vertical, 10)
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, minHeight: 58, alignment: .leading)
            .background(primary ? SottoTheme.primary : SottoTheme.primary.opacity(0.10),
                        in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(detail)
        .accessibilityHint(Text(focus == .due ? "Review up to eight words at a time." : swipeFeeNotice))
    }
}
