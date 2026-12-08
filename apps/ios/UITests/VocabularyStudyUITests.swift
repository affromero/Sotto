import XCTest

@MainActor
final class VocabularyStudyUITests: XCTestCase {
    func testFlashcardSwipesRateTheCardAndResumeWithoutLosingProgress() async throws {
        continueAfterFailure = false
        let fixture = FlashcardStudyFixture()
        let server = try LocalHTTPServer { fixture.respond($0) }
        try await server.start()
        defer { server.stop() }
        let app = XCUIApplication()
        app.launchEnvironment["SOTTO_UI_TEST_NAMESPACE"] = UUID().uuidString
        app.launch()

        let link = app.textFields["Paste pairing link"]
        tap(link, in: app)
        link.typeText(server.url.absoluteString + "/?token=flashcards-fixture")
        tap(app.buttons["Pair from link"], in: app)
        tap(app.staticTexts["Flashcards learner"], in: app)
        tap(app.buttons["Allow AI processing"], in: app)
        tap(app.staticTexts["EN to DE"], in: app)
        tap(app.buttons["Vocabulary, Flashcards and word review"], in: app)
        tap(app.buttons["Flashcards"], in: app)
        tap(app.buttons["Start practice"], in: app)

        let first = app.staticTexts["Haus"]
        XCTAssertTrue(first.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["1 / 3"].exists)
        drag(from: first, relativeX: 0.5, dx: 0, dy: -110)
        XCTAssertEqual(fixture.attempts, [])
        XCTAssertTrue(app.staticTexts["1 / 3"].exists)

        drag(from: first, relativeX: 0.2, dx: 145, dy: 0)
        tap(app.buttons["Retry saved response"], in: app)
        XCTAssertTrue(app.staticTexts["Baum"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertEqual(fixture.attempts, ["1:KNOWN", "1:KNOWN"])
        tap(app.buttons["Close"], in: app)
        let resume = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Resume Vocabulary · Flashcards")).firstMatch
        tap(resume, in: app)

        let second = app.staticTexts["Baum"]
        XCTAssertTrue(second.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["2 / 3"].exists)
        drag(from: second, relativeX: 1, dx: -90, dy: 0, startOffset: 90)
        XCTAssertTrue(app.staticTexts["tree"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Still learning"].exists)
        XCTAssertEqual(fixture.attempts, ["1:KNOWN", "1:KNOWN", "2:UNKNOWN"])
        tap(app.buttons["Next word"], in: app)
        XCTAssertTrue(app.staticTexts["Weg"].waitForExistence(timeout: 15), app.debugDescription)
        tap(app.buttons["Know it"], in: app)
        XCTAssertTrue(app.buttons["Finish session"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(fixture.verifiedResumedProgress)
    }

    private func tap(_ element: XCUIElement, in app: XCUIApplication) {
        XCTAssertTrue(element.waitForExistence(timeout: 15), app.debugDescription)
        for _ in 0..<3 where !element.isHittable { app.swipeUp() }
        XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 5), app.debugDescription)
        element.tap()
    }

    private func drag(from element: XCUIElement, relativeX: CGFloat, dx: CGFloat, dy: CGFloat, startOffset: CGFloat = 0) {
        let start = element.coordinate(withNormalizedOffset: CGVector(dx: relativeX, dy: 0.5))
            .withOffset(CGVector(dx: startOffset, dy: 0))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: dx, dy: dy)))
    }
}

private final class FlashcardStudyFixture: @unchecked Sendable {
    private struct Rating: Decodable, Equatable {
        let action: String
        let itemId: String
        let expectedRevision: Int
        let rating: String
    }

    private let lock = NSLock()
    private let course = "flashcards-course"
    private var sessionId: String?
    private var pending: Rating?
    private var saved: [Rating] = []
    private var received: [String] = []
    private var resumed = false

    var attempts: [String] { lock.withLock { received } }
    var verifiedResumedProgress: Bool {
        lock.withLock {
            resumed && saved.map(\.expectedRevision) == [0, 1, 2]
                && saved.map(\.rating) == ["KNOWN", "UNKNOWN", "KNOWN"] && pending == nil
        }
    }

