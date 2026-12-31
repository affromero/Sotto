import Foundation

@MainActor
final class SottoAppModel: ObservableObject {
    @Published private(set) var credentials: SottoCredentials?
    @Published private(set) var profiles: [SottoProfile] = []
    @Published private(set) var courses: [SottoCourse] = []
    @Published var selectedClass: SottoClassDetail?
    @Published var classPreludeNavigation: ClassPreludeNavigation?
    @Published var pencilWorkbook = false
    var learningSessions: [String: NativeLearningSessionState] = [:]
    var practiceRecoveryId: UUID?
    var pendingPracticeAdmissions: [String: UUID] = [:]
    @Published var practiceStart: SottoPracticeStart?
    var vocabularyHandoff: VocabularyStudyHandoff?
    @Published var vocabularyCourseId: String?
    @Published var vocabularyCourseNotesOnly = false
    @Published private(set) var practiceOverview: SottoPracticeOverview?
    @Published var classResult: SottoClassSubmitResult?
    @Published var practiceResult: SottoPracticeSubmitResult?
    @Published var workbook: SottoWorksheetResponse?
    @Published var isLoading = false
    @Published var loadingOperation: SottoLoadingOperation?
    @Published private(set) var agentUsage: SottoAgentUsageStatus?
    @Published private(set) var isAgentUsageRefreshing = false
    @Published private(set) var agentUsageFailed = false
    @Published var classGenerationOperations: [String: SottoLoadingOperation] = [:]
    @Published var classGenerationErrors: [String: String] = [:]
    @Published var errorMessage: String? {
        didSet {
            isLocalNetworkDeniedError = false
        }
    }
    @Published private(set) var isLocalNetworkDeniedError = false
    @Published var courseRefreshError: String? {
        didSet {
            isCourseRefreshLocalNetworkDenied = false
        }
    }
    @Published private(set) var isCourseRefreshLocalNetworkDenied = false
    @Published var showingPlay = false
    lazy var play = PlayCoordinator(model: self, session: session, store: playStore)
    var courseRefreshTasks: [SottoLearnerIdentity: SottoCourseRefreshRequest] = [:]
    var practiceCourses: [String: String] = [:]
    var practiceOverviewCourseId: String?
    private var practiceOverviewRequest: UUID?

    private let credentialStore: any SottoCredentialPersistence
    private let session: URLSession
    private let playStore: any PlayProtectedPersistence
    private var work: Task<Void, Never>?
    private var workId: UUID?
    var classGenerationAdmissionId: UUID?
    var classRemovalId: UUID?
    var classGenerationTasks: [String: SottoClassGenerationTask] = [:]
    var classGenerationObservations: [String: SottoClassGenerationObservation] = [:]

    init(credentials: SottoCredentials? = nil, session: URLSession = .shared,
         credentialStore: any SottoCredentialPersistence = CredentialStore(),
         playStore: any PlayProtectedPersistence = PlayProtectedStore()) {
        self.session = session
        self.credentialStore = credentialStore
        self.playStore = playStore
        self.credentials = credentials ?? (try? credentialStore.load())
    }

    func persistCredentials(_ next: SottoCredentials) throws {
        try credentialStore.save(next)
        credentials = next
    }

    func activatePlayConnection(_ next: SottoCredentials, profiles verifiedProfiles: [SottoProfile]) throws {
        guard let selected = next.selectedProfile, verifiedProfiles.contains(where: { $0.id == selected.id }) else {
            throw SottoAPIError.message("The selected profile was not verified.")
        }
        try persistCredentials(next)
        work?.cancel()
        work = nil
        workId = nil
        resetLearnerState()
        profiles = verifiedProfiles
    }

    func openPlay(invitation: String? = nil) {
        courseRefreshTasks.values.forEach { $0.task.cancel() }
        courseRefreshTasks.removeAll()
        courseRefreshError = nil
        if let invitation { play.receive(invitation) }
        showingPlay = true
    }

    var isPaired: Bool {
        credentials != nil
    }

    var hasSelectedProfile: Bool {
        credentials?.selectedProfile != nil
    }

    var activeProfile: SottoProfile? {
        credentials?.selectedProfile
    }

