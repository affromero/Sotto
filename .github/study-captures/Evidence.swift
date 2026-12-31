func testNativeVocabularyEvidence() async throws {
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let tablet = UIDevice.current.userInterfaceIdiom == .pad
    let viewport = Viewport(name: tablet ? "ipad" : "iphone", size: scene.coordinateSpace.bounds.size,
                            layout: tablet ? .regular : .compact, textSize: .large)
    let sessions = [
        ("07-flashcard", NativeEvidence.cards),
        ("09-ratings", NativeEvidence.ratings),
        ("10-meaning", NativeEvidence.meaning),
        ("12-word", NativeEvidence.word),
        ("13-listening", NativeEvidence.listening),
        ("14-results", NativeEvidence.results),
        ("19-known", NativeEvidence.known),
        ("20-retry", NativeEvidence.retry)
    ]
    for style: UIUserInterfaceStyle in [.light, .dark] {
        let theme = style == .light ? "light" : "dark"
        let prefix = "evidence-\(viewport.name)-\(theme)-"
        try await evidenceCourse(viewport, style, prefix)
        for name in ["03-picker", "05-missing", "16-notes", "18-custom"] {
            try await evidencePicker(viewport, style, prefix, name)
        }
        try await evidenceEditor(viewport, style, prefix)
        for (name, data) in sessions {
            try await evidenceStudy(viewport, style, prefix, name, data)
        }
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

private func evidenceCourse(_ viewport: Viewport, _ style: UIUserInterfaceStyle,
                            _ prefix: String) async throws {
    let model = try await evidenceModel()
    let course = try XCTUnwrap(model.courses.first)
    await model.loadPracticeOverview(courseId: course.id)
    XCTAssertEqual(model.practiceOverview?.due.vocab, 2)
    do {
        let host = try await evidenceRoot(model, viewport, style)
        defer { host.close() }
        for _ in 0..<7 { await settle() }
        attach(host.window, name: prefix + "01-entry")
    }
    let pane = NavigationStack { CourseDetailPane(course: course) }.environmentObject(model)
    let host = try mount(pane, viewport: viewport, style: style)
    defer { host.close() }
    for _ in 0..<10 { await settle() }
    XCTAssertNil(model.errorMessage)
    XCTAssertEqual(model.practiceOverview?.totalVocab, 6)
    attach(host.window, name: prefix + "02-course")
    if let scroll = verticalScrollView(in: host.content.view) {
        let top = -scroll.adjustedContentInset.top
        let bottom = scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom
        let offset = min(top + 360, bottom)
        if offset > top + 44 {
            scroll.setContentOffset(CGPoint(x: 0, y: offset), animated: false)
            for _ in 0..<6 { await settle() }
            attach(host.window, name: prefix + "17-activity")
        }
    }
}

private func evidencePicker(_ viewport: Viewport, _ style: UIUserInterfaceStyle,
                            _ prefix: String, _ name: String) async throws {
    let model = try await evidenceModel()
    let host = try await evidenceRoot(model, viewport, style)
    defer { host.close() }
    let courseId = name == "05-missing" ? "german-notes" : "daily-german"
    let custom = name == "18-custom"
    XCTAssertNil(VocabularyStudyPicker.evidenceMode)
    XCTAssertNil(VocabularyStudyPicker.evidenceChoice)
    if custom { VocabularyStudyPicker.evidenceMode = .flashcards }
    defer {
        VocabularyStudyPicker.evidenceMode = nil
        VocabularyStudyPicker.evidenceChoice = nil
    }
    model.openVocabularyStudy(courseId: courseId, courseNotesOnly: name == "16-notes")
    let sheet = try await evidenceSheet(host)
    XCTAssertEqual(model.vocabularyCourseId, courseId)
    XCTAssertNil(model.errorMessage)
    if custom {
        let choice = try XCTUnwrap(VocabularyStudyPicker.evidenceChoice)
        XCTAssertEqual(choice.mode, .flashcards)
        XCTAssertEqual(choice.focus, .swipe)
        XCTAssertNil(choice.wordIds)
        XCTAssertNil(choice.courseNotesOnly)
    } else {
        XCTAssertNil(VocabularyStudyPicker.evidenceChoice)
        attach(host.window, name: prefix + name)
        guard name == "03-picker" else { return }
    }
    let form = try XCTUnwrap(descendants(of: sheet).compactMap { $0 as? UICollectionView }
        .max { $0.contentSize.height < $1.contentSize.height })
    for _ in 0..<10 {
        if let field = descendants(of: form).compactMap({ $0 as? UITextField }).first {
            // Custom practice immediately precedes the dictionary. Leave room for the inline picker too.
            let margin: CGFloat = custom ? 490 : 56
            let top = field.convert(field.bounds, to: form).minY - form.adjustedContentInset.top - margin
            let limit = form.contentSize.height - form.bounds.height + form.adjustedContentInset.bottom
            let offset = max(-form.adjustedContentInset.top, min(top, limit))
            form.setContentOffset(CGPoint(x: 0, y: offset), animated: false)
            for _ in 0..<5 { await settle() }
            attach(host.window, name: prefix + (custom ? name : "04-dictionary"))
            return
        }
        let next = form.contentOffset.y + form.bounds.height * 0.42
        form.setContentOffset(CGPoint(x: 0, y: next), animated: false)
        await settle()
    }
    throw SottoAPIError.message("The dictionary search field did not appear.")
}

private func evidenceEditor(_ viewport: Viewport, _ style: UIUserInterfaceStyle,
                            _ prefix: String) async throws {
    let model = try await evidenceModel()
    let dictionary = try JSONDecoder().decode(SottoDictionary.self, from: Data(NativeEvidence.dictionary.utf8))
    let word = try XCTUnwrap(dictionary.words.first)
    let host = try await evidenceRoot(model, viewport, style)
    defer { host.close() }
    let editor = VocabularyMeaningEditor(courseId: "daily-german", word: word, onSave: {})
    let content = editor
    let controller = UIHostingController(rootView: content.environmentObject(model)
        .environment(\.sottoLayout, viewport.layout).environment(\.dynamicTypeSize, viewport.textSize))
    controller.modalPresentationStyle = .pageSheet
    host.content.present(controller, animated: false)
    let sheet = try await evidenceSheet(host)
    XCTAssertTrue(descendants(of: sheet).compactMap { $0 as? UITextField }.contains { $0.text == word.translation })
    attach(host.window, name: prefix + "06-editor")
}

private func evidenceStudy(_ viewport: Viewport, _ style: UIUserInterfaceStyle,
                           _ prefix: String, _ name: String, _ data: String) async throws {
    let model = try await evidenceModel()
    let host = try await evidenceRoot(model, viewport, style)
    defer { host.close() }
    let start = try JSONDecoder().decode(SottoPracticeStart.self, from: Data(data.utf8))
    model.presentVocabularyStudy(start, courseId: "daily-german")
    let sheet = try await evidenceSheet(host)
    XCTAssertEqual(model.practiceStart, start)
    XCTAssertNil(model.errorMessage)
    if name == "19-known" || name == "20-retry" {
        XCTAssertEqual(start.receipt?.studied, 2)
        XCTAssertEqual(start.ratingSummary?.known, name == "19-known" ? 2 : 1)
        XCTAssertEqual(model.vocabularyMisses(for: start).count, name == "19-known" ? 0 : 1)
        let client = try XCTUnwrap(model.makeClient())
        let refill = try await client.vocabularyRefill(courseId: "daily-german", sessionId: start.sessionId)
        XCTAssertEqual(refill.status, name == "19-known" ? "AVAILABLE" : "FAILED")
        XCTAssertEqual(refill.canRetry, name == "20-retry")
        XCTAssertEqual(refill.request?.triggerSessionId, start.sessionId)
        _ = try refill.swipeContinuation(after: start.sessionId)
        for _ in 0..<4 { await settle() }
    }
    if start.receipt == nil {
        let firstCard = try XCTUnwrap(model.practiceStart?.cards?.first)
        XCTAssertNil(firstCard.feedback)
        XCTAssertTrue(!firstCard.prompt.isEmpty)
        if start.mode != "FLASHCARDS" {
            XCTAssertTrue(descendants(of: sheet).contains { $0 is UITextField })
        }
    }
    attach(host.window, name: prefix + name)
    guard name == "07-flashcard" || name == "10-meaning" else { return }
    let flashcard = name == "07-flashcard"
    let updated = flashcard ? NativeEvidence.revealed : NativeEvidence.correction
    let reply = try JSONDecoder().decode(SottoPracticeStart.self, from: Data(updated.utf8))
    XCTAssertEqual(start.sessionId, reply.sessionId)
    XCTAssertEqual(start.cards?.map(\.id), reply.cards?.map(\.id))
    model.practiceStart = reply
    for _ in 0..<9 { await settle() }
    XCTAssertEqual(model.practiceStart?.cards?.first?.feedback?.meaning, "train station")
    attach(host.window, name: prefix + (flashcard ? "08-feedback" : "11-correction"))
}
