import XCTest

@MainActor
final class PlayInvitationUITests: XCTestCase {
    func testCameraStartsOnlyAfterChoosingToScan() throws {
        let app = XCUIApplication()
        app.launchEnvironment["SOTTO_UI_TEST_NAMESPACE"] = UUID().uuidString
        app.resetAuthorizationStatus(for: .camera)
        app.launch()
        let cameraAlert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.matching(
            NSPredicate(format: "label CONTAINS[c] %@ AND label CONTAINS[c] %@", "Sotto", "camera")
        ).firstMatch
        let openCamera = app.buttons["Open camera"]
        XCTAssertTrue(openCamera.waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertFalse(cameraAlert.waitForExistence(timeout: 2))
        try tap("Open camera", app: app)
        XCTAssertTrue(openCamera.waitForNonExistence(timeout: 5), app.debugDescription)
        XCTAssertTrue(cameraAlert.waitForExistence(timeout: 5))
        let allow = cameraAlert.buttons.matching(identifier: "Allow").firstMatch
        XCTAssertTrue(allow.waitForExistence(timeout: 5))
        allow.tap()
        XCTAssertTrue(cameraAlert.waitForNonExistence(timeout: 5))
    }

    func testSystemInvitationCreatesAnApprovedProfileAndPlaysAllThreeNativeGames() async throws {
        continueAfterFailure = false
        let fixture = try PlayUIFixture()
        defer {
            let diagnostics = XCTAttachment(string: fixture.diagnostics)
            diagnostics.name = "game-fixture-actions"
            diagnostics.lifetime = .keepAlways
            add(diagnostics)
        }
        let server = try LocalHTTPServer { fixture.respond($0) }
        try await server.start()
        defer { server.stop() }
        let app = XCUIApplication()
        app.launchEnvironment["SOTTO_UI_TEST_NAMESPACE"] = UUID().uuidString
        app.terminate()
        app.resetAuthorizationStatus(for: .camera)
        var url = URLComponents(string: "sotto://play/join")!
        url.queryItems = [URLQueryItem(name: "v", value: "1"), URLQueryItem(name: "server", value: server.url.absoluteString),
            URLQueryItem(name: "code", value: "ABCDEFGHJK23")]
        app.open(try XCTUnwrap(url.url))
        let cameraAlert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.matching(
            NSPredicate(format: "label CONTAINS[c] %@ AND label CONTAINS[c] %@", "Sotto", "camera")
        ).firstMatch
        XCTAssertFalse(cameraAlert.waitForExistence(timeout: 3))
        let name = app.textFields["play.newName"]
        XCTAssertTrue(name.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertFalse(cameraAlert.exists)
        let preview = app.staticTexts["Alex invited you to a little of everything."]
        XCTAssertTrue(preview.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertFalse(name.isEnabled, "The proposed name stays local until conduct is accepted.")
        let conductSwitch = app.switches["play.conductConsent"]
        try tap("play.conductConsent", type: .switch, app: app)
        let conductAccepted = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "1"), object: conductSwitch
        )
        XCTAssertEqual(XCTWaiter.wait(for: [conductAccepted], timeout: 10), .completed, app.debugDescription)
        XCTAssertTrue(name.wait(for: \.isEnabled, toEqual: true, timeout: 10), app.debugDescription)
        try fill("play.newName", value: "Native Sam", app: app)
        let previewReads = server.requests.filter { $0.hasPrefix("GET /api/v1/play/invitations?") }.count
        try tap("Play menu", app: app)
        let joinMenuItem = app.buttons["Join a game"]
        XCTAssertTrue(joinMenuItem.waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertTrue(joinMenuItem.wait(for: \.isHittable, toEqual: true, timeout: 10), app.debugDescription)
        joinMenuItem.tap()
        let refreshedPreview = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            server.requests.filter { $0.hasPrefix("GET /api/v1/play/invitations?") }.count > previewReads
        }, object: nil)
        await fulfillment(of: [refreshedPreview], timeout: 15)
        XCTAssertTrue(preview.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertEqual(name.value as? String, "Native Sam")
        XCTAssertTrue(name.isEnabled)
        let consent = app.switches["Create my learner profile on this server"]
        XCTAssertTrue(consent.waitForExistence(timeout: 5))
        let join = app.buttons["Ask to join as a new learner"]
        XCTAssertTrue(join.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertFalse(join.isEnabled, "Joining requires explicit profile creation consent.")
        try tap("Create my learner profile on this server", type: .switch, app: app)
        let consentAccepted = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "1"), object: consent
        )
        XCTAssertEqual(XCTWaiter.wait(for: [consentAccepted], timeout: 10), .completed, app.debugDescription)
        XCTAssertTrue(join.wait(for: \.isEnabled, toEqual: true, timeout: 10), app.debugDescription)
        try tap("Ask to join as a new learner", app: app)
        try tap("Finish joining", app: app, timeout: 15)
        let firstCard = app.buttons["play.choice.A"]
        XCTAssertTrue(firstCard.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(app.otherElements["play.room.fixture-room"].exists)
        XCTAssertFalse(app.staticTexts["Go for a walk"].exists)
        try tap("Show meanings", app: app)
        XCTAssertTrue(app.staticTexts["Go for a walk"].waitForExistence(timeout: 5))
        try tap("Hide meanings", app: app)
        XCTAssertFalse(app.staticTexts["Go for a walk"].exists)
        try tap("play.choice.A", app: app)
        try tap("Next round", app: app)
        let guess = app.textFields["play.draft.GUESS"]
        XCTAssertTrue(guess.waitForExistence(timeout: 10), app.debugDescription)
        try fill("play.draft.GUESS", value: "Giraffe", app: app)
        try tap("Guess", app: app)
        try tap("Understood", app: app)
        try tap("Next round", app: app)
        let line = app.textFields["play.draft.MESSAGE"]
        XCTAssertTrue(line.waitForExistence(timeout: 10), app.debugDescription)
        try fill("play.draft.MESSAGE", value: "Wir kochen zusammen.", app: app)
        try tap("Send line", app: app)
        XCTAssertTrue(app.staticTexts["Plot twist"].waitForExistence(timeout: 10))
        try fill("play.draft.MESSAGE", value: "Dann nehmen wir mehr Essen mit.", app: app)
        try tap("Send line", app: app)
        try tap("Yes, mission done", app: app)
        try tap("Understood", app: app)
        XCTAssertTrue(app.staticTexts["2 points"].waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertFalse(app.staticTexts["2 messages left together"].exists)
        XCTAssertTrue(app.staticTexts["Plan an evening together."].exists)
        XCTAssertFalse(app.staticTexts["Use your partner’s target language. You share six messages and each have a secret objective."].exists)
        XCTAssertFalse(app.staticTexts["Use a short sentence. Ask your partner for a word or a hint when you need one."].exists)
        let firstLine = app.staticTexts.matching(NSPredicate(format: "label == %@", "Gemeinsame Zeile 1"))
        XCTAssertEqual(firstLine.count, 1, app.debugDescription)
        XCTAssertTrue(app.staticTexts["Partner, Gemeinsame Zeile 1"].exists)
        XCTAssertGreaterThanOrEqual(app.buttons["Leave game"].frame.height, 44)
        try tap("Leave game", app: app)
        let keepPlaying = app.buttons["Keep playing"].firstMatch
        XCTAssertTrue(keepPlaying.waitForExistence(timeout: 5), app.debugDescription)
        keepPlaying.tap()
        XCTAssertTrue(app.buttons["Next round"].waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertFalse(server.requests.contains { $0.contains(#""type":"LEAVE""#) })
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "native-three-game-recap"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertTrue(fixture.acknowledged)
        let requests = server.requests
        let intake = try XCTUnwrap(requests.first { $0.hasPrefix("POST /api/v1/play/invitations ") })
        XCTAssertFalse(intake.lowercased().contains("authorization:"))
        XCTAssertFalse(intake.lowercased().contains("cookie:"))
        XCTAssertTrue(intake.lowercased().contains("x-sotto-play-proof:"))
        XCTAssertFalse(requests.contains { $0.hasPrefix("POST /api/v1/users ") })
        XCTAssertTrue(intake.contains("\"acceptedConductVersion\":1"))
        try tap("Report or block partner", app: app)
        try tap("Block Alex", app: app)
        try tap("Block partner", app: app)
        XCTAssertTrue(app.staticTexts["Your blocked players"].waitForExistence(timeout: 10), app.debugDescription)
        try tap("Report content from your last game", app: app)
        try tap("Send report to server owner", app: app)
        try tap("Blocks and report responses", app: app)
        XCTAssertTrue(app.staticTexts["Server owner's response"].waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.staticTexts["I have closed the game and restricted this profile from partner games."].exists)
        try tap("Close", app: app)
        try tap("Unpair this device", app: app)
        XCTAssertTrue(app.staticTexts["Pair this device"].waitForExistence(timeout: 10))
    }

    private enum InteractionFailure: Error {
        case missingButton(String), invisibleButton(String), disabledButton(String)
        case fieldNotReady(String), unexpectedFieldValue(String, String)
    }

    private func fill(_ identifier: String, value: String, app: XCUIApplication) throws {
        let field = app.textFields[identifier].firstMatch
        guard field.waitForExistence(timeout: 15) else {
            throw InteractionFailure.fieldNotReady(identifier)
        }
        let empty = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let text = field.value as? String
            return text == nil || text == "" || text == field.placeholderValue
        }, object: field)
        guard XCTWaiter.wait(for: [empty], timeout: 10) == .completed else {
            throw InteractionFailure.fieldNotReady(identifier)
        }
        try tap(identifier, type: .textField, app: app)
        field.typeWhenFocused(value)
        let entered = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", value), object: field
        )
        let result = XCTWaiter.wait(for: [entered], timeout: 10)
        guard result == .completed || field.value as? String == value else {
            throw InteractionFailure.unexpectedFieldValue(identifier, String(describing: field.value))
        }
    }

    private func tap(_ title: String, type: XCUIElement.ElementType = .button,
                     app: XCUIApplication, timeout: TimeInterval = 10) throws {
        let named = app.descendants(matching: type)[title].firstMatch
        guard named.waitForExistence(timeout: timeout) else {
            let hierarchy = XCTAttachment(string: app.debugDescription)
            hierarchy.name = "missing-control-\(title)"
            hierarchy.lifetime = .keepAlways
            add(hierarchy)
            throw InteractionFailure.missingButton(title)
        }
        let nestedSwitch = named.children(matching: .switch).firstMatch
        let tapCenter = type == .switch || type == .textField
        var scrolls = 0
        var geometryChecks = 0
        while geometryChecks < 8 {
            geometryChecks += 1
            let control = type == .switch && nestedSwitch.exists ? nestedSwitch : named
            let frame = control.frame
            guard !frame.isEmpty,
                  [frame.minX, frame.minY, frame.maxX, frame.maxY].allSatisfy({ $0.isFinite }) else {
                if tapCenter {
                    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
                    continue
                }
                throw InteractionFailure.invisibleButton(title)
            }
            let bounds = app.frame
            var top = bounds.minY + 8
            var bottom = bounds.maxY - (type == .switch ? 80 : 8)
            let navigation = app.navigationBars.firstMatch
            if navigation.exists, !navigation.frame.contains(frame) { top = max(top, navigation.frame.maxY + 4) }
            let keyboard = app.keyboards.firstMatch
            if keyboard.exists { bottom = min(bottom, keyboard.frame.minY - 8) }
            let viewport = CGRect(x: bounds.minX + 8, y: top, width: bounds.width - 16, height: bottom - top)
            let origin = app.coordinate(withNormalizedOffset: .zero)
            if viewport.contains(frame) {
                if control.isEnabled {
                    // SwiftUI can omit activation points for visible input controls.
                    if tapCenter {
                        guard waitForSettledFrame(control, in: viewport) else { continue }
                        control.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                    } else {
                        guard control.wait(for: \.isHittable, toEqual: true, timeout: timeout) else {
                            throw InteractionFailure.invisibleButton(title)
                        }
                        control.tap()
                    }
                    if type == .switch, named.value as? String != "1" {
                        let toggled = XCTNSPredicateExpectation(
                            predicate: NSPredicate(format: "value == %@", "1"), object: named
                        )
                        if XCTWaiter.wait(for: [toggled], timeout: 1) != .completed {
                            let start = control.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.5))
                            let end = control.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5))
                            start.press(forDuration: 0.05, thenDragTo: end)
                        }
                    }
                    return
                }
                let deadline = ContinuousClock.now.advanced(by: .seconds(timeout))
                while !control.isEnabled {
                    guard ContinuousClock.now < deadline else { throw InteractionFailure.disabledButton(title) }
                    Thread.sleep(forTimeInterval: 0.05)
                }
                continue
            }
            guard scrolls < 6 else { throw InteractionFailure.invisibleButton(title) }
            let scroll = app.scrollViews.containing(type, identifier: title).firstMatch
            guard scroll.exists else { throw InteractionFailure.invisibleButton(title) }
            let visible = scroll.frame.intersection(viewport)
            guard !visible.isNull, visible.width > 0, visible.height > 44 else {
                throw InteractionFailure.invisibleButton(title)
            }
            let upwards = frame.maxY > viewport.maxY
            let start = origin.withOffset(CGVector(dx: visible.midX - bounds.minX,
                dy: visible.minY + visible.height * (upwards ? 0.75 : 0.25) - bounds.minY))
            let end = origin.withOffset(CGVector(dx: visible.midX - bounds.minX,
                dy: visible.minY + visible.height * (upwards ? 0.25 : 0.75) - bounds.minY))
            start.press(forDuration: 0.05, thenDragTo: end)
            scrolls += 1
        }
        throw InteractionFailure.invisibleButton(title)
    }
}
