import UIKit
import XCTest

@MainActor
final class ClassPreparationUITests: XCTestCase {
    func testCancelledClassPreparationCanBeRetriedAndThePublishedClassQuizSubmitted() async throws {
        continueAfterFailure = false
        let fixture = ClassPreparationFixture()
        let server = try LocalHTTPServer { fixture.respond($0) }
        try await server.start()
        defer { server.stop() }
        let app = XCUIApplication()
        app.launchEnvironment["SOTTO_UI_TEST_NAMESPACE"] = UUID().uuidString
        app.launch()

        let link = app.textFields["Paste pairing link"]
        focusAndType(link, text: server.url.absoluteString + "/?token=class-fixture", in: app)
        tap(app.buttons["Pair from link"], in: app, atCenter: true)
        tap(app.staticTexts["Class learner"], in: app)
        tap(app.buttons["Allow AI processing"], in: app)
        tap(app.staticTexts["EN to DE"], in: app)
        tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Take class")).firstMatch, in: app)
        XCTAssertTrue(app.staticTexts["Preparing. Preparing class material"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["Step 1 of 6"].exists)
        XCTAssertTrue(app.staticTexts["20%"].exists)
        let cancel = app.buttons["Cancel"].firstMatch
        let cancelled = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "CANCELLED:")).firstMatch
        cancel.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .withOffset(CGVector(dx: 0, dy: 18)).tap()
        XCTAssertTrue(cancelled.waitForExistence(timeout: 15), app.debugDescription)
        tap(app.buttons["Try class again"], in: app)
        let resume = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Resume class")).firstMatch
        tap(resume, in: app)
        tap(app.buttons["Start practice"], in: app)
        if UIDevice.current.userInterfaceIdiom == .pad {
            tap(app.buttons["Workbook"].firstMatch, in: app, atCenter: true)
            XCTAssertTrue(app.navigationBars["Class 1 workbook"].waitForExistence(timeout: 10))
            XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@",
                "Draw on the white page with Apple Pencil.")).firstMatch.waitForExistence(timeout: 10), app.debugDescription)
            let workbook = XCTAttachment(screenshot: app.screenshot())
            workbook.name = "Workbook with Class view control"
            workbook.lifetime = .keepAlways
            add(workbook)
            let readMarks = app.buttons["Read my marks"].firstMatch
            XCTAssertTrue(readMarks.waitForExistence(timeout: 10), app.debugDescription)
            let beforeScroll = readMarks.frame
            for _ in 0..<3 {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.80))
                    .press(forDuration: 0.08, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.25)))
                if readMarks.frame.maxY < app.frame.height * 0.85 { break }
            }
            XCTAssertLessThan(readMarks.frame.minY, beforeScroll.minY - 100, app.debugDescription)
            XCTAssertLessThan(readMarks.frame.maxY, app.frame.height * 0.85, app.debugDescription)
            XCTAssertFalse(readMarks.isEnabled)
            tap(app.buttons["Class view"].firstMatch, in: app, atCenter: true)
            XCTAssertTrue(app.navigationBars["Class 1"].waitForExistence(timeout: 10))
        }
        let questionText = "Which word greets a friend?"
        let question = app.textViews.matching(NSPredicate(format: "label == %@ OR value == %@", questionText, questionText)).firstMatch
        XCTAssertTrue(question.waitForExistence(timeout: 15), app.debugDescription)
        let hallo = app.buttons["Hallo"].firstMatch
        tap(hallo, in: app)
        XCTAssertTrue(hallo.wait(for: \.isSelected, toEqual: true, timeout: 5), app.debugDescription)
        tap(app.buttons["class-section-picker"].firstMatch, in: app)
        tap(app.buttons["Review and submit"].firstMatch, in: app)
        tap(app.buttons["Submit"].firstMatch, in: app)
        XCTAssertTrue(app.staticTexts["Review needed"].waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.staticTexts["20% overall, 1 of 5 sections passed."].waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertTrue(fixture.completedJourney)
    }

    private func focusAndType(_ field: XCUIElement, text: String, in app: XCUIApplication) {
        let focused = NSPredicate(format: "hasKeyboardFocus == true")
        for attempt in 0..<4 {
            if attempt == 0 {
                tap(field, in: app, atCenter: true)
            } else if attempt == 1 {
                field.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).tap()
            } else {
                field.tap()
            }
            let expectation = XCTNSPredicateExpectation(predicate: focused, object: field)
            if XCTWaiter.wait(for: [expectation], timeout: 5) == .completed {
                break
            }
        }
        field.typeText(text)
    }

    private func tap(_ element: XCUIElement, in app: XCUIApplication, atCenter: Bool = false) {
        XCTAssertTrue(element.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(element.wait(for: \.isEnabled, toEqual: true, timeout: 10), app.debugDescription)
        let bounds = app.frame
        let origin = app.coordinate(withNormalizedOffset: .zero)
        for _ in 0..<5 {
            let frame = element.frame
            if !frame.isEmpty,
               [frame.minX, frame.minY, frame.maxX, frame.maxY].allSatisfy({ $0.isFinite }) {
                var top = bounds.minY + 8
                var bottom = bounds.maxY - 8
                let navigation = app.navigationBars.firstMatch
                if navigation.exists, !navigation.frame.contains(frame) {
                    top = max(top, navigation.frame.maxY + 4)
                }
                let keyboard = app.keyboards.firstMatch
                if keyboard.exists {
                    bottom = min(bottom, keyboard.frame.minY - 8)
                }
                let viewport = CGRect(x: bounds.minX + 4, y: top, width: bounds.width - 8, height: max(44, bottom - top))
                if viewport.contains(frame) {
                    if atCenter {
                        guard waitForSettledFrame(element, in: viewport) else { continue }
                        element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                    } else {
                        XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 10), app.debugDescription)
                        element.tap()
                    }
                    return
                }
                let dragX = min(max(frame.midX, viewport.minX + 20), viewport.maxX - 20) - bounds.minX
                let upwards = frame.maxY > viewport.maxY
                let start = origin.withOffset(CGVector(dx: dragX, dy: viewport.minY + viewport.height * (upwards ? 0.75 : 0.25) - bounds.minY))
                let end = origin.withOffset(CGVector(dx: dragX, dy: viewport.minY + viewport.height * (upwards ? 0.25 : 0.75) - bounds.minY))
                start.press(forDuration: 0.05, thenDragTo: end)
            } else {
                app.swipeUp()
            }
        }
        if atCenter {
            element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        } else {
            XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 10), app.debugDescription)
            element.tap()
        }
    }

    private func waitForSettledFrame(_ element: XCUIElement, in viewport: CGRect) -> Bool {
        var previous = element.frame
        for _ in 0..<15 {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
            let current = element.frame
            if viewport.contains(current),
               abs(current.minX - previous.minX) < 1,
               abs(current.minY - previous.minY) < 1,
               abs(current.width - previous.width) < 1,
               abs(current.height - previous.height) < 1 {
                return true
            }
            previous = current
        }
        return viewport.contains(previous)
    }
}

