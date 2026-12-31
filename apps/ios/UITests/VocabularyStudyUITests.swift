import XCTest

@MainActor
final class VocabularyStudyUITests: XCTestCase {
    private func openFlashcards(_ server: LocalHTTPServer, start: Bool = true) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["SOTTO_UI_TEST_NAMESPACE"] = UUID().uuidString
        app.launch()

        pairFromLink(server.url.absoluteString + "/?token=flashcards-fixture", in: app)
        tap(app.staticTexts["Flashcards learner"], in: app)
        tap(app.buttons["Allow AI processing"], in: app)
        tap(app.staticTexts["EN to DE"], in: app)
        tap(app.buttons["Vocabulary, Flashcards and word review"], in: app)
        if start { tap(app.buttons["Swipe words"], in: app) }
        return app
    }

    func testAddingAMissingMeaningUnlocksSwipeWithoutGeneratingWords() async throws {
        continueAfterFailure = false
        let fixture = FlashcardStudyFixture(missingMeaning: true)
        let server = try LocalHTTPServer { fixture.respond($0) }
        try await server.start()
        defer { server.stop() }
        let app = openFlashcards(server, start: false)
        XCTAssertTrue(app.buttons["Prepare new words"].waitForExistence(timeout: 15), app.debugDescription)
        let swipe = app.buttons["Swipe words"]
        XCTAssertFalse(swipe.exists)
        XCTAssertFalse(app.buttons["Review due"].exists)
        XCTAssertFalse(app.buttons["Start practice"].exists)

        // A second collection backs the iPad sidebar. Scope gestures to the study form.
        let form = try XCTUnwrap(app.collectionViews.allElementsBoundByIndex.first {
            $0.switches["Course notes only"].exists
        })
        let notes = app.switches["Course notes only"]
        func toggleNotes() {
            // The form rebuilds when the scope changes. Resolve the trailing switch
            // again and tap its center instead of asking for a row activation point.
            let nested = notes.children(matching: .switch).firstMatch
            let control = nested.exists ? nested : notes
            XCTAssertTrue(form.frame.contains(control.frame), app.debugDescription)
            tapInViewport(control, in: app, atCenter: true)
        }
        toggleNotes()
        let guidance = app.staticTexts["Add a meaning to a word from your notes to start practicing."]
        XCTAssertTrue(guidance.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertEqual(notes.value as? String, "1")
        XCTAssertFalse(app.buttons["Practice course notes"].exists)
        XCTAssertFalse(app.buttons["Prepare new words"].exists)
        let feeNotice = app.staticTexts["After your last new word, Sotto automatically sends recent words to your configured model for more. Provider fees may apply."]
        XCTAssertFalse(feeNotice.exists)
        toggleNotes()
        XCTAssertTrue(app.buttons["Prepare new words"].waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertEqual(notes.value as? String, "0")

        let dictionary = app.buttons["Dictionary"]
        tap(dictionary, in: app)
        let search = app.textFields["Find a word or meaning"]
        XCTAssertTrue(search.wait(for: \.isHittable, toEqual: true, timeout: 5), app.debugDescription)
        let add = app.buttons["Add meaning for Haus"]
        XCTAssertTrue(add.wait(for: \.isHittable, toEqual: true, timeout: 5), app.debugDescription)
        XCTAssertFalse(app.buttons["Select Haus"].exists)
        tap(add, in: app)
        let meaning = app.textFields["Primary meaning"]
        tapInViewport(meaning, in: app, atCenter: true)
        let save = app.buttons["Save meanings"]
        XCTAssertTrue(save.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertFalse(save.isEnabled)
        meaning.typeWhenFocused("house")
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 5), app.debugDescription)
        let keyboard = app.keyboards.firstMatch
        if keyboard.exists, !keyboard.frame.isEmpty {
            XCTAssertLessThanOrEqual(save.frame.maxY, keyboard.frame.minY)
        }
        tap(save, in: app)
        XCTAssertTrue(save.waitForNonExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.buttons["Close"].waitForExistence(timeout: 15), app.debugDescription)
        for _ in 0..<4 {
            if swipe.waitForExistence(timeout: 2), swipe.isHittable { break }
            form.swipeDown()
        }
        XCTAssertTrue(feeNotice.waitForExistence(timeout: 5), app.debugDescription)
        tap(swipe, in: app)
        XCTAssertTrue(app.staticTexts["Word 1 of 1"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Haus"].exists)
        XCTAssertFalse(server.requests.contains { $0.hasPrefix("POST /api/v1/courses/flashcards-course/vocabulary/refill") })
    }

    func testPauseResetsForANewSetAndReturnsForAnUncommittedFinalSwipe() async throws {
        continueAfterFailure = false
        let fixture = FlashcardStudyFixture(interruptFinalRating: true)
        let server = try LocalHTTPServer { fixture.respond($0) }
        try await server.start()
        defer { server.stop() }
        let app = openFlashcards(server)
        let pause = app.switches["Pause after this set"].firstMatch
        tap(pause, in: app)
        XCTAssertEqual(pause.value as? String, "1")
        tap(app.buttons["Know it"], in: app)
        tap(app.buttons["Retry saved response"], in: app)
        for word in ["Baum", "Weg"] {
            XCTAssertTrue(app.staticTexts[word].waitForExistence(timeout: 15), app.debugDescription)
            tap(app.buttons["Know it"], in: app)
        }
        let ratings = app.staticTexts["3 known · 0 still learning"]
        XCTAssertTrue(ratings.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["3 words studied"].exists)
        XCTAssertFalse(app.staticTexts["0 of 3 correct this round"].exists)
        let retryStudy = app.buttons["Type meanings for this set"]
        XCTAssertTrue(retryStudy.wait(for: \.isHittable, toEqual: true, timeout: 5), app.debugDescription)
        XCTAssertGreaterThanOrEqual(retryStudy.frame.height, 44)
        let requestsBeforeRetry = server.requests.count
        tap(retryStudy, in: app)
        XCTAssertTrue(app.staticTexts["Your score and review dates stay the same."].waitForExistence(timeout: 5))
        XCTAssertTrue(app.textFields["Its meaning"].exists)
        tap(app.buttons["See results"], in: app)
        XCTAssertTrue(ratings.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertFalse(server.requests.dropFirst(requestsBeforeRetry).contains {
            $0.hasPrefix("POST /api/v1/") || $0.hasPrefix("PATCH /api/v1/")
        })
        tap(app.buttons["Continue with new words"], in: app)
        XCTAssertTrue(app.staticTexts["Brot"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(pause.waitForExistence(timeout: 5))
        XCTAssertEqual(pause.value as? String, "0")

        // The last rating never reached the server. The reopened set is still active.
        tap(pause, in: app)
        tap(app.buttons["Know it"], in: app)
        let retry = app.buttons["Retry saved response"]
        XCTAssertTrue(retry.waitForExistence(timeout: 15), app.debugDescription)
        tap(app.buttons["Close"], in: app)
        tap(app.buttons["Vocabulary, Flashcards and word review"], in: app)
        tap(app.buttons["Resume vocabulary study"], in: app)
        XCTAssertTrue(retry.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertEqual(pause.value as? String, "1")
        tap(retry, in: app)
        XCTAssertTrue(app.buttons["Prepare new words"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["1 known · 0 still learning"].exists)
        XCTAssertFalse(server.requests.contains { $0.hasPrefix("POST /api/v1/courses/flashcards-course/vocabulary/refill") })
    }

    func testSwipesCarryMissesIntoTheNextSetAndRecoverALostFinalRatingWithoutGenerating() async throws {
        continueAfterFailure = false
        let fixture = FlashcardStudyFixture()
        let server = try LocalHTTPServer { fixture.respond($0) }
        try await server.start()
        defer { server.stop() }
        let app = openFlashcards(server)

        let first = app.staticTexts["Haus"]
        XCTAssertTrue(first.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Word 1 of 3"].exists)
        let hint = app.staticTexts["Swipe left to reveal and mark as still learning, or right if you know it."]
        XCTAssertTrue(hint.waitForExistence(timeout: 5), app.debugDescription)
        for button in [app.buttons["Reveal meaning"], app.buttons["Know it"]] {
            XCTAssertTrue(button.wait(for: \.isHittable, toEqual: true, timeout: 5), app.debugDescription)
            XCTAssertGreaterThanOrEqual(button.frame.height, 44)
            XCTAssertGreaterThan(button.frame.midY, first.frame.maxY)
            XCTAssertLessThanOrEqual(hint.frame.maxY, button.frame.minY)
        }
        drag(from: first, relativeX: 0.5, dx: 0, dy: -110)
        XCTAssertEqual(fixture.attempts, [])
        XCTAssertTrue(app.staticTexts["Word 1 of 3"].exists)

        drag(from: first, relativeX: 0.2, dx: 145, dy: 0)
        tap(app.buttons["Retry saved response"], in: app)
        XCTAssertTrue(app.staticTexts["Baum"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertEqual(fixture.attempts, ["1:KNOWN", "1:KNOWN"])
        tap(app.buttons["Close"], in: app)
        let resume = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Resume Vocabulary · Flashcards")).firstMatch
        tap(resume, in: app)

        let second = app.staticTexts["Baum"]
        XCTAssertTrue(second.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Word 2 of 3"].exists)
        drag(from: second, relativeX: 0.5, dx: -130, dy: 0, startOffset: 90)
        XCTAssertTrue(app.staticTexts["tree"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Still learning"].exists)
        XCTAssertTrue(app.staticTexts["Your review date stayed the same."].exists)
        XCTAssertEqual(fixture.attempts, ["1:KNOWN", "1:KNOWN", "2:UNKNOWN"])
        tap(app.buttons["Next word"], in: app)
        XCTAssertTrue(app.staticTexts["Weg"].waitForExistence(timeout: 15), app.debugDescription)
        tap(app.buttons["Know it"], in: app)
        XCTAssertTrue(app.staticTexts["Brot"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(fixture.verifiedResumedProgress)

        let beforeRecall = server.requests.count
        tap(app.buttons["Recall 1 word"], in: app)
        XCTAssertTrue(app.staticTexts["Baum"].waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertFalse(app.staticTexts["tree"].exists)
        let meaning = app.textFields["Its meaning"]
        tapInViewport(meaning, in: app, atCenter: true)
        meaning.typeWhenFocused("A tree\n")
        XCTAssertTrue(app.staticTexts["Recalled"].waitForExistence(timeout: 5), app.debugDescription)
        tap(app.buttons["Try spelling"], in: app)
        let spelling = app.textFields["The word"]
        tapInViewport(spelling, in: app, atCenter: true)
        spelling.typeWhenFocused("Baum\n")
        XCTAssertTrue(app.staticTexts["Recalled"].waitForExistence(timeout: 5), app.debugDescription)
        tap(app.buttons["Back to swiping"], in: app)
        XCTAssertTrue(app.staticTexts["Brot"].waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertFalse(server.requests.dropFirst(beforeRecall).contains {
            $0.hasPrefix("POST /api/v1/practice/") || $0.hasPrefix("PATCH /api/v1/practice/")
        })

        // The server commits the last rating, but the device never receives its receipt.
        tap(app.buttons["Know it"], in: app)
        XCTAssertTrue(app.buttons["Retry saved response"].waitForExistence(timeout: 15), app.debugDescription)
        tap(app.buttons["Close"], in: app)
        tap(app.buttons["Vocabulary, Flashcards and word review"], in: app)
        tap(app.buttons["Resume vocabulary study"], in: app)
        tap(app.buttons["Retry saved response"], in: app)
        XCTAssertTrue(app.buttons["Prepare new words"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertEqual(fixture.attempts, ["1:KNOWN", "1:KNOWN", "2:UNKNOWN", "3:KNOWN", "4:KNOWN", "4:KNOWN"])
        XCTAssertFalse(server.requests.contains { $0.hasPrefix("POST /api/v1/courses/flashcards-course/vocabulary/refill") })
    }

    private func tap(_ element: XCUIElement, in app: XCUIApplication) {
        XCTAssertTrue(element.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(element.wait(for: \.isEnabled, toEqual: true, timeout: 5), app.debugDescription)
        for _ in 0..<3 {
            if element.isHittable {
                element.tap()
                return
            }
            if !element.frame.isEmpty, element.frame.midY < app.frame.midY { app.swipeDown() }
            else { app.swipeUp() }
        }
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
    private struct Admission: Decodable {
        let requestId: String
        let mode: String
        let focus: String
        let wordIds: [String]?
        let courseNotesOnly: Bool?
    }

    private struct Rating: Decodable, Equatable {
        let action: String
        let itemId: String
        let expectedRevision: Int
        let rating: String
    }

    private struct Meaning: Decodable {
        let translation: String
    }

    private let lock = NSLock()
    private let course = "flashcards-course"
    private var sessionId: String?
    private let nextId = UUID().uuidString.lowercased()
    private let operationId = UUID().uuidString.lowercased()
    private let savedSwipeId = UUID().uuidString.lowercased()
    private var nextOpened = false
    private var finalRating: Rating?
    private let interruptFinalRating: Bool
    private var reopenedFinalSet = false
    private var pending: Rating?
    private var saved: [Rating] = []
    private var received: [String] = []
    private var resumed = false
    private var importedMeaning: String?

    init(missingMeaning: Bool = false, interruptFinalRating: Bool = false) {
        importedMeaning = missingMeaning ? "  " : nil
        self.interruptFinalRating = interruptFinalRating
    }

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
                let active = nextOpened ? (finalRating == nil ? nextId : nil) : (saved.count < 3 ? sessionId : nil)
                let recent = active.map { #"{"id":"\#($0)","kind":"VOCAB","status":"ACTIVE","vocabularyFormat":"FLASHCARDS"}"# } ?? ""
                return .json(#"{"due":{"vocab":0,"grammar":0},"totalVocab":4,"recent":[\#(recent)]}"#)
            case "/api/v1/courses/\(course)/vocabulary":
                if let importedMeaning {
                    return .json(#"""
                    {"words":[{"id":"first","lemma":"Haus","translation":"\#(importedMeaning)",
                     "acceptedMeanings":[],"state":"unseen","mastery":0,"reviews":0,"sourceCount":0,"sources":[]}],
                     "total":1,"page":1,"pages":1,"materials":[],
                     "counts":{"total":1,"hasStudyWords":\#(importedMeaning == "house"),"unseen":1,"due":0,"strong":0}}
                    """#)
                }
                let unseen = 4 - saved.count - (finalRating == nil ? 0 : 1)
                return .json(#"{"words":[],"total":0,"page":1,"pages":1,"counts":{"total":4,"unseen":\#(unseen),"due":0,"strong":0},"materials":[]}"#)
            case "/api/v1/courses/\(course)/vocabulary/first":
                guard method == "PATCH", importedMeaning != nil,
                      let input = try? JSONDecoder().decode(Meaning.self, from: body),
                      input.translation.lowercased() == "house" else { break }
                importedMeaning = input.translation.lowercased()
                return .json(#"{"saved":true}"#)
            case "/api/v1/courses/\(course)/vocabulary/study":
                guard method == "POST", let admission = try? JSONDecoder().decode(Admission.self, from: body),
                      UUID(uuidString: admission.requestId) != nil, admission.mode == "FLASHCARDS",
                      admission.focus == "SWIPE", admission.wordIds == nil, admission.courseNotesOnly == nil else { break }
                if sessionId == nil {
                    sessionId = admission.requestId
                } else {
                    guard saved.count == 3, admission.requestId == nextId, !nextOpened else { break }
                    nextOpened = true
                }
                return .json(projection(admission.requestId))
            case "/api/v1/courses/\(course)/vocabulary/refill":
                if method == "GET", importedMeaning != nil {
                    let hash = String(repeating: "a", count: 64)
                    return .json(#"{"status":"AVAILABLE","canRetry":false,"request":{"operationId":"\#(operationId)","generation":1,"triggerSessionId":null,"sourceHash":"\#(hash)"}}"#)
                }
                guard method == "GET", let sessionId, saved.count == 3 else { break }
                if parts[1].hasSuffix("?sessionId=\(sessionId)") {
                    return .json(#"{"status":"NOT_NEEDED","canRetry":false,"nextSwipeId":"\#(nextId)"}"#)
                }
                guard reopenedFinalSet, finalRating != nil, parts[1].hasSuffix("?sessionId=\(nextId)") else { break }
                let hash = String(repeating: "a", count: 64)
                return .json(#"{"status":"AVAILABLE","canRetry":false,"nextSwipeId":"\#(savedSwipeId)","request":{"operationId":"\#(operationId)","generation":1,"triggerSessionId":"\#(nextId)","sourceHash":"\#(hash)"}}"#)
            default:
                guard let sessionId else { break }
                if nextOpened, path == "/api/v1/practice/\(nextId)", method == "GET" {
                    reopenedFinalSet = finalRating != nil || pending != nil
                    return .json(projection(nextId))
                }
                if nextOpened, path == "/api/v1/practice/\(nextId)/vocabulary", method == "POST",
                   let rating = try? JSONDecoder().decode(Rating.self, from: body),
                   rating.action == "RATE", rating.expectedRevision == 0, rating.itemId == "4" {
                    received.append("\(rating.itemId):\(rating.rating)")
                    if finalRating == nil, pending == nil {
                        if interruptFinalRating { pending = rating }
                        else { finalRating = rating }
                        return .init(status: 503, headers: [:], body: #"{"error":"Interrupted final rating"}"#)
                    }
                    guard reopenedFinalSet, (finalRating ?? pending) == rating else { break }
                    finalRating = rating
                    pending = nil
                    return .json(projection(nextId))
                }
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
        let items: [(String, String, String)]
        if let importedMeaning {
            items = [("1", "Haus", importedMeaning)]
        } else if sessionId == nextId {
            items = [("4", "Brot", "bread")]
        } else {
            items = [("1", "Haus", "house"), ("2", "Baum", "tree"), ("3", "Weg", "path")]
        }
        let ratings = sessionId == nextId ? [finalRating].compactMap { $0 } : saved
        let cards = items.map { id, word, meaning in
            let feedback = ratings.first(where: { $0.itemId == id }).map {
                let aliases = id == "2" ? #"["a tree"]"# : "[]"
                let unchanged = id == "2" ? #","scheduleUnchanged":true"# : ""
                return #"{"outcome":"STUDIED","lemma":"\#(word)","meaning":"\#(meaning)","acceptedMeanings":\#(aliases),"answer":"","selfRating":"\#($0.rating)"\#(unchanged)}"#
            } ?? "null"
            return #"{"id":"\#(id)","prompt":"\#(word)","feedback":\#(feedback)}"#
        }.joined(separator: ",")
        let known = ratings.filter { $0.rating == "KNOWN" }.count
        let receipt = ratings.count == items.count ?
            #"{"correct":0,"total":\#(items.count),"studied":\#(items.count)}"# : "null"
        return """
            {"status":"ready_vocabulary","kind":"VOCAB","sessionId":"\(sessionId)","courseId":"\(course)",
            "profileId":"flashcards-learner","mode":"FLASHCARDS","focus":"SWIPE","nativeLang":"en","targetLang":"de",
            "progressRevision":\(ratings.count),"selfRatingSupported":true,"cards":[\(cards)],"receipt":\(receipt),
            "ratingSummary":{"known":\(known),"unknown":\(ratings.count - known),"studied":0}}
            """
    }
}