    func redeemPairingPayload(_ pairing: PairingPayload) async {
        guard !isLoading else {
            return
        }

        isLoading = true
        errorMessage = nil

        do {
            let client = SottoAPIClient(serverURL: pairing.serverURL, apiKey: nil, session: session)
            let response = try await client.redeemPairingToken(pairing.token)
            let nextCredentials = SottoCredentials(
                serverURL: pairing.serverURL,
                apiKey: response.token,
                user: response.user,
                selectedProfile: nil
            )
            try credentialStore.save(nextCredentials)
            credentials = nextCredentials
            resetLearnerState()
            await loadProfiles()
        } catch {
            report(error)
        }

        isLoading = false
    }

    /// Runs user-initiated work that raises the loading overlay. The model owns
    /// the task so the overlay's Cancel can abandon it, and starting new work
    /// replaces whatever was still running.
    func run(_ operation: @escaping @MainActor () async -> Void) {
        work?.cancel()
        classRemovalId = nil
        classGenerationAdmissionId = nil
        let id = UUID()
        workId = id
        work = Task { @MainActor [weak self] in
            await operation()
            if self?.workId == id {
                self?.work = nil
                self?.workId = nil
            }
        }
    }

    /// Abandons the foreground request. Admitted class work has its own
    /// explicit cancellation action on the course progress panel.
    func cancelWork() async {
        work?.cancel()
        if let navigation = classPreludeNavigation { cancelClassPrelude(navigation) }
        classRemovalId = nil
        work = nil
        workId = nil
        classGenerationAdmissionId = nil
        isLoading = false
        loadingOperation = nil
    }

    @discardableResult
    func signOut() -> Bool {
        do { try VocabularyPendingStore.clearAll() }
        catch { report(error); return false }
        do { try play.clearProtectedData() }
        catch { report(error); return false }
        do { try credentialStore.delete() }
        catch { report(error); return false }
        credentials = nil
        showingPlay = false
        profiles = []
        resetLearnerState()
        classGenerationTasks.values.forEach { $0.cancel() }
        classGenerationTasks.removeAll()
        classGenerationObservations.removeAll()
        errorMessage = nil
        return true
    }

    func clearSelectedProfile() {
        guard var nextCredentials = credentials else { return }
        nextCredentials.selectedProfile = nil
        do { try persistCredentials(nextCredentials) }
        catch { report(error); return }
        resetLearnerState()
        errorMessage = nil
    }

    func loadProfiles() async {
        guard let client = makeClient(usesSelectedProfile: false) else { return }
        isLoading = true
        errorMessage = nil

        do {
            profiles = try await client.listProfiles()
        } catch {
            report(error)
        }

        isLoading = false
    }

    func selectProfile(_ profile: SottoProfile) async {
        guard let credentials else { return }
        let selected = profiles.first { $0.id == profile.id } ?? profile
        var nextCredentials = credentials
        nextCredentials.selectedProfile = selected

        do {
            try persistCredentials(nextCredentials)
            resetLearnerState()
            await loadCourses()
        } catch {
            report(error)
        }
    }

    func createProfile(name: String, avatarSlug: String?) async {
        guard let client = makeClient(usesSelectedProfile: false) else { return }
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else {
            errorMessage = "Enter a profile name."
            return
        }

        isLoading = true
        errorMessage = nil

        do {
            let created = try await client.createProfile(name: trimmedName, avatarSlug: avatarSlug)
            if let refreshedProfiles = try? await client.listProfiles() {
                profiles = refreshedProfiles
            } else if !profiles.contains(where: { $0.id == created.id }) {
                profiles.append(created)
            }
            isLoading = false
            await selectProfile(profiles.first { $0.id == created.id } ?? created)
            return
        } catch {
            report(error)
        }

        isLoading = false
    }

    private func resetLearnerState() {
        practiceRecoveryId = nil
        classGenerationAdmissionId = nil
        classRemovalId = nil
        isLoading = false
        loadingOperation = nil
        courseRefreshTasks.values.forEach { $0.task.cancel() }
        courseRefreshTasks.removeAll()
        courseRefreshError = nil
        practiceCourses = [:]
        practiceOverview = nil
        practiceOverviewRequest = nil
        practiceOverviewCourseId = nil
        courses = []
        selectedClass = nil
        classPreludeNavigation = nil
        practiceStart = nil
        vocabularyHandoff = nil
        vocabularyCourseId = nil
        vocabularyCourseNotesOnly = false
        pencilWorkbook = false
        classResult = nil
        practiceResult = nil
        workbook = nil
        agentUsage = nil
        isAgentUsageRefreshing = false
        agentUsageFailed = false
        classGenerationOperations = [:]
        classGenerationErrors = [:]
        classGenerationTasks.values.forEach { $0.cancel() }
        classGenerationTasks.removeAll()
        classGenerationObservations.removeAll()
    }

