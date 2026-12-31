import XCTest
@testable import Sotto

final class CourseNotesStudyTests: XCTestCase {
    func testCourseNotesOnlyContractsDecodeAndPreserveContext() throws {
        let prep = try JSONDecoder().decode(
            SottoInitialPreparation.self,
            from: Data(#"{"courseNotesOnly":true}"#.utf8)
        )
        XCTAssertEqual(prep.source, .courseNotes)

        let summary = try JSONDecoder().decode(
            SottoCourseClassSummary.self,
            from: Data(#"{"id":"cls-1","order":3,"status":"AVAILABLE","attempt":1,"courseNotesOnly":true,"sourceTitle":"Course notes refresher","lesson":{"title":"Course notes refresher","level":"B1"}}"#.utf8)
        )
        XCTAssertEqual(summary.courseNotesOnly, true)

        let detail = try JSONDecoder().decode(
            SottoClassDetail.self,
            from: Data(#"{"id":"cls-1","courseId":"c1","status":"AVAILABLE","order":3,"passThreshold":0.7,"submitted":false,"sections":[],"courseNotesOnly":true}"#.utf8)
        )
        XCTAssertEqual(detail.courseNotesOnly, true)

        let practice = try JSONDecoder().decode(
            SottoPracticeStart.self,
            from: Data(#"{"status":"preparing","sessionId":"00000000-0000-4000-8000-000000000001","preparationStatus":"QUEUED","courseNotesOnly":true,"message":"Queued"}"#.utf8)
        )
        XCTAssertEqual(practice.courseNotesOnly, true)
        let preserved = practice.preservingContext(kind: "GRAMMAR", sessionId: "00000000-0000-4000-8000-000000000001")
        XCTAssertEqual(preserved.courseNotesOnly, true)
        XCTAssertEqual(preserved.kind, "GRAMMAR")
    }

    func testVocabularyPendingStorePreservesCourseNotesOnlyFlag() throws {
        let client = SottoAPIClient(serverURL: URL(string: "https://school.example")!, apiKey: "key", profileId: UUID().uuidString)
        let store = VocabularyPendingStore(client: client, scope: "admission/course-notes-test")
        defer { try? store.clear() }
        let admission = SottoVocabularyAdmission(
            requestId: UUID().uuidString.lowercased(),
            mode: .flashcards,
            wordIds: nil,
            courseNotesOnly: true
        )
        try store.save(admission)
        let loaded = try store.load(SottoVocabularyAdmission.self)
        XCTAssertEqual(loaded, admission)
        XCTAssertEqual(loaded?.courseNotesOnly, true)
        XCTAssertNil(loaded?.wordIds)
        XCTAssertNil(loaded?.focus)
    }

    func testCourseNotesOnlyAPIRequestsSerializeFlagWithAuthHeaders() async throws {
        CourseNotesStudyProtocol.capturedBodies.removeAll()
        let client = CourseNotesStudyProtocol.makeClient()

        _ = try await client.startNextClassGeneration(courseId: "course-1", source: .courseNotes)
        let classBody = try XCTUnwrap(CourseNotesStudyProtocol.capturedBodies["/api/v1/courses/course-1/next-class"])
        XCTAssertEqual(classBody["courseNotesOnly"] as? Bool, true)
        XCTAssertNil(classBody["sourceUrl"])
        XCTAssertNil(classBody["topic"])

        let practiceId = UUID()
        _ = try await client.startPractice(courseId: "course-1", kind: "GRAMMAR", requestId: practiceId, courseNotesOnly: true)
        let practiceBody = try XCTUnwrap(CourseNotesStudyProtocol.capturedBodies["/api/v1/courses/course-1/practice"])
        XCTAssertEqual(practiceBody["kind"] as? String, "GRAMMAR")
        XCTAssertEqual(practiceBody["courseNotesOnly"] as? Bool, true)

        let vocabId = UUID()
        _ = try await client.startVocabularyStudy(courseId: "course-1", requestId: vocabId, mode: .meaning, wordIds: ["ignored"], courseNotesOnly: true)
        let vocabBody = try XCTUnwrap(CourseNotesStudyProtocol.capturedBodies["/api/v1/courses/course-1/vocabulary/study"])
        XCTAssertEqual(vocabBody["courseNotesOnly"] as? Bool, true)
        XCTAssertNil(vocabBody["wordIds"])
        XCTAssertNil(vocabBody["focus"])
    }

    @MainActor
    func testOpenVocabularyStudyTracksCourseNotesOnlyScope() {
        let model = SottoAppModel(credentials: SottoCredentials(
            serverURL: URL(string: "https://school.example")!,
            apiKey: "notes-key",
            user: nil,
            selectedProfile: SottoProfile(
                id: "learner",
                name: "Learner",
                avatarUrl: "",
                isOwner: true,
                role: "ADMIN",
                courseCount: nil,
                primaryCourse: nil,
                isActive: nil
            )
        ))
        model.openVocabularyStudy(courseId: "course-1", courseNotesOnly: true)
        XCTAssertEqual(model.vocabularyCourseId, "course-1")
        XCTAssertTrue(model.vocabularyCourseNotesOnly)

        model.openVocabularyStudy(courseId: "course-1", courseNotesOnly: false)
        XCTAssertFalse(model.vocabularyCourseNotesOnly)
    }
}

private final class CourseNotesStudyProtocol: URLProtocol {
    static var capturedBodies: [String: [String: Any]] = [:]

    static func makeClient() -> SottoAPIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CourseNotesStudyProtocol.self]
        return SottoAPIClient(
            serverURL: URL(string: "https://school.example")!,
            apiKey: "notes-key",
            profileId: "learner",
            session: URLSession(configuration: configuration)
        )
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer notes-key")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Sotto-Profile-Id"), "learner")
        let path = request.url?.path ?? ""
        do {
            let captured = try request.capturingNativeTestBody()
            if let data = captured.httpBody,
               let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] {
                Self.capturedBodies[path] = json
            }
        } catch {
            XCTFail("Failed to capture request body: \(error)")
        }

        let payload: String
        let status: Int
        if path.hasSuffix("/next-class") {
            status = 202
            payload = #"{"started":true,"operationId":"00000000-0000-4000-8000-000000000001","courseId":"course-1"}"#
        } else if path.hasSuffix("/vocabulary/study") {
            status = 200
            payload = #"{"status":"ready_vocabulary","sessionId":"00000000-0000-4000-8000-000000000002","kind":"VOCAB","courseId":"course-1","profileId":"learner","mode":"MEANING_RECALL","courseNotesOnly":true,"progressRevision":0,"cards":[{"id":"c1","prompt":"Bahnhof"}]}"#
        } else {
            status = 202
            payload = #"{"status":"preparing","sessionId":"00000000-0000-4000-8000-000000000003","preparationStatus":"QUEUED","courseNotesOnly":true,"message":"Queued","canRecover":false}"#
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(payload.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
