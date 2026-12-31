import XCTest

extension XCUIElement {
    // A field can be hittable before the simulator has handed it keyboard focus.
    @MainActor
    func typeWhenFocused(_ text: String) {
        let focused = NSPredicate(format: "hasKeyboardFocus == true")
        for attempt in 0..<4 {
            if attempt == 1 {
                coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).tap()
            } else if attempt > 1 {
                tap()
            }
            let expectation = XCTNSPredicateExpectation(predicate: focused, object: self)
            if XCTWaiter.wait(for: [expectation], timeout: 5) == .completed {
                typeText(text)
                return
            }
        }
        XCTFail("The text field did not receive keyboard focus.")
    }
}