    func closeClass(preservePrelude: Bool = false) {
        if !preservePrelude { classPreludeNavigation = nil }
        selectedClass = nil
        pencilWorkbook = false
        classResult = nil
        workbook = nil
    }

    func applyCourseRefresh(_ refreshed: [SottoCourse]) {
        let previous = courses
        courses = refreshed
        let ids = Set(refreshed.map(\.id))
        let removedIds = Set(previous.map(\.id)).subtracting(ids)
        if let selectedClass {
            let wasKnown = previous.contains { $0.classes.contains { $0.id == selectedClass.id } }
            let remains = refreshed.contains { $0.classes.contains { $0.id == selectedClass.id } }
            if removedIds.contains(selectedClass.courseId) || (wasKnown && !remains) { closeClass() }
        }
        for id in removedIds {
            classGenerationTasks[id]?.cancel()
            classGenerationTasks[id] = nil
            classGenerationOperations[id] = nil
            classGenerationErrors[id] = nil
            classGenerationObservations[id] = nil
        }
        if let sessionId = practiceStart?.sessionId, let courseId = practiceCourses[sessionId], !ids.contains(courseId) {
            practiceStart = nil
            practiceResult = nil
            vocabularyHandoff = nil
        }
        if let vocabularyCourseId, !ids.contains(vocabularyCourseId) {
            self.vocabularyCourseId = nil
            vocabularyCourseNotesOnly = false
        }
        if let courseId = practiceOverviewCourseId, !ids.contains(courseId) {
            practiceOverview = nil
            practiceOverviewRequest = nil
            practiceOverviewCourseId = nil
        }
        practiceCourses = practiceCourses.filter { ids.contains($0.value) }
    }

    func loadAgentUsage() async {
        guard hasSelectedProfile, let client = makeClient() else { return }
        isAgentUsageRefreshing = true

        do {
            agentUsage = try await client.fetchAgentUsage()
            agentUsageFailed = false
        } catch {
            agentUsageFailed = true
        }

        isAgentUsageRefreshing = false
    }

    func createCourse(native: String, target: String) async {
        guard let client = makeClient() else { return }
        let nativeCode = native.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let targetCode = target.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        guard nativeCode.count == 2, targetCode.count == 2, nativeCode != targetCode else {
            errorMessage = "Use two different ISO language codes, like en and es."
            return
        }

        isLoading = true
        errorMessage = nil

        do {
            _ = try await client.createCourse(native: nativeCode, target: targetCode)
            courses = try await client.listCourses()
        } catch {
            report(error)
        }

        isLoading = false
    }

    func startOrResumeClass(for course: SottoCourse) async {
        if let activeClassId = course.activeClassId {
            beginClassPrelude(activeClassId)
            return
        }

        startClassGeneration(for: course)
    }