private final class ClassPreparationFixture: @unchecked Sendable {
    private enum Stage { case initial, running, cancelled, completed, submitted }
    private let lock = NSLock()
    private var stage = Stage.initial
    private let original = "10dbe782-fb67-4c21-938d-592187f13572"
    private let retry = "364953dc-5028-43aa-9969-e390771290b5"
    private let material = String(repeating: "a", count: 64)

    var completedJourney: Bool { lock.withLock { stage == .submitted } }

    func respond(_ request: String) -> LocalHTTPServer.Response {
        lock.withLock {
            let parts = request.components(separatedBy: "\r\n")[0].split(separator: " ")
            guard parts.count >= 2, let target = URLComponents(string: String(parts[1])) else { return error(400) }
            let method = parts[0]
            let body = Data((request.components(separatedBy: "\r\n\r\n").last ?? "").utf8)
            switch (method, target.path) {
            case ("POST", "/api/v1/auth/pair/redeem"):
                return .json(#"{"token":"fixture-class-device","user":{"id":"class-learner","name":"Class learner"}}"#)
            case ("GET", "/api/v1/profiles"):
                return .json(#"{"profiles":[{"id":"class-learner","name":"Class learner","avatarUrl":"","isOwner":true,"role":"ADMIN"}]}"#)
            case ("GET", "/api/v1/courses"):
                let published = [.completed, .submitted].contains(stage)
                let rows = published
                    ? #","activeClassId":"class","classes":[{"id":"class","order":1,"status":"AVAILABLE","attempt":2,"lesson":{"title":"Greeting a friend","level":"A1"}}]"#
                    : #","classes":[]"#
                return .json(#"{"courses":[{"id":"course","nativeLang":"en","targetLang":"de","currentLevel":"A1","startLevel":"A1"\#(rows)}]}"#)
            case ("GET", "/api/v1/agent-usage"):
                return .json(#"{"providers":[]}"#)
            case ("GET", "/api/v1/courses/course/practice"):
                return .json(#"{"due":{"vocab":0,"grammar":0},"totalVocab":0,"recent":[]}"#)
            case ("POST", "/api/v1/courses/course/next-class"):
                let query = Dictionary(uniqueKeysWithValues: (target.queryItems ?? []).map { ($0.name, $0.value ?? "") })
                if stage == .initial, query["background"] == "1" {
                    stage = .running
                    return accepted(original)
                }
                guard stage == .cancelled, query["expectedOperationId"] == original, query["expectedClassId"] == "class" else {
                    return error(409)
                }
                stage = .completed
                return accepted(retry)
            case ("GET", "/api/v1/courses/course/generation"):
                switch stage {
                case .initial: return error(404)
                case .running: return progress(original, phase: "RUNNING", detail: "Preparing class material")
                case .cancelled: return progress(original, phase: "CANCELLED", detail: "Preparation cancelled.")
                case .completed, .submitted: return progress(retry, phase: "COMPLETED", detail: "Class ready.")
                }
            case ("DELETE", "/api/v1/courses/course/generation"):
                guard stage == .running else { return error(409) }
                stage = .cancelled
                return .json(#"{"cancelled":true}"#)
            case ("GET", "/api/v1/classes/class"):
                return .json(classProjection())
            case ("GET", "/api/v1/classes/class/teaching-prelude"):
                return .json(#"{"kind":"NOT_REQUIRED"}"#)
            case ("GET", "/api/v1/classes/class/progress-recovery"):
                return .json(#"{"classId":"class","status":"AVAILABLE","attempt":2,"progressRevision":0,"taskMaterialRevision":"\#(material)"}"#)
            case ("PATCH", "/api/v1/classes/class"):
                return .json(#"{"saved":true,"progressRevision":1}"#)
            case ("POST", "/api/v1/classes/class/submit"):
                struct Answer: Decodable, Equatable { let questionId: String; let selectedIndex: Int }
                struct Submission: Decodable { let answers: [Answer] }
                guard stage == .completed,
                      let submission = try? JSONDecoder().decode(Submission.self, from: body),
                      submission.answers == [Answer(questionId: "greeting-quiz", selectedIndex: 0)] else { return error(409) }
                stage = .submitted
                return .json(result)
            default: return error(404)
            }
        }
    }

    private func error(_ code: Int) -> LocalHTTPServer.Response {
        .init(status: code, headers: [:], body: #"{"error":"Unexpected class fixture request"}"#)
    }

    private func accepted(_ operation: String) -> LocalHTTPServer.Response {
        .init(status: 202, headers: ["Content-Type": "application/json"],
              body: #"{"started":true,"operationId":"\#(operation)","status":"GENERATING"}"#)
    }

    private func progress(_ operation: String, phase: String, detail: String) -> LocalHTTPServer.Response {
        .json(#"{"operationId":"\#(operation)","operationStatus":"\#(phase)","status":"\#(phase)","classId":"class","stage":"Preparing","detail":"\#(detail)","progress":0.2,"currentStep":1,"totalSteps":6,"sections":[]}"#)
    }

    private let result = #"{"passed":false,"overallScore":0.2,"passedSections":1,"totalSections":5,"sections":[{"id":"grammar","skill":"GRAMMAR","score":1,"passed":true}]}"#

    private func classProjection() -> String {
        if stage == .cancelled || stage == .running {
            return #"{"id":"class","courseId":"course","status":"GENERATING","order":1,"passThreshold":0.8,"attempt":1,"submitted":false,"sections":[]}"#
        }
        let submitted = stage == .submitted
        let submission = submitted ? #","submission":{"passed":false,"overallScore":0.2}"# : ""
        return """
            {"id":"class","courseId":"course","status":"\(submitted ? "FAILED" : "AVAILABLE")","order":1,
             "passThreshold":0.8,"attempt":2,"progressRevision":\(submitted ? 1 : 0),
             "taskMaterialRevision":"\(material)","submitted":\(submitted)\(submission),
             "lesson":{"title":"Greeting a friend","level":"A1"},"sections":[
                {"id":"grammar","skill":"GRAMMAR","status":"READY","attempt":2,"questions":[{"id":"greeting-quiz","order":0,"question":"Which word greets a friend?","options":["Hallo","Tschüss"]}],"prompts":[],"writingPrompts":[]},
                {"id":"reading","skill":"READING","status":"READY","attempt":2,"questions":[{"id":"reading-quiz","order":0,"question":"Who was greeted?","options":["Anna","Ben"],"passageText":"Hallo, Anna!"}],"prompts":[],"writingPrompts":[]},
                {"id":"listening","skill":"LISTENING","status":"READY","attempt":2,"questions":[],"prompts":[],"writingPrompts":[],"episode":{"id":"episode","status":"READY","title":"Greeting a friend","audioUrl":"/audio.mp3"}},
                {"id":"speaking","skill":"SPEAKING","status":"READY","attempt":2,"questions":[],"prompts":[{"id":"speaking-prompt","targetPhrase":"Hallo","translation":"Hello"}],"writingPrompts":[]},
                {"id":"writing","skill":"WRITING","status":"READY","attempt":2,"questions":[],"prompts":[],"writingPrompts":[{"id":"writing-prompt","task":"Greet a friend."}]}
             ]}
            """
    }
}