    func respond(_ request: String) -> LocalHTTPServer.Response {
        lock.withLock {
            let parts = request.components(separatedBy: "\r\n")[0].split(separator: " ")
            guard parts.count >= 2 else { return .init(status: 400, headers: [:], body: "") }
            let method = parts[0]
            let path = parts[1].split(separator: "?").first
            let body = Data((request.components(separatedBy: "\r\n\r\n").last ?? "").utf8)
            switch path.map(String.init) {
            case "/api/v1/auth/pair/redeem":
                return .json(#"{"token":"synthetic-flashcard-device","user":{"id":"flashcards-learner","name":"Flashcards learner"}}"#)
            case "/api/v1/profiles":
                return .json(#"{"profiles":[{"id":"flashcards-learner","name":"Flashcards learner","avatarUrl":"","isOwner":true,"role":"ADMIN"}]}"#)
            case "/api/v1/courses":
                return .json(#"{"courses":[{"id":"flashcards-course","nativeLang":"en","targetLang":"de","currentLevel":"A2","startLevel":"A2","classes":[]}]}"#)
            case "/api/v1/agent-usage":
                return .json(#"{"providers":[]}"#)
            case "/api/v1/courses/\(course)/practice":
                let recent = sessionId.map { #"{"id":"\#($0)","kind":"VOCAB","status":"ACTIVE","vocabularyFormat":"FLASHCARDS"}"# } ?? ""
                return .json(#"{"due":{"vocab":3,"grammar":0},"totalVocab":3,"recent":[\#(recent)]}"#)
            case "/api/v1/courses/\(course)/vocabulary":
                return .json(#"{"words":[],"total":0,"page":1,"pages":1,"counts":{"unseen":0,"due":0,"strong":0},"materials":[]}"#)
            case "/api/v1/courses/\(course)/vocabulary/study":
                struct Admission: Decodable { let requestId: String; let mode: String }
                guard method == "POST", let admission = try? JSONDecoder().decode(Admission.self, from: body),
                      UUID(uuidString: admission.requestId) != nil, admission.mode == "FLASHCARDS" else { break }
                sessionId = admission.requestId
                return .json(projection(admission.requestId))
            default:
                guard let sessionId else { break }
                if path == "/api/v1/practice/\(sessionId)", method == "GET" {
                    resumed = saved.count == 1
                    return .json(projection(sessionId))
                }
                if path == "/api/v1/practice/\(sessionId)/vocabulary", method == "POST",
                   let rating = try? JSONDecoder().decode(Rating.self, from: body),
                   rating.action == "RATE", rating.expectedRevision == saved.count {
                    received.append("\(rating.itemId):\(rating.rating)")
                    if saved.isEmpty, pending == nil {
                        pending = rating
                        return .init(status: 503, headers: [:], body: #"{"error":"Interrupted rating response"}"#)
                    }
                    if saved.isEmpty {
                        guard pending == rating else { return .init(status: 409, headers: [:], body: "") }
                        pending = nil
                    }
                    saved.append(rating)
                    return .json(projection(sessionId))
                }
            }
            return .init(status: 404, headers: [:], body: #"{"error":"Unknown fixture request"}"#)
        }
    }

    private func projection(_ sessionId: String) -> String {
        let cards = [("1", "Haus", "house"), ("2", "Baum", "tree"), ("3", "Weg", "path")].map { id, word, meaning in
            let feedback = saved.first(where: { $0.itemId == id }).map {
                #"{"outcome":"STUDIED","lemma":"\#(word)","meaning":"\#(meaning)","answer":"","selfRating":"\#($0.rating)"}"#
            } ?? "null"
            return #"{"id":"\#(id)","prompt":"\#(word)","feedback":\#(feedback)}"#
        }.joined(separator: ",")
        return #"{"status":"ready_vocabulary","kind":"VOCAB","sessionId":"\#(sessionId)","courseId":"\#(course)","profileId":"flashcards-learner","mode":"FLASHCARDS","progressRevision":\#(saved.count),"selfRatingSupported":true,"cards":[\#(cards)]}"#
    }
}