    func openClass(_ classId: String, navigationId: UUID? = nil) async {
        guard let client = makeClient() else { return }
        func isCurrent() -> Bool {
            !Task.isCancelled && isCurrentLearningClient(client) && (navigationId == nil || classPreludeNavigation?.id == navigationId)
        }
        pencilWorkbook = false
        isLoading = true
        errorMessage = nil

        do {
            var classDetail = try await client.fetchClass(classId: classId)
            if !classDetail.submitted, classDetail.status == "GENERATING" {
                guard isCurrent() else { return }
                observePreparingClass(classDetail, client: client)
                loadingOperation = nil
                isLoading = false
                return
            }
            if !classDetail.submitted,
               isClassPresentationStillRendering(classDetail) {
                let startedAt = Date()
                loadingOperation = SottoLoadingOperation(
                    title: "Preparing class",
                    detail: "Waiting for the class material to finish rendering.",
                    progress: nil,
                    currentStep: nil,
                    totalSteps: nil,
                    elapsedSeconds: nil,
                    remainingSeconds: nil
                )
                classDetail = try await waitForRefreshedClass(
                    client: client,
                    classId: classId,
                    courseId: classDetail.courseId,
                    startedAt: startedAt,
                    initialIssues: classPresentationIssues(classDetail),
                    isCurrent: isCurrent
                )
            }

            let remainingIssues = classDetail.submitted ? [] : classPresentationIssues(classDetail)
            if !remainingIssues.isEmpty {
                throw SottoAPIError.message(
                    "This class is missing required presentation material: \(remainingIssues.joined(separator: " "))"
                )
            }

            guard isCurrent() else { return }
            selectedClass = classDetail
            classResult = classDetail.submitted ? classDetail.submission?.receipt : nil
        } catch {
            if isCurrent() {
                if case SottoAPIError.http(404, _) = error {
                    if selectedClass?.id == classId { closeClass(preservePrelude: navigationId != nil) }
                    await loadCourses(showLoading: false)
                    if isCurrent() {
                        errorMessage = courseRefreshError == nil
                            ? "This class was removed. Your courses have been refreshed."
                            : "This class was removed, but the course list could not be refreshed. Try again."
                    }
                } else { report(error) }
            }
        }

        if isCurrent() {
            loadingOperation = nil
            isLoading = false
        }
    }

    private func waitForRefreshedClass(
        client: SottoAPIClient,
        classId: String,
        courseId: String,
        startedAt: Date,
        initialIssues: [String],
        isCurrent: () -> Bool
    ) async throws -> SottoClassDetail {
        let deadline = startedAt.addingTimeInterval(900)
        var lastIssues = initialIssues

        while !Task.isCancelled {
            guard isCurrent() else { throw CancellationError() }
            let elapsedSeconds = Int(Date().timeIntervalSince(startedAt))
            let progress = try? await client.fetchClassGenerationProgress(courseId: courseId)
            guard isCurrent() else { throw CancellationError() }
            loadingOperation = classRefreshOperation(
                progress: progress,
                elapsedSeconds: elapsedSeconds,
                issues: lastIssues
            )

            let classDetail = try await client.fetchClass(classId: classId)
            guard isCurrent() else { throw CancellationError() }
            let issues = classDetail.submitted ? [] : classPresentationIssues(classDetail)
            lastIssues = issues

            if classDetail.status == "FAILED" {
                let detail = issues.isEmpty ? "generation failed." : issues.joined(separator: " ")
                throw SottoAPIError.message(
                    "Class refresh failed: \(detail)"
                )
            }

            if classDetail.status != "GENERATING", issues.isEmpty {
                return classDetail
            }

            if classDetail.status != "GENERATING",
               !issues.isEmpty,
               !isClassPresentationStillRendering(classDetail) {
                throw SottoAPIError.message(
                    "This class is missing required presentation material: \(issues.joined(separator: " "))"
                )
            }

            if Date() >= deadline {
                let detail: String
                if lastIssues.isEmpty {
                    detail = "class is still incomplete."
                } else {
                    detail = lastIssues.joined(separator: " ")
                }
                throw SottoAPIError.message(
                    "Class refresh timed out before required material was ready: \(detail)"
                )
            }

            try await Task.sleep(nanoseconds: 2_000_000_000)
        }

        throw SottoAPIError.message("Class refresh was cancelled.")
    }

    private func classRefreshOperation(
        progress: SottoGenerationProgress?,
        elapsedSeconds: Int,
        issues: [String]
    ) -> SottoLoadingOperation {
        if let progress {
            return progress.loadingOperation(title: progress.lessonTitle.map { "Preparing \($0)" } ?? "Preparing class", elapsedSeconds: elapsedSeconds)
        }
        if let previous = loadingOperation {
            return previous.progressUnavailable(elapsedSeconds: elapsedSeconds)
        }

        let detail: String
        if issues.isEmpty {
            detail = "Waiting for the class material to finish rendering."
        } else {
            detail = issues.joined(separator: " ")
        }

        return SottoLoadingOperation(
            title: "Preparing class",
            detail: detail,
            progress: nil,
            currentStep: nil,
            totalSteps: nil,
            elapsedSeconds: elapsedSeconds,
            remainingSeconds: nil,
            activity: "Cannot refresh progress. Check your connection to the server."
        )
    }


