import UIKit
import XCTest

@MainActor
func pairFromLink(_ value: String, in app: XCUIApplication) {
    let field = app.textFields["Paste pairing link"]
    tapInViewport(field, in: app, atCenter: true)
    field.typeWhenFocused(value)
    tapInViewport(app.buttons["Pair from link"], in: app)
}

// The keyboard can cover the pairing button. A full-screen swipe may start on
// the keyboard or overshoot, so scroll inside the visible part of the form.
@MainActor
func tapInViewport(_ element: XCUIElement, in app: XCUIApplication, atCenter: Bool = false) {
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
                guard waitForSettledFrame(element, in: viewport) else { continue }
                if atCenter {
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
    XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 10), app.debugDescription)
    element.tap()
}

@MainActor
func waitForSettledFrame(_ element: XCUIElement, in viewport: CGRect) -> Bool {
    var previous = element.frame
    for _ in 0..<15 {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
        let current = element.frame
        if !current.isEmpty, viewport.contains(current),
           abs(current.minX - previous.minX) < 1,
           abs(current.minY - previous.minY) < 1,
           abs(current.width - previous.width) < 1,
           abs(current.height - previous.height) < 1 {
            return true
        }
        previous = current
    }
    return false
}
