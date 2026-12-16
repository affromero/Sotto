import Foundation

struct SottoAPIClient {
    func downloadLearningAudio(from reference: String) async throws -> URL {
        guard let url = URL(string: reference, relativeTo: serverURL)?.absoluteURL,
              !reference.isEmpty, SottoServerURLPolicy.isSupported(url), url.user == nil, url.password == nil else {
            throw SottoAPIError.message("The listening audio address is not supported.")
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = Self.generationTimeout
        request.httpShouldHandleCookies = false
        request.setValue("audio/*, application/octet-stream", forHTTPHeaderField: "Accept")
        if WorkbookDownloadRedirectPolicy.sameOrigin(url, serverURL), let apiKey {
            request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
            request.setValue(profileId, forHTTPHeaderField: "X-Sotto-Profile-Id")
        }
        let (temporary, response) = try await performDownload(
            request, delegate: WorkbookDownloadRedirectPolicy(serverURL: serverURL)
        )
        do {
            try Task.checkCancellation()
            guard let http = response as? HTTPURLResponse else {
                throw SottoAPIError.message("The audio server returned a non-HTTP response.")
            }
            guard http.statusCode == 200 else {
                throw SottoAPIError.message("The audio server returned HTTP \(http.statusCode).")
            }
            if let mime = http.mimeType, mime == "text/html" || mime == "application/json" {
                throw SottoAPIError.message("The server returned a page instead of listening audio.")
            }
            let mimeExtensions = ["audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/wav": "wav",
                                  "audio/ogg": "ogg", "audio/flac": "flac", "audio/webm": "webm"]
            let pathExtension = url.pathExtension.lowercased()
            let fileExtension = http.mimeType.flatMap { mimeExtensions[$0] } ??
                (["mp3", "m4a", "wav", "aac", "aiff", "caf", "ogg", "flac", "webm"].contains(pathExtension) ? pathExtension : "audio")
            let local = FileManager.default.temporaryDirectory.appendingPathComponent("Sotto-audio-\(UUID().uuidString).\(fileExtension)")
            try FileManager.default.moveItem(at: temporary, to: local)
            return local
        } catch {
            try? FileManager.default.removeItem(at: temporary)
            throw error
        }
    }

    func downloadWorkbookPDF(from url: URL) async throws -> Data {
        guard SottoServerURLPolicy.isSupported(url), url.user == nil, url.password == nil else {
            throw SottoAPIError.message("The workbook PDF address is not supported.")
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = Self.defaultTimeout
        request.httpShouldHandleCookies = false
        request.setValue("application/pdf", forHTTPHeaderField: "Accept")
        if WorkbookDownloadRedirectPolicy.sameOrigin(url, serverURL), let apiKey {
            request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
            request.setValue(profileId, forHTTPHeaderField: "X-Sotto-Profile-Id")
        }
        let (data, response) = try await performData(
            request, delegate: WorkbookDownloadRedirectPolicy(serverURL: serverURL)
        )
        guard let response = response as? HTTPURLResponse else {
            throw SottoAPIError.message("The workbook server returned a non-HTTP response.")
        }
        guard response.statusCode == 200 else {
            throw SottoAPIError.message("The workbook server returned HTTP \(response.statusCode).")
        }
        return data
    }

    func deleteAccount() async throws {
        var request = try makeRequest(path: "/api/v1/users/me", method: "DELETE", authorized: true)
        request.httpBody = try JSONEncoder().encode(AccountDeletionRequest())
        let response: AccountDeletionResponse = try await send(request, acceptedStatuses: [200, 202])
        guard response.success else {
            throw SottoAPIError.message("The server did not confirm profile deletion.")
        }
    }

    let serverURL: URL
    let apiKey: String?
    let profileId: String?
    let session: URLSession

    init(serverURL: URL, apiKey: String?, profileId: String? = nil, session: URLSession = .shared) {
        self.serverURL = serverURL
        self.apiKey = apiKey
        self.profileId = profileId
        self.session = session
    }

    /// Starts a Sidedoor household session. Its HTTP-only cookie lands in the
    /// session's cookie store so the pairing request that follows is authorized.
    func enterHousehold(password: String) async throws {
        if password.isEmpty {
            let _: AccessSessionResponse = try await post(
                "/api/v1/access/open-household", body: EmptyBody(), authorized: false
            )
            return
        }
        let _: AccessSessionResponse = try await post(
            "/api/v1/access/household",
            body: HouseholdAccessRequest(password: password),
            authorized: false
        )
    }

    /// Asks the server for a one-time pairing token, the same one the web app
    /// renders as a QR. Needs the access cookie from `enterHousehold` on a
    /// password-protected instance.
    func requestPairingToken(deviceName: String) async throws -> PairingTokenResponse {
        try await post(
            "/api/v1/auth/pair",
            body: PairingTokenRequest(name: deviceName),
            authorized: false,
            acceptedStatuses: [201]
        )
    }

    func redeemPairingToken(_ token: String) async throws -> PairingRedeemResponse {
        try await post(
            "/api/v1/auth/pair/redeem",
            body: PairingRedeemRequest(token: token),
            authorized: false
        )
    }

    func fetchPracticeOverview(courseId: String) async throws -> SottoPracticeOverview {
        try await get("/api/v1/courses/\(courseId)/practice")
    }

    /// Reopens a practice session that was started earlier.
    func fetchPractice(sessionId: String) async throws -> SottoPracticeStart {
        try await get("/api/v1/practice/\(sessionId)")
    }

    /// Discards a practice session and everything written or recorded in it.
    func deletePractice(sessionId: String) async throws {
        let _: PracticeDeleteResponse = try await delete("/api/v1/practice/\(sessionId)")
    }

    func listProfiles() async throws -> [SottoProfile] {
        let response: SottoProfileListResponse = try await get("/api/v1/profiles")
        return response.profiles
    }

    func selectHouseholdProfile(_ profileID: String) async throws {
        let response: HouseholdProfileSelectionResponse = try await post(
            "/api/v1/profiles/switch",
            body: HouseholdProfileSelectionRequest(profileId: profileID),
            authorized: false
        )
        guard response.ok, response.profileId == profileID else {
            throw SottoAPIError.message("The server did not confirm the selected learner.")
        }
    }

    func createProfile(name: String, avatarSlug: String?) async throws -> SottoProfile {
        try await post(
            "/api/v1/profiles",
            body: CreateProfileRequest(name: name, avatarSlug: avatarSlug)
        )
    }

    func listCourses() async throws -> [SottoCourse] {
        var request = try makeRequest(path: "/api/v1/courses", method: "GET", authorized: true)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let response: SottoCourseListResponse = try await send(request, acceptedStatuses: [200])
        return response.courses
    }

    func fetchAgentUsage() async throws -> SottoAgentUsageStatus {
        try await get("/api/v1/agent-usage")
    }

    func createCourse(native: String, target: String) async throws -> SottoCourse {
        let response: SottoCourseCreateResponse = try await post(
            "/api/v1/courses",
            body: CreateCourseRequest(native: native, target: target)
        )
        return response.course
    }

    func startNextClass(courseId: String) async throws -> String {
        let response: NextClassCreatedResponse = try await post(
            "/api/v1/courses/\(courseId)/next-class",
            body: EmptyBody(),
            acceptedStatuses: [200, 201, 409],
            timeout: SottoAPIClient.generationTimeout
        )

        if let classId = response.classId ?? response.activeClassId {
            return classId
        }

        if response.done == true {
            throw SottoAPIError.message("This course is complete.")
        }

        throw SottoAPIError.message("Sotto did not return a class to open.")
    }

    @discardableResult
    func startNextClassGeneration(
        courseId: String,
        source: SottoClassGenerationSource = .curriculum,
        expectedPreparation: (operationId: String, classId: String)? = nil
    ) async throws -> NextClassBackgroundResponse {
        var path = URLComponents(string: "/api/v1/courses/\(courseId)/next-class?background=1")!
        if let expectedPreparation {
            path.queryItems = (path.queryItems ?? []) + [
                URLQueryItem(name: "expectedOperationId", value: expectedPreparation.operationId),
                URLQueryItem(name: "expectedClassId", value: expectedPreparation.classId)]
        }
        return try await post(
            path.string!,
            body: NextClassGenerationRequest(source: source),
            acceptedStatuses: [202]
        )
    }

    func fetchClassGenerationProgress(courseId: String) async throws -> SottoGenerationProgress {
        try await get("/api/v1/courses/\(courseId)/generation")
    }

    func cancelClassGeneration(courseId: String) async throws {
        let _: ClassGenerationCancelResponse = try await delete("/api/v1/courses/\(courseId)/generation")
    }

    func removeFailedPreparation(courseId: String, operationId: String, classId: String) async throws {
        var path = URLComponents(string: "/api/v1/courses/\(courseId)/generation")!
        path.queryItems = [URLQueryItem(name: "operationId", value: operationId),
                           URLQueryItem(name: "classId", value: classId)]
        let result: ClassGenerationCancelResponse = try await delete(path.string!)
        guard result.deleted == true, result.operationId == operationId, result.classId == classId else {
            throw SottoAPIError.message("Removal could not be confirmed. Check status before trying again.")
        }
    }

    func fetchClass(classId: String) async throws -> SottoClassDetail {
        try await get("/api/v1/classes/\(classId)")
    }

    func fetchClassProgressRecovery(classId: String) async throws -> SottoClassProgressRecovery {
        var request = try makeRequest(path: "/api/v1/classes/\(classId)/progress-recovery", method: "GET", authorized: true)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        return try await send(request, acceptedStatuses: [200])
    }

    func regenerateClass(classId: String, expectedAttempt: Int) async throws {
        let _: NextClassBackgroundResponse = try await post(
            "/api/v1/classes/\(classId)",
            body: RegenerateClassRequest(scope: "class", expectedAttempt: expectedAttempt),
            acceptedStatuses: [202]
        )
    }

    @discardableResult
    func startClassRegeneration(classId: String, expectedAttempt: Int) async throws -> NextClassBackgroundResponse {
        try await post(
            "/api/v1/classes/\(classId)?background=1",
            body: RegenerateClassRequest(scope: "class", expectedAttempt: expectedAttempt),
            acceptedStatuses: [202]
        )
    }

    func deleteClass(classId: String) async throws {
        let _: DeleteClassResponse = try await delete("/api/v1/classes/\(classId)")
    }

    func startPractice(courseId: String, kind: String, requestId: UUID = UUID(), learningSelection: SottoLearningSelection? = nil, courseNotesOnly: Bool = false) async throws -> SottoPracticeStart {
        // The server builds a script and its audio here; the web client warns
        // this runs one to three minutes.
        do { return try await post(
            "/api/v1/courses/\(courseId)/practice",
            body: StartPracticeRequest(kind: kind, requestId: requestId.uuidString, learningSelection: learningSelection, courseNotesOnly: courseNotesOnly ? true : nil),
            acceptedStatuses: [200, 201, 202],
            timeout: SottoAPIClient.generationTimeout
        ) } catch { throw SottoLearningMapFailure.normalized(error) }
    }

    func practiceGenerationAction(sessionId: String, action: String, acknowledgeUnknownOutcome: Bool = false) async throws -> SottoPracticeStart {
        try await post("/api/v1/practice/\(sessionId)/generation",
            body: PracticeGenerationAction(action: action, acknowledgeUnknownOutcome: acknowledgeUnknownOutcome),
            acceptedStatuses: [200, 202])
    }

    func saveLearningProgress(path: String, expectedRevision: Int, answers: [String: Int], writingDrafts: [String: String], expectedAttempt: Int? = nil, taskMaterialRevision: String? = nil) async throws -> SottoLearningProgressResponse {
        try await patch(path, body: LearningProgressRequest(expectedRevision: expectedRevision,
            answers: answers, writingDrafts: writingDrafts, expectedAttempt: expectedAttempt, taskMaterialRevision: taskMaterialRevision))
    }

    func fetchCourseTopics(courseId: String) async throws -> [SottoTopicSuggestion] {
        let response: SottoCourseTopicsResponse = try await get("/api/v1/courses/\(courseId)/topics")
        return response.topics
    }

    func fetchCourseNotes(courseId: String, cursor: String? = nil) async throws -> SottoCourseNotesResponse {
        let query: String
        if let cursor {
            guard cursor.count <= 2000, let encoded = cursor.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else {
                throw SottoAPIError.message("The material list cursor is invalid.")
            }
            query = "?after=\(encoded)"
        } else { query = "" }
        let result: SottoCourseNotesResponse = try await get("/api/v1/courses/\(courseId)/notes\(query)")
        guard (result.materials?.count ?? 0) <= 20, result.nextCursor == nil || result.nextCursor != cursor else {
            throw SottoAPIError.message("The material list returned an invalid pagination receipt.")
        }
        return result
    }

    func saveCourseNotes(courseId: String, body: String) async throws -> SottoCourseNotesResponse {
        try await put("/api/v1/courses/\(courseId)/notes", body: CourseNotesRequest(body: body))
    }

    func downloadCourseMaterial(_ material: SottoCourseMaterial) async throws -> URL {
        guard UUID(uuidString: material.id) != nil else { throw SottoAPIError.message("The material identifier is invalid.") }
        let request = try makeRequest(path: "/api/v1/materials/\(material.id)/file", method: "GET", authorized: true)
        let (temporary, response) = try await performDownload(request, delegate: WorkbookDownloadRedirectPolicy(serverURL: serverURL))
        defer { try? FileManager.default.removeItem(at: temporary) }
        guard let response = response as? HTTPURLResponse, response.statusCode == 200 else {
            throw SottoAPIError.message("Could not download the original material.")
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("Sotto-material-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let name = URL(fileURLWithPath: material.name).lastPathComponent
        let local = directory.appendingPathComponent(name.isEmpty || name == "." || name == ".." ? "material" : name)
        do { try FileManager.default.moveItem(at: temporary, to: local) }
        catch { try? FileManager.default.removeItem(at: directory); throw error }
        return local
    }

    func importCourseMaterials(courseId: String, urls: [URL]) async throws -> SottoCourseNotesResponse {
        try await importResumableMaterials(courseId: courseId, urls: urls)
    }

    func updateCoursePedagogy(
        courseId: String,
        pedagogy: SottoPedagogyStyle
    ) async throws -> SottoPedagogyStyle {
        let response: SottoCoursePedagogyResponse = try await patch(
            "/api/v1/courses/\(courseId)/pedagogy",
            body: CoursePedagogyRequest(pedagogy: pedagogy)
        )
        return response.pedagogy
    }

    func submitPractice(sessionId: String, answers: [SottoPracticeAnswer]) async throws -> SottoPracticeSubmitResult {
        try await post(
            "/api/v1/practice/\(sessionId)/submit",
            body: SubmitPracticeRequest(answers: answers),
            timeout: SottoAPIClient.generationTimeout
        )
    }

    func fetchWorksheet(classId: String) async throws -> SottoWorksheetResponse {
        try await get("/api/v1/classes/\(classId)/worksheet")
    }

    func requestPencilInterpretation(classId: String, answer: SottoPencilRequest) async throws -> SottoPencilInterpretation {
        try await post("/api/v1/classes/\(classId)/pencil", body: answer, acceptedStatuses: [202])
    }

    func pollPencilInterpretation(classId: String, operationId: UUID) async throws -> SottoPencilInterpretation {
        try await get("/api/v1/classes/\(classId)/pencil?operationId=\(operationId.uuidString)")
    }

    func fetchSelectionHelp(
        courseId: String,
        text: String,
        contextText: String?
    ) async throws -> SottoSelectionHelpResponse {
        try await post(
            "/api/v1/courses/\(courseId)/selection-help",
            body: SelectionHelpRequest(text: text, contextText: contextText)
        )
    }

    func uploadClassSpeakingRecording(
        classId: String,
        promptId: String,
        audioURL: URL,
        binding: SottoClassSpeakingBinding
    ) async throws -> SottoSpeakingUploadResponse {
        guard binding.attempt > 0, binding.materialRevision.utf8.count == 64,
              binding.materialRevision.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            throw SottoAPIError.message("Reopen the class before recording.")
        }
        return try await uploadSpeakingRecording(
            path: "/api/v1/classes/\(classId)/speaking/\(promptId)",
            audioURL: audioURL,
            classBinding: binding
        )
    }

    func pollClassSpeakingRecording(
        classId: String,
        promptId: String,
        recordingId: String
    ) async throws -> SottoSpeakingPollResponse {
        try await pollSpeakingRecording(
            path: "/api/v1/classes/\(classId)/speaking/\(promptId)",
            recordingId: recordingId
        )
    }

    func uploadPracticeSpeakingRecording(
        sessionId: String,
        promptId: String,
        audioURL: URL
    ) async throws -> SottoSpeakingUploadResponse {
        try await uploadSpeakingRecording(
            path: "/api/v1/practice/\(sessionId)/speaking/\(promptId)",
            audioURL: audioURL
        )
    }

    func pollPracticeSpeakingRecording(
        sessionId: String,
        promptId: String,
        recordingId: String
    ) async throws -> SottoSpeakingPollResponse {
        try await pollSpeakingRecording(
            path: "/api/v1/practice/\(sessionId)/speaking/\(promptId)",
            recordingId: recordingId
        )
    }

    /// An adaptive listening episode. Practice hands out an episode id and the
    /// audio is produced in the background, so the URL appears late.
    func fetchEpisode(episodeId: String) async throws -> SottoEpisode {
        try await get("/api/v1/episodes/\(episodeId)")
    }

    /// Class, practice, and exam speaking all upload to their own path and then
    /// poll the same path for the grade, so the transport lives here once.
    private func uploadSpeakingRecording(
        path: String,
        audioURL: URL,
        classBinding: SottoClassSpeakingBinding? = nil
    ) async throws -> SottoSpeakingUploadResponse {
        var request = try makeRequest(
            path: path,
            method: "POST",
            authorized: true,
            timeout: SottoAPIClient.generationTimeout
        )
        let boundary = "Boundary-\(UUID().uuidString)"
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = try multipartAudioBody(
            audioURL: audioURL,
            boundary: boundary,
            fieldName: "audio",
            fileName: "speaking.wav",
            contentType: "audio/wav",
            fields: classBinding.map { [("expectedAttempt", String($0.attempt)), ("taskMaterialRevision", $0.materialRevision)] } ?? []
        )
        return try await send(request, acceptedStatuses: [201])
    }

    private func pollSpeakingRecording(
        path: String,
        recordingId: String
    ) async throws -> SottoSpeakingPollResponse {
        let encodedRecordingId =
            recordingId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? recordingId
        return try await get("\(path)?recordingId=\(encodedRecordingId)")
    }

    // MARK: - Live translation

    /// Mints a single-use ephemeral Gemini token. The server's BYOK key never
    /// reaches the device.
    func mintLiveToken(courseId: String, direction: String) async throws -> LiveTranslateSession.Token {
        try await post(
            "/api/v1/live-translate/token",
            body: LiveTokenRequest(courseId: courseId, direction: direction)
        )
    }

    /// Files the finished conversation so its new vocabulary joins the memory
    /// graph. Best-effort on the server, so a failure here is not fatal.
    func saveLiveSession(courseId: String, transcript: String) async throws {
        let _: LiveSessionSaveResponse = try await post(
            "/api/v1/live-translate/session",
            body: LiveSessionRequest(courseId: courseId, transcript: transcript)
        )
    }

    // MARK: - Server admin (read-only)

    func fetchHealth() async throws -> SottoHealth {
        try await get("/api/v1/health")
    }

    func fetchQueues() async throws -> SottoQueueSnapshot {
        try await get("/api/v1/admin/queues")
    }

    func fetchModelPricing() async throws -> [SottoModelPrice] {
        try await get("/api/v1/admin/model-pricing")
    }

    func fetchApiKeys() async throws -> [SottoApiKeySummary] {
        try await get("/api/v1/keys")
    }

    /// Revoking is the one key operation a device may perform; minting stays on
    /// the web, so a lost device cannot replace the credential it lost.
    func revokeApiKey(id: String) async throws {
        let request = try makeRequest(path: "/api/v1/keys/\(id)", method: "DELETE", authorized: true)
        try await sendIgnoringBody(request, acceptedStatuses: [200, 204])
    }

    // MARK: - Placement

    /// Declaring a level skips the test but still creates the course, which
    /// builds a curriculum on the server, so it gets the long timeout too.
    func submitManualPlacement(
        native: String,
        target: String,
        level: String
    ) async throws -> SottoManualPlacementResult {
        try await post(
            "/api/v1/placement/manual",
            body: ManualPlacementRequest(native: native, target: target, level: level),
            acceptedStatuses: [200, 201],
            timeout: SottoAPIClient.generationTimeout
        )
    }

    // MARK: - Mock exams

    func fetchCourseExams(courseId: String) async throws -> SottoCourseExams {
        try await get("/api/v1/courses/\(courseId)/exams")
    }

    /// Builds every section up front, so this is one of the long calls.
    func startExam(courseId: String, level: String?) async throws -> String {
        let response: SottoExamStartResponse = try await post(
            "/api/v1/exams",
            body: StartExamRequest(courseId: courseId, level: level),
            timeout: SottoAPIClient.generationTimeout
        )
        return response.examId
    }

    func fetchExam(examId: String) async throws -> SottoExamDetail {
        try await get("/api/v1/exams/\(examId)")
    }

    /// Carries the multiple-choice answers only. Speaking and writing are
    /// graded through their own routes before this runs, and the server folds
    /// those scores in.
    func submitExam(examId: String, answers: [SottoSubmitAnswer]) async throws -> SottoExamScoreResult {
        try await post(
            "/api/v1/exams/\(examId)/submit",
            body: SubmitClassRequest(answers: answers),
            timeout: SottoAPIClient.generationTimeout
        )
    }

    func uploadExamSpeakingRecording(
        examId: String,
        promptId: String,
        audioURL: URL
    ) async throws -> SottoSpeakingUploadResponse {
        try await uploadSpeakingRecording(
            path: "/api/v1/exams/\(examId)/speaking/\(promptId)",
            audioURL: audioURL
        )
    }

    func pollExamSpeakingRecording(
        examId: String,
        promptId: String,
        recordingId: String
    ) async throws -> SottoSpeakingPollResponse {
        try await pollSpeakingRecording(
            path: "/api/v1/exams/\(examId)/speaking/\(promptId)",
            recordingId: recordingId
        )
    }

    func submitExamWriting(
        examId: String,
        promptId: String,
        text: String
    ) async throws -> SottoWritingGrade {
        try await post(
            "/api/v1/exams/\(examId)/writing/\(promptId)",
            body: WritingSubmissionRequest(text: text),
            timeout: SottoAPIClient.generationTimeout
        )
    }

    /// Writing is graded in the POST itself (one LLM call), unlike speaking,
    /// which uploads and then polls.
    func submitClassWriting(
        classId: String,
        promptId: String,
        text: String
    ) async throws -> SottoWritingGrade {
        try await post(
            "/api/v1/classes/\(classId)/writing/\(promptId)",
            body: WritingSubmissionRequest(text: text),
            timeout: SottoAPIClient.generationTimeout
        )
    }

    func submitPracticeWriting(
        sessionId: String,
        promptId: String,
        text: String
    ) async throws -> SottoWritingGrade {
        try await post(
            "/api/v1/practice/\(sessionId)/writing/\(promptId)",
            body: WritingSubmissionRequest(text: text),
            timeout: SottoAPIClient.generationTimeout
        )
    }

    func submitClass(classId: String, answers: [SottoSubmitAnswer]) async throws -> SottoClassSubmitResult {
        try await post(
            "/api/v1/classes/\(classId)/submit",
            body: SubmitClassRequest(answers: answers),
            timeout: SottoAPIClient.generationTimeout
        )
    }

    func get<Response: Decodable>(
        _ path: String,
        acceptedStatuses: Set<Int> = [200],
        timeout: TimeInterval = SottoAPIClient.defaultTimeout
    ) async throws -> Response {
        let request = try makeRequest(path: path, method: "GET", authorized: true, timeout: timeout)
        return try await send(request, acceptedStatuses: acceptedStatuses)
    }

    private func delete<Response: Decodable>(_ path: String) async throws -> Response {
        let request = try makeRequest(path: path, method: "DELETE", authorized: true)
        return try await send(request, acceptedStatuses: [200])
    }

    func post<Body: Encodable, Response: Decodable>(
        _ path: String,
        body: Body,
        authorized: Bool = true,
        acceptedStatuses: Set<Int> = [200, 201],
        timeout: TimeInterval = SottoAPIClient.defaultTimeout
    ) async throws -> Response {
        var request = try makeRequest(
            path: path,
            method: "POST",
            authorized: authorized,
            timeout: timeout
        )
        request.httpBody = try JSONEncoder().encode(body)
        return try await send(request, acceptedStatuses: acceptedStatuses)
    }

    private func put<Body: Encodable, Response: Decodable>(
        _ path: String,
        body: Body,
        authorized: Bool = true,
        acceptedStatuses: Set<Int> = [200]
    ) async throws -> Response {
        var request = try makeRequest(path: path, method: "PUT", authorized: authorized)
        request.httpBody = try JSONEncoder().encode(body)
        return try await send(request, acceptedStatuses: acceptedStatuses)
    }

    func patch<Body: Encodable, Response: Decodable>(
        _ path: String,
        body: Body,
        authorized: Bool = true,
        acceptedStatuses: Set<Int> = [200]
    ) async throws -> Response {
        var request = try makeRequest(path: path, method: "PATCH", authorized: authorized)
        request.httpBody = try JSONEncoder().encode(body)
        return try await send(request, acceptedStatuses: acceptedStatuses)
    }

    /// Routes that generate content or call a model server-side. The Next.js
    /// handlers give these `maxDuration = 300`, so the client has to wait that
    /// long too rather than time out on work the server is still doing.
    static let generationTimeout: TimeInterval = 300
    static let defaultTimeout: TimeInterval = 60

    func makeRequest(
        path: String,
        method: String,
        authorized: Bool,
        timeout: TimeInterval = SottoAPIClient.defaultTimeout
    ) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: serverURL)?.absoluteURL else {
            throw SottoAPIError.message("Invalid Sotto URL.")
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = timeout
        request.httpShouldHandleCookies = apiKey == nil
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if !authorized, method == "POST" {
            var origin = URLComponents(url: serverURL, resolvingAgainstBaseURL: false)
            origin?.path = ""
            origin?.query = nil
            origin?.fragment = nil
            request.setValue(origin?.url?.absoluteString, forHTTPHeaderField: "Origin")
        }

        if authorized, let apiKey {
            request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
            if let profileId {
                request.setValue(profileId, forHTTPHeaderField: "X-Sotto-Profile-Id")
            }
        }

        return request
    }

    func send<Response: Decodable>(
        _ request: URLRequest,
        acceptedStatuses: Set<Int>,
        policy: SottoAPIRequestPolicy = .standard
    ) async throws -> Response {
        let (data, response) = try await performData(request, delegate: SottoAPIRedirectPolicy(serverURL: serverURL, policy: policy))
        return try decodeResponse(data, response: response, acceptedStatuses: acceptedStatuses, policy: policy)
    }

    func decodeResponse<Response: Decodable>(_ data: Data, response: URLResponse,
        acceptedStatuses: Set<Int>, policy: SottoAPIRequestPolicy = .standard) throws -> Response {
        guard let http = response as? HTTPURLResponse else {
            throw SottoAPIError.message("Sotto returned a non-HTTP response.")
        }

        guard acceptedStatuses.contains(http.statusCode) else {
            if policy == .play,
               let failure = try? JSONDecoder().decode(PlaySafetyFailure.self, from: data),
               failure.reason.status == http.statusCode {
                throw failure
            }
            if let error = try? JSONDecoder().decode(SottoErrorResponse.self, from: data) {
                if (http.statusCode == 409 && ["CLASS_MATERIAL_CHANGED", "PREREQUISITE_ACK_REQUIRED"].contains(error.code ?? "")) ||
                    ([400, 401, 404, 409].contains(http.statusCode) && error.code == "CLASS_RECORDING_REJECTED") {
                    throw SottoAPIError.classRecordingRejected(error.error.description)
                }
                throw SottoAPIError.http(http.statusCode, error.error.description)
            }
            throw SottoAPIError.http(http.statusCode, "Sotto returned HTTP \(http.statusCode).")
        }

        do {
            return try JSONDecoder().decode(Response.self, from: data)
        } catch {
            throw SottoAPIError.message("Sotto returned data this app could not read. \(Self.describeDecodingError(error))")
        }
    }

    /// For routes that answer 204: there is no body to decode, only a status
    /// to check.
    private func sendIgnoringBody(_ request: URLRequest, acceptedStatuses: Set<Int>) async throws {
        let (data, response) = try await performData(request, delegate: SottoAPIRedirectPolicy(serverURL: serverURL))
        guard let http = response as? HTTPURLResponse else {
            throw SottoAPIError.message("Sotto returned a non-HTTP response.")
        }
        guard acceptedStatuses.contains(http.statusCode) else {
            if let error = try? JSONDecoder().decode(SottoErrorResponse.self, from: data) {
                throw SottoAPIError.http(http.statusCode, error.error.description)
            }
            throw SottoAPIError.http(http.statusCode, "Sotto returned HTTP \(http.statusCode).")
        }
    }

    private static func describeDecodingError(_ error: Error) -> String {
        guard case let DecodingError.keyNotFound(key, context) = error else {
            return error.localizedDescription
        }

        let path = (context.codingPath + [key]).map(\.stringValue).joined(separator: ".")
        return path.isEmpty ? "A required field was missing." : "Missing field: \(path)."
    }

    func multipartAudioBody(
        audioURL: URL,
        boundary: String,
        fieldName: String,
        fileName: String,
        contentType: String,
        fields: [(String, String)] = []
    ) throws -> Data {
        multipartBody(
            data: try Data(contentsOf: audioURL),
            boundary: boundary,
            fieldName: fieldName,
            fileName: fileName,
            contentType: contentType,
            fields: fields
        )
    }

    /// One file part. Both routes that take an upload — speaking audio and the
    /// avatar — send exactly this shape.
    func multipartBody(
        data: Data,
        boundary: String,
        fieldName: String,
        fileName: String,
        contentType: String,
        fields: [(String, String)] = []
    ) -> Data {
        var body = Data()
        body.appendString("--\(boundary)\r\n")
        body.appendString(
            "Content-Disposition: form-data; name=\"\(fieldName)\"; filename=\"\(fileName)\"\r\n"
        )
        body.appendString("Content-Type: \(contentType)\r\n\r\n")
        body.append(data)
        for (name, value) in fields {
            body.appendString("\r\n--\(boundary)\r\n")
            body.appendString("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)")
        }
        body.appendString("\r\n--\(boundary)--\r\n")
        return body
    }
}

struct AccountDeletionRequest: Encodable {
    let confirm = "DELETE"
}

private struct HouseholdProfileSelectionRequest: Encodable {
    let profileId: String
}

private struct HouseholdProfileSelectionResponse: Decodable {
    let ok: Bool
    let profileId: String
}

struct AccountDeletionResponse: Decodable {
    let success: Bool
}

private extension Data {
    mutating func appendString(_ value: String) {
        append(Data(value.utf8))
    }
}

private struct PairingRedeemRequest: Encodable {
    let token: String
}

private struct PracticeDeleteResponse: Decodable {
    let deleted: Bool
}

private struct HouseholdAccessRequest: Encodable {
    let password: String
}

private struct AccessSessionResponse: Decodable {
    let sessionId: String
}

private struct PairingTokenRequest: Encodable {
    let name: String
}

private struct CreateProfileRequest: Encodable {
    let name: String
    let avatarSlug: String?
}

private struct StartPracticeRequest: Encodable {
    let kind: String
    let requestId: String
    let learningSelection: SottoLearningSelection?
    let courseNotesOnly: Bool?
}

private struct CreateCourseRequest: Encodable {
    let native: String
    let target: String
}

private struct NextClassGenerationRequest: Encodable {
    let sourceUrl: String?
    let topic: String?
    let courseNotesOnly: Bool?

    init(source: SottoClassGenerationSource) {
        switch source {
        case .curriculum:
            sourceUrl = nil; topic = nil; courseNotesOnly = nil
        case let .sourceUrl(value):
            sourceUrl = value; topic = nil; courseNotesOnly = nil
        case let .topic(value):
            sourceUrl = nil; topic = value; courseNotesOnly = nil
        case .courseNotes:
            sourceUrl = nil; topic = nil; courseNotesOnly = true
        }
    }
}

private struct CourseNotesRequest: Encodable {
    let body: String
}

private struct CoursePedagogyRequest: Encodable {
    let pedagogy: SottoPedagogyStyle
}

private struct SubmitPracticeRequest: Encodable {
    let answers: [SottoPracticeAnswer]
}

private struct SubmitClassRequest: Encodable {
    let answers: [SottoSubmitAnswer]
}

private struct WritingSubmissionRequest: Encodable {
    let text: String
}

private struct LiveTokenRequest: Encodable {
    let courseId: String
    let direction: String
}

private struct LiveSessionRequest: Encodable {
    let courseId: String
    let transcript: String
}

private struct LiveSessionSaveResponse: Decodable {}

private struct ManualPlacementRequest: Encodable {
    let native: String
    let target: String
    let level: String
}

private struct StartExamRequest: Encodable {
    let courseId: String
    let level: String?
}

private struct SelectionHelpRequest: Encodable {
    let text: String
    let contextText: String?
}

private struct RegenerateClassRequest: Encodable {
    let scope: String
    let expectedAttempt: Int
}

private struct DeleteClassResponse: Decodable {
    let deleted: Bool
}

private struct EmptyBody: Encodable {}

private struct ClassGenerationCancelResponse: Decodable {
    let cancelled: Bool
    let deleted: Bool?
    let operationId: String?
    let classId: String?
}