    func startFullCatchUp(for course: SottoCourse) async {
        await startPractice(courseId: course.id, kind: "FULL")
    }

    /// Only the most recently selected course can update the practice menu.
    func loadPracticeOverview(courseId: String) async {
        guard !Task.isCancelled, let client = makeClient(), courses.contains(where: { $0.id == courseId }) else { return }
        let request = UUID()
        practiceOverviewRequest = request
        if practiceOverviewCourseId != courseId {
            practiceOverviewCourseId = courseId
            practiceOverview = nil
        }
        do {
            let overview = try await client.fetchPracticeOverview(courseId: courseId)
            guard !Task.isCancelled, isCurrentLearningClient(client), practiceOverviewRequest == request else { return }
            practiceOverview = overview
            for practice in overview.recent { practiceCourses[practice.id] = courseId }
        } catch {
            guard !Task.isCancelled, isCurrentLearningClient(client), practiceOverviewRequest == request else { return }
            practiceOverview = nil
            report(error)
        }
    }

    /// Discards a session the learner is not going to finish, then refreshes
    /// what is waiting so the row disappears.
    func deletePractice(sessionId: String, courseId: String) async {
        guard let client = makeClient() else { return }
        isLoading = true
        errorMessage = nil

        do {
            try await client.deletePractice(sessionId: sessionId)
            try VocabularyPendingStore(client: client, scope: "action/\(courseId)/\(sessionId)").clear()
            try VocabularyPendingStore(client: client, scope: "draft/\(courseId)/\(sessionId)").clear()
            await loadPracticeOverview(courseId: courseId)
        } catch {
            report(error)
        }

        isLoading = false
    }

    /// Reopens a session the learner started and never finished.
    func resumePractice(sessionId: String) async {
        guard let client = makeClient() else { return }
        let courseId = practiceCourses[sessionId]
        isLoading = true
        errorMessage = nil
        defer { if isCurrentLearningClient(client) { isLoading = false } }
        do {
            let resumed = try await client.fetchPractice(sessionId: sessionId)
            guard !Task.isCancelled, isCurrentLearningClient(client), practiceStart == nil else { return }
            if resumed.isVocabularyStudy {
                guard let courseId, practiceOverviewCourseId == courseId,
                      resumed.isValidVocabularyStudy(courseId: courseId, profileId: client.profileId, sessionId: sessionId) else {
                    throw SottoAPIError.message("This vocabulary session could not be verified for the current course.")
                }
                presentVocabularyStudy(resumed, courseId: courseId)
                return
            }
            practiceStart = resumed.preservingContext(
                kind: practiceOverview?.recent.first { $0.id == sessionId }?.kind, sessionId: sessionId)
            practiceResult = resumed.submissionResult
        } catch {
            if isCurrentLearningClient(client) { report(error) }
        }
    }

    func fetchCourseTopics(courseId: String) async throws -> [SottoTopicSuggestion] {
        guard let client = makeClient() else {
            throw SottoAPIError.message("Pair this device before loading class topics.")
        }
        return try await client.fetchCourseTopics(courseId: courseId)
    }

    func updateCoursePedagogy(
        courseId: String,
        pedagogy: SottoPedagogyStyle
    ) async throws -> SottoPedagogyStyle {
        guard let client = makeClient() else {
            throw SottoAPIError.message("Pair this device before changing the teaching approach.")
        }
        let saved = try await client.updateCoursePedagogy(courseId: courseId, pedagogy: pedagogy)
        courses = try await client.listCourses()
        return saved
    }

