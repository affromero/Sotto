func testNativeVocabularyEvidence() async throws {
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let tablet = UIDevice.current.userInterfaceIdiom == .pad
    let viewport = Viewport(name: tablet ? "ipad" : "iphone", size: scene.coordinateSpace.bounds.size,
                            layout: tablet ? .regular : .compact, textSize: .large)
    for style: UIUserInterfaceStyle in [.light, .dark] {
        let theme = style == .light ? "light" : "dark"
        let prefix = "evidence-\(viewport.name)-\(theme)-"
        try await evidenceRatings(viewport, style, prefix)
        try await evidencePicker(viewport, style, prefix, notes: false)
        try await evidencePicker(viewport, style, prefix, notes: true)
    }
}

private func evidenceModel() async throws -> SottoAppModel {
    let model = LayoutFixtures.model()
    model.acceptAIProcessing()
    await model.loadCourses(showLoading: false)
    guard model.hasAIConsent, model.courses.first?.id == "daily-german",
          model.activeProfile?.id == "layout-learner" else {
        throw SottoAPIError.message("Synthetic learner or course did not load.")
    }
    return model
}

private func evidenceRoot(_ model: SottoAppModel, _ viewport: Viewport,
                          _ style: UIUserInterfaceStyle) async throws -> MountedViewport {
    let root = RootView().environmentObject(model).environment(\.scenePhase, .active)
    let host = try mount(root, viewport: viewport, style: style)
    for _ in 0..<20 {
        await settle()
        if model.agentUsage != nil { break }
    }
    guard model.agentUsage != nil, !model.agentUsageFailed, model.errorMessage == nil else {
        host.close()
        throw SottoAPIError.message("The native course list did not load.")
    }
    await settle()
    return host
}

private func evidenceSheet(_ host: MountedViewport) async throws -> UIView {
    for _ in 0..<60 {
        await settle()
        if let controller = host.window.rootViewController?.presentedViewController ?? host.content.presentedViewController,
           controller.isViewLoaded, controller.view.window != nil, !controller.isBeingPresented {
            guard !(controller is UIAlertController) else { break }
            for _ in 0..<6 { await settle() }
            controller.view.layoutIfNeeded()
            return controller.view
        }
    }
    throw SottoAPIError.message("The vocabulary sheet did not finish presenting.")
}

private func evidenceRatings(_ viewport: Viewport, _ style: UIUserInterfaceStyle,
                             _ prefix: String) async throws {
    let model = try await evidenceModel()
    let start = try JSONDecoder().decode(SottoPracticeStart.self, from: Data(NativeEvidence.ratings.utf8))
    let client = try XCTUnwrap(model.makeClient())
    let refill = try await client.vocabularyRefill(courseId: "daily-german", sessionId: start.sessionId)
    XCTAssertEqual(refill.status, "NOT_NEEDED")
    XCTAssertTrue(!refill.canRetry)
    XCTAssertNil(refill.request)
    XCTAssertEqual(start.receipt?.studied, 2)
    XCTAssertEqual(start.ratingSummary?.known, 1)
    XCTAssertEqual(start.ratingSummary?.unknown, 1)
    let host = try await evidenceRoot(model, viewport, style)
    defer { host.close() }
    model.presentVocabularyStudy(start, courseId: "daily-german")
    _ = try await evidenceSheet(host)
    for _ in 0..<5 { await settle() }
    XCTAssertEqual(model.practiceStart, start)
    XCTAssertNil(model.errorMessage)
    attach(host.window, name: prefix + "09-ratings")
}

private func evidencePicker(_ viewport: Viewport, _ style: UIUserInterfaceStyle,
                            _ prefix: String, notes: Bool) async throws {
    let model = try await evidenceModel()
    let host = try await evidenceRoot(model, viewport, style)
    defer { host.close() }
    let courseId = notes ? "daily-german" : "german-notes"
    model.openVocabularyStudy(courseId: courseId, courseNotesOnly: notes)
    let sheet = try await evidenceSheet(host)
    XCTAssertEqual(model.vocabularyCourseId, courseId)
    XCTAssertEqual(model.vocabularyCourseNotesOnly, notes)
    let form = try XCTUnwrap(descendants(of: sheet).compactMap { $0 as? UICollectionView }
        .max { $0.contentSize.height < $1.contentSize.height })
    if notes {
        // The phone fits the full task. The tablet sheet needs a small scroll to
        // show the enabled notes switch and the start action in the same frame.
        if viewport.name == "ipad" {
            let toggle = descendants(of: form).compactMap { $0 as? UISwitch }.first
            let midpoint = toggle.map { $0.convert($0.bounds, to: sheet).midY } ?? 183
            await evidenceScroll(form, by: max(0, midpoint - 101))
        }
    } else {
        let client = try XCTUnwrap(model.makeClient())
        let dictionary = try await client.vocabularyDictionary(courseId: courseId, search: "", state: "all", page: 1)
        XCTAssertEqual(dictionary.total, 1)
        XCTAssertEqual(dictionary.words.first?.lemma, "Fahrplan")
        XCTAssertEqual(dictionary.words.first?.translation, "")
        try await evidenceMissingMeaning(form, in: sheet)
    }
    XCTAssertNil(model.errorMessage)
    attach(host.window, name: prefix + (notes ? "16-notes" : "05-missing"))
}

private func evidenceScroll(_ form: UICollectionView, by delta: CGFloat) async {
    let bottom = form.contentSize.height - form.bounds.height + form.adjustedContentInset.bottom
    let offset = max(-form.adjustedContentInset.top, min(form.contentOffset.y + delta, bottom))
    form.setContentOffset(CGPoint(x: 0, y: offset), animated: false)
    for _ in 0..<5 { await settle() }
    form.layoutIfNeeded()
}

private func evidenceMissingMeaning(_ form: UICollectionView, in sheet: UIView) async throws {
    // Move down the native form until the dictionary is realized, then place
    // the search field and the first word at matching heights in both versions.
    for _ in 0..<10 {
        if let field = descendants(of: form).compactMap({ $0 as? UITextField }).first {
            let target = min(310, max(240, sheet.bounds.height - 396))
            await evidenceScroll(form, by: field.convert(field.bounds, to: sheet).minY - target)
            return
        }
        await evidenceScroll(form, by: form.bounds.height * 0.4)
    }
    throw SottoAPIError.message("The dictionary search field did not appear.")
}