    func submitClassAnswers(_ answers: [SottoSubmitAnswer]) async -> Bool {
        guard let client = makeClient(), let selectedClass else { return false }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            let result = try await client.submitClass(classId: selectedClass.id, answers: answers)
            let refreshed = try await client.fetchClass(classId: selectedClass.id)
            guard isCurrentLearningClient(client), self.selectedClass?.id == selectedClass.id else { return false }
            classResult = result
            self.selectedClass = refreshed
            await loadCourses()
            return true
        } catch {
            report(error)
            return false
        }
    }

    func submitPracticeAnswers(_ answers: [SottoPracticeAnswer]) async {
        guard let client = makeClient(), let practiceStart else { return }
        isLoading = true
        errorMessage = nil

        do {
            let result = try await client.submitPractice(sessionId: practiceStart.sessionId, answers: answers)
            guard isCurrentLearningClient(client), self.practiceStart?.sessionId == practiceStart.sessionId else { return }
            practiceResult = result
        } catch {
            report(error)
        }

        isLoading = false
    }

    func openWorkbook(for course: SottoCourse, pencil: Bool) async {
        guard let activeClassId = course.activeClassId else {
            errorMessage = "Take class first. Sotto creates the workbook after the class exists."
            return
        }
        await openWorkbook(for: activeClassId, pencil: pencil)
    }

    func fetchSelectionHelp(
        courseId: String,
        text: String,
        contextText: String?
    ) async throws -> SottoSelectionHelpResponse {
        guard let client = makeClient() else {
            throw SottoAPIError.message("Pair this device before asking for class help.")
        }
        return try await client.fetchSelectionHelp(
            courseId: courseId,
            text: text,
            contextText: contextText
        )
    }

    func uploadClassSpeakingRecording(
        classId: String,
        promptId: String,
        audioURL: URL,
        binding: SottoClassSpeakingBinding,
        expectedLearner: SottoLearnerIdentity
    ) async throws -> SottoSpeakingUploadResponse {
        guard let client = makeClient() else {
            throw SottoAPIError.message("Pair this device before recording speaking feedback.")
        }
        guard SottoLearnerIdentity(client) == expectedLearner else {
            throw SottoAPIError.classRecordingRejected("The learner changed. Your recording remains on this device.")
        }
        let response = try await client.uploadClassSpeakingRecording(
            classId: classId,
            promptId: promptId,
            audioURL: audioURL,
            binding: binding
        )
        guard isCurrentLearningClient(client) else { throw CancellationError() }
        return response
    }

    func pollClassSpeakingRecording(
        classId: String,
        promptId: String,
        recordingId: String
    ) async throws -> SottoSpeakingPollResponse {
        guard let client = makeClient() else {
            throw SottoAPIError.message("Pair this device before checking speaking feedback.")
        }
        return try await client.pollClassSpeakingRecording(
            classId: classId,
            promptId: promptId,
            recordingId: recordingId
        )
    }

    func uploadPracticeSpeakingRecording(
        sessionId: String,
        promptId: String,
        audioURL: URL
    ) async throws -> SottoSpeakingUploadResponse {
        guard let client = makeClient() else {
            throw SottoAPIError.message("Pair this device before recording speaking feedback.")
        }
        return try await client.uploadPracticeSpeakingRecording(
            sessionId: sessionId,
            promptId: promptId,
            audioURL: audioURL
        )
    }

    func pollPracticeSpeakingRecording(
        sessionId: String,
        promptId: String,
        recordingId: String
    ) async throws -> SottoSpeakingPollResponse {
        guard let client = makeClient() else {
            throw SottoAPIError.message("Pair this device before checking speaking feedback.")
        }
        return try await client.pollPracticeSpeakingRecording(
            sessionId: sessionId,
            promptId: promptId,
            recordingId: recordingId
        )
    }

    func fetchEpisode(episodeId: String) async throws -> SottoEpisode {
        guard let client = makeClient() else {
            throw SottoAPIError.message("Pair this device before playing episode audio.")
        }
        return try await client.fetchEpisode(episodeId: episodeId)
    }

    func clearError() {
        errorMessage = nil
    }

    func setError(_ message: String, localNetworkDenied: Bool = false) {
        errorMessage = message
        isLocalNetworkDeniedError = localNetworkDenied
    }

    func setCourseRefreshError(_ message: String, localNetworkDenied: Bool = false) {
        courseRefreshError = message
        isCourseRefreshLocalNetworkDenied = localNetworkDenied
    }

    func makeEphemeralSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = session.configuration.protocolClasses
        return URLSession(configuration: config)
    }

    func makeClient(usesSelectedProfile: Bool = true) -> SottoAPIClient? {
        guard let credentials else { return nil }
        return SottoAPIClient(
            serverURL: credentials.serverURL,
            apiKey: credentials.apiKey,
            profileId: usesSelectedProfile ? credentials.selectedProfile?.id : nil,
            session: session
        )
    }

    func refreshAgentUsageInBackground() {
        Task { [weak self] in
            await self?.loadAgentUsage()
        }
    }

}
