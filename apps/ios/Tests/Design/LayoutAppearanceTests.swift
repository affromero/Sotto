import SwiftUI
import UIKit
import XCTest

@testable import Sotto

@MainActor
final class LayoutAppearanceTests: XCTestCase {
    func testSpeakingActivityHidesTheOriginalLearnersPromptAfterProfileSwitch() async throws {
        let model = LayoutFixtures.model()
        let owner = SottoLearnerIdentity(try XCTUnwrap(model.makeClient()))
        let detail = try LayoutFixtures.classDetail()
        let prompt = try XCTUnwrap(detail.sections.flatMap(\.prompts).first)
        let content = ClassSpeakingPracticeView(source: .practice(sessionId: "saved"), prompts: [prompt],
            activityOwner: owner).environmentObject(model)
        let host = try mount(content, viewport: viewports[0], style: .light)
        defer { host.close() }
        await settle()
        var text = descendants(of: host.content.view).compactMap { ($0 as? UITextView)?.text }
        XCTAssertTrue(text.contains(prompt.targetPhrase))

        var credentials = try XCTUnwrap(model.credentials)
        credentials.selectedProfile = PlayTestIdentity.profile("another-learner")
        try model.persistCredentials(credentials)
        await settle()
        text = descendants(of: host.content.view).compactMap { ($0 as? UITextView)?.text }
        XCTAssertFalse(text.contains(prompt.targetPhrase))
    }

    func testCoursePracticeAndVocabularyActionsFitPhoneTabletAndLargeText() async throws {
        let course = try LayoutFixtures.course()
        let overview = try LayoutFixtures.practiceOverview()
        let lesson = try JSONDecoder().decode(SottoCourseClassSummary.self, from: Data(#"""
        {"id":"travel","order":2,"status":"AVAILABLE","attempt":1,
         "lesson":{"title":"Getting around the city by train","level":"A2"}}
        """#.utf8))
        let cover = try XCTUnwrap(CourseCover.artwork)
        XCTAssertGreaterThan(cover.size.width, cover.size.height)
        let actions = VStack(alignment: .leading, spacing: 18) {
            CourseHeroPanel(title: "German for everyday conversations", course: course,
                            isManualPlacement: true, onPlacement: {})
            CourseActionGrid(lesson: lesson, primaryTitle: "Resume class", primaryIcon: "play.fill",
                generating: false, onPrimary: {}, onPractice: { _ in }, due: overview,
                onLive: {}, onExam: {}, onPlacement: {}, onWorkbook: {}, onMemory: {})
        }
        .padding(18).background(SottoTheme.paper)
        let narrow = Viewport(name: "phone375-extra-large", size: CGSize(width: 375, height: 812),
                              layout: .compact, textSize: .xLarge)
        for viewport in [viewports[0], viewports[1], viewports[2], viewports[3], viewports[5], viewports[6], viewports[7], narrow] {
            let size = measuredSize(actions, viewport: viewport)
            XCTAssertLessThanOrEqual(size.width, viewport.size.width + 1)
            let host = try mount(ScrollView { actions }, viewport: viewport, style: .light)
            defer { host.close() }
            await settle()
            let scroll = try XCTUnwrap(descendants(of: host.content.view).compactMap { $0 as? UIScrollView }.first)
            XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1, viewport.name)
            attach(host.content.view, name: "course-practice-actions-\(viewport.name)")
        }
    }

    func testVocabularyReviewAndLongDictionaryWordsFitCompactAndRegularColumns() async throws {
        let dictionary = try JSONDecoder().decode(SottoDictionary.self, from: Data(#"""
        {"words":[{"id":"first","lemma":"Geschwindigkeitsbegrenzung","translation":"speed limit",
          "acceptedMeanings":[],"partOfSpeech":"noun","state":"due","mastery":0.42,"reviews":3,
          "lastReviewed":"2026-04-02T15:00:00Z","sourceCount":1,
          "sources":[{"name":"Road signs","quote":"In der Stadt","meaning":"in town","materialId":"source"}]},
          {"id":"missing","lemma":"  ","translation":"station","acceptedMeanings":[],
           "state":"unseen","mastery":0,"reviews":0,"sourceCount":0,"sources":[]},
          {"id":"blank","lemma":"Fahrkartenautomat","translation":"  ","acceptedMeanings":[],
           "state":"unseen","mastery":0,"reviews":0,"sourceCount":0,"sources":[]}],
          "total":3,"page":1,"pages":1,"materials":[],
          "counts":{"total":80,"unseen":12,"due":4,"strong":8,"delayedRecall":{"correct":6,"total":8}}}
        """#.utf8))
        let word = try XCTUnwrap(dictionary.words.first)
        let missing = try XCTUnwrap(dictionary.words.first(where: { $0.id == "missing" }))
        let blank = try XCTUnwrap(dictionary.words.last)
        XCTAssertNil(dictionary.counts.hasStudyWords)
        XCTAssertTrue(word.hasMeaning)
        XCTAssertFalse(blank.hasMeaning)
        let panel = VStack(alignment: .leading, spacing: 16) {
            VocabularyStudyOverview(courseTitle: "German for everyday conversations",
                                    counts: dictionary.counts, total: dictionary.counts.total,
                                    courseNotesOnly: false, onStart: { _ in })
            VocabularyWordRow(courseId: "course", word: word, selected: true, canAdd: false,
                              disabled: false, onSelect: {}, onEdit: {})
            VocabularyWordRow(courseId: "course", word: blank, selected: false, canAdd: true,
                              disabled: false, onSelect: {}, onEdit: {})
            VocabularyWordRow(courseId: "course", word: missing, selected: false, canAdd: true,
                              disabled: false, onSelect: {}, onEdit: {})
        }
        .padding(20)
        .environmentObject(LayoutFixtures.model())
        for viewport in [viewports[1], viewports[2], viewports[5], viewports[7], viewports[8]] {
            let size = measuredSize(panel, viewport: viewport)
            XCTAssertLessThanOrEqual(size.width, viewport.size.width + 1, viewport.name)
            let host = try mount(ScrollView { panel }, viewport: viewport, style: .dark)
            defer { host.close() }
            await settle()
            let scroll = try XCTUnwrap(descendants(of: host.content.view).compactMap { $0 as? UIScrollView }.first)
            XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1)
            attach(host.content.view, name: "vocabulary-home-\(viewport.name)")
        }
        for (entry, viewport) in [(blank, viewports[5]), (word, viewports[3])] {
            let editor = NavigationStack {
                VocabularyMeaningEditor(courseId: "course", word: entry, onSave: {})
            }
            .environmentObject(LayoutFixtures.model())
            let host = try mount(editor, viewport: viewport, style: .light)
            defer { host.close() }
            await settle()
            let field = try XCTUnwrap(descendants(of: host.content.view).compactMap { $0 as? UITextField }
                .first { $0.placeholder == "Primary meaning" })
            XCTAssertEqual(field.text ?? "", entry.hasMeaning ? entry.translation : "")
            let scroll = try XCTUnwrap(scrollAncestor(of: field))
            XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1, viewport.name)
            attach(host.content.view, name: "vocabulary-meaning-\(viewport.name)")
        }
    }

    func testClassDialogueFitsPhoneTabletAndLargeText() async throws {
        let episode = try JSONDecoder().decode(SottoEpisode.self, from: Data(#"""
        {"id":"layout-conversation","audioUrl":"/api/v1/storage/conversation.mp3","status":"READY",
         "segments":[
          {"id":"turn-one","speaker":"Mia","text":"Ich finde kurze Reisen sinnvoll, weil man auch in kurzer Zeit Neues entdecken kann.","audioUrl":"/api/v1/storage/mia.mp3","order":0,"startTime":0,"duration":4},
          {"id":"turn-two","speaker":"Leo","text":"Ich verstehe deinen Punkt. Trotzdem würde ich lieber länger an einem Ort bleiben.","audioUrl":"/api/v1/storage/leo.mp3","order":1,"startTime":4.5,"duration":5}
         ]}
        """#.utf8))
        for viewport in [viewports[0], viewports[1], viewports[2], viewports[3]] {
            for style in [UIUserInterfaceStyle.light, .dark] {
                let content = LearnerAudioPlayer(reference: try XCTUnwrap(episode.audioUrl),
                    turns: try XCTUnwrap(episode.segments))
                    .environmentObject(LayoutFixtures.model())
                    .padding(18).background(SottoTheme.paper)
                XCTAssertLessThanOrEqual(measuredSize(content, viewport: viewport).width,
                    viewport.size.width + 1, "The dialogue must wrap in \(viewport.name).")
                let host = try mount(ScrollView { content }, viewport: viewport, style: style)
                defer { host.close() }
                await settle()
                attach(host.content.view, name: "class-dialogue-\(viewport.name)-\(style.rawValue)")
                if let scroll = verticalScrollView(in: host.content.view) {
                    scrollToEnd(scroll)
                    await settle()
                    attach(host.content.view, name: "class-dialogue-end-\(viewport.name)-\(style.rawValue)")
                }
            }
        }
    }

    func testNativePartnerGamesWrapAt375PointsAndLargeTabletTextInBothAppearances() async throws {
        let fixtures = try PlayTestFixtures.load()
        let phone = Viewport(name: "play-phone-375", size: CGSize(width: 375, height: 812),
            layout: .compact, textSize: .large)
        let tablet = Viewport(name: "play-narrow-tablet", size: CGSize(width: 540, height: 700),
            layout: .regular, textSize: .accessibility3)
        for roundName in ["initial-0-HOST", "initial-2-HOST", "message-3-4-HOST", "finished-4-HOST"] {
            let room = try fixtures.room(round: roundName)
            let round = try XCTUnwrap(room.round)
            let model = SottoAppModel(credentials: PlayTestIdentity.connection(server: LayoutFixtures.server),
                credentialStore: PlayCredentialMemoryStore(), playStore: PlayMemoryStore())
            for viewport in [phone, tablet] {
                for style in [UIUserInterfaceStyle.light, .dark] {
                    let content = PlayRoundView(coordinator: model.play, room: room, round: round)
                        .environmentObject(model).padding(18).background(SottoTheme.paper)
                    let host = try mount(ScrollView { content }, viewport: viewport, style: style)
                    defer { host.close() }
                    await settle()
                    let scroll = try XCTUnwrap(descendants(of: host.content.view).compactMap { $0 as? UIScrollView }
                        .first { $0.isScrollEnabled && $0.bounds.width > host.content.view.bounds.width * 0.7 })
                    XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1,
                        "The native game must fit \(viewport.name) with \(style).")
                    attach(host.content.view, name: "play-\(roundName)-\(viewport.name)-\(style.rawValue)")
                    if roundName == "finished-4-HOST", viewport.name == tablet.name {
                        let viewportHeight = scroll.bounds.height
                        let maximumOffset = scroll.contentSize.height - viewportHeight + scroll.adjustedContentInset.bottom
                        XCTAssertGreaterThan(maximumOffset, 0, "The large-text Mission recap needs vertical scrolling.")
                        let objectiveOffset = min(maximumOffset, viewportHeight * 0.45)
                        scroll.setContentOffset(CGPoint(x: 0, y: objectiveOffset), animated: false)
                        await settle()
                        XCTAssertEqual(scroll.contentOffset.y, objectiveOffset, accuracy: 1)
                        attach(host.content.view, name: "play-finished-mission-scroll-\(style.rawValue)")
                    }
                }
            }
        }
    }

    func testClassTeachingFitsPhoneTabletAndNarrowReadingColumns() async throws {
        let detail = try LayoutFixtures.classDetail()
        let teaching = try XCTUnwrap(detail.teaching)
        let scope = XCTAttachment(string:
            "Actual hosted SwiftUI views use synthetic viewport widths and fixtures. " +
            "Landscape-width and split-width cases do not rotate the simulator or invoke system Split View."
        )
        scope.name = "layout-matrix-scope"
        scope.lifetime = .keepAlways
        add(scope)
        for viewport in viewports {
            for style in [UIUserInterfaceStyle.light, .dark] {
                let content = VStack(alignment: .leading, spacing: 20) {
                    ClassHeroHeader(
                        classDetail: detail, answeredCount: 0, questionCount: 1,
                        completionProgress: 0, completionPercent: 0
                    )
                    ClassTeachingView(classId: "class-layout", teaching: teaching, onSelectionHelp: { _, _ in })
                }
                .padding(viewport.layout == .compact ? 16 : 28)
                .background(SottoTheme.paper)
                let measured = measuredSize(content, viewport: viewport)
                XCTAssertLessThanOrEqual(
                    measured.width, viewport.size.width + 1,
                    "Teaching must wrap inside \(viewport.name), \(style)."
                )
                let host = try mount(ScrollView { content }, viewport: viewport, style: style)
                defer { host.close() }
                await settle()
                attach(host.content.view, name: "teaching-\(viewport.name)-\(style.rawValue)")
                let purpose = try XCTUnwrap(descendants(of: host.content.view)
                    .compactMap { $0 as? UITextView }.first {
                        $0.text == teaching.explanation.components(separatedBy: "\n\n").first
                    })
                let scroll = try XCTUnwrap(scrollAncestor(of: purpose))
                let start = purpose.convert(purpose.bounds, to: scroll).minY
                scroll.setContentOffset(CGPoint(x: 0, y: start), animated: false)
                await settle()
                attach(host.content.view,
                       name: "teaching-detail-\(viewport.name)-\(style.rawValue)")
                if viewport.textSize.isAccessibilitySize {
                    let skills = try mount(
                        ScrollView {
                            ClassSkillMap(sections: detail.sections)
                                .padding(viewport.layout == .compact ? 32 : 54)
                        }, viewport: viewport, style: style
                    )
                    await settle()
                    attach(skills.content.view,
                           name: "skills-\(viewport.name)-\(style.rawValue)")
                    skills.close()
                }
            }
        }
    }

    func testPrerequisiteDirectionsFitTheTeachingAndPracticeLayouts() async throws {
        let detail = try LayoutFixtures.classDetail()
        let teaching = try XCTUnwrap(detail.teaching)
        let tasks: [[String: String]] = detail.sections.flatMap { section in
            section.questions.map { ["sectionId": section.id, "taskId": $0.id, "kind": "question", "instruction": "Lee la frase y elige una respuesta usando lo aprendido."] } +
            section.prompts.map { ["sectionId": section.id, "taskId": $0.id, "kind": "speaking", "instruction": "Lee en voz alta la frase que aparece en ruso."] } +
            section.writingPrompts.map { ["sectionId": section.id, "taskId": $0.id, "kind": "writing", "instruction": "Escribe una frase que exprese el mismo significado."] }
        }
        let body: [String: Any] = [
            "status": "READY", "receiptId": "00000000-0000-4000-a000-000000000001", "acknowledged": false,
            "request": ["sourceHash": String(repeating: "a", count: 64), "snapshotHash": String(repeating: "b", count: 64)],
            "nativeLang": "es", "targetLang": "ru",
            "content": ["title": "Antes de practicar", "explanation": "Primero aprende las ideas básicas.",
                        "examples": [["target": "Вода", "meaning": "Agua", "explanation": "Una palabra."]],
                        "directions": ["guided": "Usa el ejemplo para intentar una frase nueva.", "tasks": tasks]]
        ]
        let prerequisite = try JSONDecoder().decode(SottoClassPrerequisiteResponse.self,
            from: JSONSerialization.data(withJSONObject: body))
        for viewport in [viewports[0], viewports[3]] {
            let lesson = ClassTeachingView(classId: detail.id, teaching: teaching,
                prerequisite: prerequisite, onSelectionHelp: { _, _ in })
                .padding(16).environmentObject(LayoutFixtures.model())
            XCTAssertLessThanOrEqual(measuredSize(lesson, viewport: viewport).width, viewport.size.width + 1)
            for section in detail.sections where !section.questions.isEmpty || !section.prompts.isEmpty || !section.writingPrompts.isEmpty {
                let model = LayoutFixtures.model()
                let owner = SottoLearnerIdentity(try XCTUnwrap(model.makeClient()))
                let practice = ClassSectionView(classId: detail.id, section: section,
                    answers: .constant([:]), drafts: WritingDraftStore(), pencilWorkbook: false,
                    classAttempt: 1, activityOwner: owner, pencilToolPicker: WorkbookTools.makeWorkbookToolPicker(),
                    prerequisite: prerequisite, onPencilReviewRequired: { _, _ in }, onSelectionHelp: { _, _ in })
                    .environmentObject(model)
                let host = try mount(ScrollView { practice }, viewport: viewport, style: .light)
                await settle()
                let scroll = try XCTUnwrap(verticalScrollView(in: host.content.view))
                XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1)
                attach(host.content.view, name: "prerequisite-\(section.skill)-\(viewport.name)")
                host.close()
            }
        }
    }

    func testLargeTextConsentRemainsVerticallyScrollableWithoutSideScrolling() async throws {
        for (viewport, style) in [viewports[0], viewports[3]].flatMap({ viewport in
            [UIUserInterfaceStyle.light, .dark].map { (viewport, $0) }
        }) {
            let content = PrivacyConsentView(
                serverURL: LayoutFixtures.server, onAccept: {}, onDecline: {}
            )
            let host = try mount(content, viewport: viewport, style: style)
            defer { host.close() }
            await settle()
            let scroll = try XCTUnwrap(verticalScrollView(in: host.content.view))
            XCTAssertGreaterThan(scroll.contentSize.height, scroll.bounds.height)
            scrollToEnd(scroll)
            await settle()
            XCTAssertGreaterThan(scroll.contentOffset.y, 0)
            XCTAssertLessThanOrEqual(
                scroll.contentSize.width, scroll.bounds.width + 1,
                "Consent must remain vertically readable without side scrolling."
            )
            attach(host.content.view, name: "consent-actions-\(viewport.name)-\(style.rawValue)")
        }
    }

    func testPairingCanRevealLastFieldWhenKeyboardLeavesShortTabletViewport() async throws {
        let viewport = Viewport(
            name: "tablet-keyboard", size: CGSize(width: 1024, height: 360),
            layout: .regular, textSize: .xxxLarge
        )
        let host = try mount(
            PairingView().environmentObject(LayoutFixtures.model()),
            viewport: viewport, style: .dark
        )
        defer { host.close() }
        await settle()
        let field = try XCTUnwrap(
            descendants(of: host.content.view).compactMap { $0 as? UITextField }
                .first { $0.placeholder == "Paste pairing link" }
        )
        let scroll = try XCTUnwrap(scrollAncestor(of: field))
        XCTAssertGreaterThan(scroll.contentSize.height, scroll.bounds.height)
        scroll.scrollRectToVisible(field.convert(field.bounds, to: scroll), animated: false)
        await settle()
        let visible = scroll.bounds.insetBy(dx: -1, dy: -1)
        XCTAssertTrue(visible.contains(field.convert(field.bounds, to: scroll)))
        attach(host.content.view, name: "pairing-short-tablet-last-field")
        XCTAssertFalse(descendants(of: host.content.view).compactMap { $0 as? UILabel }.contains {
            $0.text == "Camera unavailable. Paste the pairing link instead."
        })
        let formFrame = scroll.convert(scroll.bounds, to: host.content.view)
        let scannerScroll = try XCTUnwrap(descendants(of: host.content.view)
            .compactMap { $0 as? UIScrollView }.first {
                $0 !== scroll && $0.contentSize.height > $0.bounds.height
                    && $0.convert($0.bounds, to: host.content.view).minX >= formFrame.maxX - 1
            })
        XCTAssertFalse(scannerScroll === scroll,
                       "The scanner and manual form must scroll independently.")
        XCTAssertGreaterThan(scannerScroll.contentSize.height, scannerScroll.bounds.height)
        scrollToEnd(scannerScroll)
        await settle()
        attach(host.content.view, name: "pairing-short-tablet-scanner-instructions")
    }

    func testSettingsSheetKeepsProfileEditorInsideNarrowTablet() async throws {
        let narrowSheet = Viewport(
            name: "narrow-settings-sheet", size: CGSize(width: 540, height: 700),
            layout: .regular, textSize: .accessibility3
        )
        for (viewport, style) in [viewports[0], narrowSheet].flatMap({ viewport in
            [UIUserInterfaceStyle.light, .dark].map { (viewport, $0) }
        }) {
            let host = try mount(
                SettingsView().environmentObject(LayoutFixtures.model()),
                viewport: viewport, style: style
            )
            defer { host.close() }
            let editor = try await nameEditor(in: host.content.view)
            let scroll = try XCTUnwrap(scrollAncestor(of: editor))
            scroll.scrollRectToVisible(editor.convert(editor.bounds, to: scroll), animated: false)
            await settle()
            XCTAssertTrue(scroll.bounds.insetBy(dx: -1, dy: -1)
                .contains(editor.convert(editor.bounds, to: scroll)))
            XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1)
            attach(host.content.view, name: "settings-profile-\(viewport.name)-\(style.rawValue)")
            scrollToEnd(scroll)
            await settle()
            attach(host.content.view, name: "settings-details-\(viewport.name)-\(style.rawValue)")
        }
    }

    func testBothClassModesKeepWritingEditorInsideScrollableViewport() async throws {
        let detail = try LayoutFixtures.classDetail()
        for (viewport, style) in [viewports[0], viewports[3]].flatMap({ viewport in
            [UIUserInterfaceStyle.light, .dark].map { (viewport, $0) }
        }) {
            for workbook in [false, true] {
                let model = LayoutFixtures.model()
                model.pencilWorkbook = workbook
                let content = ClassSessionView(
                    classDetail: detail, progress: LearningProgressStore(),
                    drafts: WritingDraftStore(), initialSectionId: "layout-writing"
                ).environmentObject(model)
                let host = try mount(content, viewport: viewport, style: style)
                defer { host.close() }
                await settle()
                let scroll = try XCTUnwrap(verticalScrollView(in: host.content.view))
                scrollToEnd(scroll)
                await settle()
                let editor = try XCTUnwrap(descendants(of: host.content.view)
                    .compactMap { $0 as? UITextView }.first { $0.isEditable })
                for _ in 0..<5 {
                    host.content.view.layoutIfNeeded()
                    scroll.scrollRectToVisible(editor.convert(editor.bounds, to: scroll), animated: false)
                    await settle()
                    if scroll.bounds.intersects(editor.convert(editor.bounds, to: scroll)) { break }
                }
                let editorFrame = editor.convert(editor.bounds, to: scroll)
                XCTAssertLessThanOrEqual(editorFrame.width, scroll.bounds.width + 1)
                XCTAssertTrue(scroll.bounds.intersects(editorFrame))
                attach(host.content.view,
                       name: "class-writing-\(viewport.name)-workbook\(workbook)-\(style.rawValue)")
                scrollToEnd(scroll)
                await settle()
                attach(host.content.view,
                       name: "class-footer-\(viewport.name)-workbook\(workbook)-\(style.rawValue)")
            }
        }
    }

    func testClassOpensWithAcceptedTeachingAndKeepsTheGuidedAnswerHidden() async throws {
        let detail = try LayoutFixtures.classDetail()
        let teaching = try XCTUnwrap(detail.teaching)
        for viewport in viewports {
            for style in [UIUserInterfaceStyle.light, .dark] {
                let content = ClassSessionView(classDetail: detail, progress: LearningProgressStore(),
                    drafts: WritingDraftStore()).environmentObject(LayoutFixtures.model())
                let host = try mount(content, viewport: viewport, style: style)
                defer { host.close() }
                await settle()
                let text = descendants(of: host.content.view).compactMap { ($0 as? UITextView)?.text }
                for paragraph in teaching.explanation.components(separatedBy: "\n\n") {
                    XCTAssertTrue(text.contains(paragraph))
                }
                for example in teaching.workedExamples {
                    XCTAssertTrue(text.contains(example.prompt))
                    XCTAssertTrue(text.contains(example.answer))
                    XCTAssertTrue(text.contains(example.explanation))
                }
                let navigation = try XCTUnwrap(descendants(of: host.content.view)
                    .compactMap { $0 as? UINavigationBar }.first)
                XCTAssertEqual(navigation.topItem?.title, "Class \(detail.order)")
                XCTAssertFalse(text.contains(teaching.guidedPractice.answer))
                XCTAssertFalse(text.contains(detail.sections[0].questions[0].question))
                let explanation = try XCTUnwrap(descendants(of: host.content.view)
                    .compactMap { $0 as? UITextView }.first {
                        $0.text == teaching.explanation.components(separatedBy: "\n\n").first
                    })
                let scroll = try XCTUnwrap(scrollAncestor(of: explanation))
                XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1)
                attach(host.content.view,
                    name: "class-lesson-before-practice-\(viewport.name)-\(style.rawValue)")
            }
        }
    }

    func testClassPracticeShowsOneQuestionAndOnlyExplainsAnAnsweredChoice() async throws {
        let detail = try LayoutFixtures.classDetail()
        let section = try XCTUnwrap(detail.sections.first)
        let question = try XCTUnwrap(section.questions.first)
        for answered in [false, true] {
            let content = ClassSectionView(classId: detail.id, section: section,
                answers: .constant(answered ? [question.id: 0] : [:]), drafts: WritingDraftStore(),
                pencilWorkbook: false, classAttempt: 1, pencilToolPicker: WorkbookTools.makeWorkbookToolPicker(),
                onPencilReviewRequired: { _, _ in }, onSelectionHelp: { _, _ in })
            let host = try mount(ScrollView { content }, viewport: viewports[0], style: .light)
            defer { host.close() }
            await settle()
            let text = descendants(of: host.content.view).compactMap { ($0 as? UITextView)?.text }
            XCTAssertTrue(text.contains(question.question))
            XCTAssertFalse(text.contains(section.questions[1].question))
            XCTAssertEqual(text.contains(try XCTUnwrap(question.explanation)), answered)
            attach(host.content.view, name: "class-question-answered-\(answered)")
        }
    }

    func testPresentedSettingsSheetSupportsFocusedProfileEditing() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }.first)
        let previousWindow = scene.windows.first { $0.isKeyWindow }
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .dark
        let root = UIViewController()
        window.rootViewController = root
        window.makeKeyAndVisible()
        defer {
            window.endEditing(true)
            root.dismiss(animated: false)
            window.isHidden = true
            previousWindow?.makeKeyAndVisible()
        }
        let layout: SottoLayoutMode = UIDevice.current.userInterfaceIdiom == .pad
            ? .regular : .compact
        let content = SettingsView().environmentObject(LayoutFixtures.model())
            .environment(\.sottoLayout, layout)
            .environment(\.dynamicTypeSize, .accessibility3)
        let sheet = UIHostingController(rootView: content)
        sheet.traitOverrides.preferredContentSizeCategory = .accessibilityExtraLarge
        sheet.modalPresentationStyle = .formSheet
        root.present(sheet, animated: false)
        let editor = try await nameEditor(in: sheet.view)
        XCTAssertTrue(editor.becomeFirstResponder())
        for _ in 0..<40 {
            sheet.view.layoutIfNeeded()
            if sheet.view.keyboardLayoutGuide.layoutFrame.height > 80 { break }
            await settle()
        }
        let scroll = try XCTUnwrap(scrollAncestor(of: editor))
        scroll.scrollRectToVisible(editor.convert(editor.bounds, to: scroll), animated: false)
        await settle()
        let frame = editor.convert(editor.bounds, to: window)
        XCTAssertTrue(sheet.view.convert(sheet.view.bounds, to: window).intersects(frame))
        let keyboard = sheet.view.convert(sheet.view.keyboardLayoutGuide.layoutFrame, to: window)
        if keyboard.height > 80 {
            XCTAssertLessThanOrEqual(frame.maxY, keyboard.minY + 1)
        }
        editor.insertText(" layout")
        XCTAssertTrue(editor.text?.contains("layout") == true)
        let keyboardProof = XCTAttachment(string:
            "Synthetic Settings sheet on \(UIDevice.current.model). " +
            "Keyboard frame: \(keyboard). Editor frame: \(frame). " +
            "An onscreen keyboard is verified only when its height exceeds80pt."
        )
        keyboardProof.name = "settings-sheet-keyboard-geometry"
        keyboardProof.lifetime = .keepAlways
        add(keyboardProof)
        attach(window, name: "presented-settings-sheet-focused-editor")
    }

    func testLongMaterialNamesAndWritingGuidanceFitNarrowPhoneColumn() async throws {
        let detail = try LayoutFixtures.classDetail()
        let prompt = try XCTUnwrap(detail.sections.last?.writingPrompts.first)
        let drafts = WritingDraftStore()
        let material = SottoCourseMaterial(
            id: "synthetic-material",
            name: "German vocabulary and exercise guidance (reviewed transcription).txt",
            mimeType: "text/plain", byteSize: 512,
            textRetained: false, legacyTextUrl: nil
        )
        let content = VStack(alignment: .leading, spacing: 24) {
            CourseMaterialList(materials: [material])
            WritingPracticeView(
                drafts: drafts, prompts: [prompt], offersHandwriting: false,
                onSelectionHelp: { _, _ in }
            )
        }
        .padding(18)
        .environmentObject(LayoutFixtures.model())
        let viewport = viewports[0]
        for style in [UIUserInterfaceStyle.light, .dark] {
            let measured = measuredSize(content, viewport: viewport)
            let host = try mount(ScrollView { content }, viewport: viewport, style: style)
            defer { host.close() }
            await settle()
            XCTAssertLessThanOrEqual(measured.width, viewport.size.width + 1)
            let editor = try XCTUnwrap(descendants(of: host.content.view)
                .compactMap { $0 as? UITextView }.first { $0.isEditable })
            XCTAssertLessThanOrEqual(editor.bounds.width, viewport.size.width - 36)
            XCTAssertGreaterThan(editor.bounds.height, 100)
            attach(host.content.view, name: "phone375-materials-and-writing-guidance-\(style.rawValue)")
        }
    }

    func testNarrowVocabularySessionKeepsActionsBelowTheTitleAndTime() async throws {
        let overview = try JSONDecoder().decode(SottoPracticeOverview.self, from: Data(#"""
        {"due":{"vocab":2,"grammar":0},"totalVocab":12,"recent":[
          {"id":"saved","kind":"VOCAB","status":"ACTIVE","vocabularyFormat":"FLASHCARDS",
           "startedAt":"2026-06-12T10:00:00.000Z"}
        ]}
        """#.utf8))
        let panel = PracticeDuePanel(overview: overview, onResume: { _ in }, onDelete: { _ in })
            .padding(18).environmentObject(LayoutFixtures.model())
        let phone = measuredSize(panel, viewport: viewports[1])
        let tablet = measuredSize(panel, viewport: viewports[2])
        XCTAssertGreaterThanOrEqual(phone.height, tablet.height + 44)
        for viewport in [viewports[1], viewports[2], viewports[5], viewports[7], viewports[8]] {
            XCTAssertLessThanOrEqual(measuredSize(panel, viewport: viewport).width, viewport.size.width + 1, viewport.name)
            let host = try mount(ScrollView { panel }, viewport: viewport, style: .light)
            defer { host.close() }
            await settle()
            let scroll = try XCTUnwrap(descendants(of: host.content.view).compactMap { $0 as? UIScrollView }.first)
            XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1, viewport.name)
            attach(host.content.view, name: "vocabulary-resume-\(viewport.name)")
        }
    }

    func testLargeTextPracticeResumeAndLiveDirectionFitPhoneWidth() async throws {
        let viewport = viewports[0]
        let overview = try LayoutFixtures.practiceOverview()
        let start = try LayoutFixtures.readyPractice()
        let course = try LayoutFixtures.course()
        let panel = PracticeDuePanel(overview: overview, onResume: { _ in }, onDelete: { _ in })
            .padding(18).environmentObject(LayoutFixtures.model())
        let measured = measuredSize(panel, viewport: viewport)
        XCTAssertLessThanOrEqual(measured.width, viewport.size.width + 1)
        for style in [UIUserInterfaceStyle.light, .dark] {
            let practice = try mount(ScrollView { panel }, viewport: viewport, style: style)
            await settle()
            attach(practice.content.view, name: "practice-resume-phone375-\(style.rawValue)")
            practice.close()
            let ready = try mount(
                PracticeStartView(
                    start: start, progress: LearningProgressStore(),
                    drafts: WritingDraftStore()
                ).environmentObject(LayoutFixtures.model()),
                viewport: viewport, style: style
            )
            await settle()
            if let scroll = verticalScrollView(in: ready.content.view) {
                scrollToEnd(scroll)
                await settle()
            }
            attach(ready.content.view, name: "practice-submit-phone375-\(style.rawValue)")
            ready.close()
            let live = try mount(
                LiveConversationView(course: course).environmentObject(LayoutFixtures.model()),
                viewport: viewport, style: style
            )
            defer { live.close() }
            await settle()
            let picker = try XCTUnwrap(descendants(of: live.content.view)
                .compactMap { $0 as? UISegmentedControl }.first)
            let frame = picker.convert(picker.bounds, to: live.content.view)
            XCTAssertGreaterThan(frame.width, 100)
            XCTAssertLessThanOrEqual(frame.maxX, viewport.size.width)
            attach(live.content.view, name: "live-direction-phone375-\(style.rawValue)")
        }
    }

    func testPreparationAndUnsuccessfulAttemptsFitPhoneAndTablet() async throws {
        for viewport in [viewports[0], viewports[2]] {
            for state in ["RUNNING", "FAILED", "CANCELLED", "UNRESOLVED"] {
                let start = try JSONDecoder().decode(SottoPracticeStart.self, from: Data("""
                    {"status":"preparing","sessionId":"synthetic-attempt","kind":"VOCAB",
                    "preparationStatus":"\(state)","canRecover":\(state == "UNRESOLVED")}
                    """.utf8))
                let model = LayoutFixtures.model()
                if !start.isPreparing { model.practiceStart = start }
                let host = try mount(
                    PracticeStartView(start: start, progress: LearningProgressStore(), drafts: WritingDraftStore())
                        .environmentObject(model), viewport: viewport, style: .light
                )
                await settle()
                if !start.isPreparing {
                    XCTAssertEqual(model.practiceStart, start,
                        "Terminal attempts must not poll and replace their outcome.")
                }
                let scroll = try XCTUnwrap(descendants(of: host.content.view)
                    .compactMap { $0 as? UIScrollView }.first)
                XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1)
                attach(host.content.view, name: "practice-\(state.lowercased())-\(viewport.name)")
                host.close()
            }

            let overview = try JSONDecoder().decode(SottoPracticeOverview.self, from: Data(
                #"{"due":{"vocab":0,"grammar":0},"totalVocab":12,"recent":[{"id":"failed","kind":"VOCAB","status":"FAILED"},{"id":"cancelled","kind":"VOCAB","status":"CANCELLED"}]}"#.utf8))
            let panel = PracticeDuePanel(overview: overview, onResume: { _ in }, onDelete: { _ in })
                .padding(18).environmentObject(LayoutFixtures.model())
            let size = measuredSize(panel, viewport: viewport)
            XCTAssertGreaterThan(size.height, 100,
                "Failed and cancelled attempts remain visible when nothing is due.")
            XCTAssertLessThanOrEqual(size.width, viewport.size.width + 1)
            let host = try mount(ScrollView { panel }, viewport: viewport, style: .light)
            await settle()
            attach(host.content.view, name: "practice-unsuccessful-\(viewport.name)")
            host.close()
        }
    }

    func testVocabularyStudyFitsPhoneAndTablet() async throws {
        for (mode, focus, saved) in [("FLASHCARDS", "SWIPE", false), ("FLASHCARDS", "SWIPE", true),
                                     ("MEANING_RECALL", "DUE", false)] {
            let variant = saved ? "saved" : focus
            let start = try JSONDecoder().decode(SottoPracticeStart.self, from: Data("""
            {"status":"ready_vocabulary","sessionId":"vocabulary-layout-\(variant)",
             "courseId":"synthetic-layout-course","profileId":"layout-learner","kind":"VOCAB",
             "mode":"\(mode)","focus":"\(focus)","selfRatingSupported":true,
             "practiceOnly":\(saved ? "true" : "null"),
             "progressRevision":0,"writingDrafts":{},"nativeLang":"es","targetLang":"de",
             "cards":[{"id":"card","prompt":"Bahnhof","feedback":null}],"receipt":null}
            """.utf8))
            for viewport in [viewports[0], viewports[1], viewports[2], viewports[3], viewports[5], viewports[7]] {
                let model = LayoutFixtures.model()
                let course = try LayoutFixtures.course()
                model.applyCourseRefresh([course])
                model.presentVocabularyStudy(start, courseId: course.id)
                XCTAssertEqual(model.practiceStart, start)
                let state = model.learningSessionState(path: "/api/v1/practice/\(start.sessionId)", attempt: 1, revision: 0)
                for style in [UIUserInterfaceStyle.light, .dark] {
                    let view = PracticeStartView(start: start, progress: state.progress, drafts: state.drafts,
                                                 activityOwner: state.owner).environmentObject(model)
                    let host = try mount(view, viewport: viewport, style: style)
                    defer { host.close() }
                    await settle()
                    let subviews = descendants(of: host.content.view)
                    let scroll = try XCTUnwrap(subviews.compactMap { $0 as? UIScrollView }.first)
                    XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1)
                    if focus == "DUE" {
                        let answer = try XCTUnwrap(subviews.compactMap { $0 as? UITextField }.first)
                        XCTAssertEqual(answer.placeholder, "Its meaning")
                    }
                    attach(host.content.view, name: "vocabulary-study-\(variant)-\(viewport.name)-\(style.rawValue)")
                }
            }
        }
    }

    func testVocabularyResultsWrapLongMissedWordsAtLargeTextSizes() async throws {
        for swipe in [false, true] {
            let session = try JSONDecoder().decode(SottoPracticeStart.self, from: Data("""
            {"status":"ready_vocabulary","sessionId":"completed","kind":"VOCAB",
             "mode":"\(swipe ? "FLASHCARDS" : "MEANING_RECALL")","focus":"\(swipe ? "SWIPE" : "DUE")",
             "selfRatingSupported":true,"ratingSummary":\(swipe ? #"{"known":0,"unknown":1,"studied":0}"# : "null"),
             "cards":[{"id":"card","prompt":"Geschwindigkeitsbegrenzung",
             "feedback":{"lemma":"Geschwindigkeitsbegrenzung","meaning":"maximum permitted speed on this road",
             "answer":"","outcome":"\(swipe ? "STUDIED" : "REVEALED")",
             "correct":\(swipe ? "null" : "false"),"selfRating":\(swipe ? #""UNKNOWN""# : "null")}}],
             "receipt":{"total":1,"correct":0,"studied":\(swipe ? 1 : 0)}}
            """.utf8))
            let receipt = try XCTUnwrap(session.receipt)
            let missed = try XCTUnwrap(session.cards?.first?.feedback)
            let recap = VocabularyStudyRecap(session: session, receipt: receipt, misses: [missed],
                                             showDetails: true, onRecall: {}) { EmptyView() }
                .padding(16).background(SottoTheme.paper)
            for viewport in [viewports[1], viewports[2], viewports[7], viewports[8]] {
                XCTAssertLessThanOrEqual(measuredSize(recap, viewport: viewport).width, viewport.size.width + 1, viewport.name)
                let host = try mount(ScrollView { recap }, viewport: viewport, style: swipe ? .dark : .light)
                defer { host.close() }
                await settle()
                let scroll = try XCTUnwrap(descendants(of: host.content.view).compactMap { $0 as? UIScrollView }.first)
                XCTAssertLessThanOrEqual(scroll.contentSize.width, scroll.bounds.width + 1, viewport.name)
                attach(host.content.view, name: "vocabulary-results-\(swipe ? "swipe" : "due")-\(viewport.name)")
            }
        }
    }

    func testFailedClassRecoveryActionsFitPhoneAndTabletAtLargeTextSizes() async throws {
        for viewport in [viewports[0], viewports[3]] {
            let content = ClassGenerationErrorPanel(
                message: "FAILED: The lesson could not be prepared. Your previous work is retained.",
                retryTitle: "Try class again", onRetry: {}, onCheckStatus: {}, onRemove: {}
            ).padding(16)
            let size = measuredSize(content, viewport: viewport)
            XCTAssertLessThanOrEqual(size.width, viewport.size.width + 1)
            let host = try mount(ScrollView { content }, viewport: viewport, style: .light)
            await settle()
            attach(host.content.view, name: "failed-class-removal-\(viewport.name)")
            host.close()
        }
    }

    private struct Viewport {
        let name: String
        let size: CGSize
        let layout: SottoLayoutMode
        let textSize: DynamicTypeSize

        var contentSizeCategory: UIContentSizeCategory {
            switch textSize {
            case .xLarge: return .extraLarge
            case .accessibility3: return .accessibilityExtraLarge
            case .accessibility5: return .accessibilityExtraExtraExtraLarge
            case .xxxLarge: return .extraExtraExtraLarge
            default: return .large
            }
        }
    }

    private var viewports: [Viewport] {
        [
            Viewport(name: "phone375-accessibility", size: CGSize(width: 375, height: 812),
                     layout: .compact, textSize: .accessibility3),
            Viewport(name: "phone17", size: CGSize(width: 402, height: 874),
                     layout: .compact, textSize: .large),
            Viewport(name: "ipad-portrait", size: CGSize(width: 1024, height: 1366),
                     layout: .regular, textSize: .large),
            Viewport(name: "ipad-split-accessibility", size: CGSize(width: 600, height: 820),
                     layout: .regular, textSize: .accessibility3),
            Viewport(name: "ipad-landscape", size: CGSize(width: 1366, height: 1024),
                     layout: .regular, textSize: .large),
            Viewport(name: "ipad-narrow-compact", size: CGSize(width: 375, height: 820),
                     layout: .compact, textSize: .large),
            Viewport(name: "ipad-narrow-regular", size: CGSize(width: 540, height: 820),
                     layout: .regular, textSize: .accessibility3),
            Viewport(name: "phone375-largest-text", size: CGSize(width: 375, height: 812),
                     layout: .compact, textSize: .accessibility5),
            Viewport(name: "ipad540-largest-text", size: CGSize(width: 540, height: 820),
                     layout: .regular, textSize: .accessibility5),
        ]
    }

    private func mount<Content: View>(
        _ content: Content, viewport: Viewport, style: UIUserInterfaceStyle
    ) throws -> MountedViewport {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }.first)
        let view = content.environment(\.sottoLayout, viewport.layout)
            .environment(\.dynamicTypeSize, viewport.textSize)
        let controller = UIHostingController(rootView: AnyView(view))
        controller.traitOverrides.preferredContentSizeCategory = viewport.contentSizeCategory
        let container = ViewportController(content: controller, size: viewport.size)
        let window = UIWindow(windowScene: scene)
        let previousWindow = scene.windows.first { $0.isKeyWindow }
        window.overrideUserInterfaceStyle = style
        window.rootViewController = container
        window.makeKeyAndVisible()
        container.loadViewIfNeeded()
        container.view.layoutIfNeeded()
        return MountedViewport(window: window, content: controller,
                               previousWindow: previousWindow)
    }

    private func measuredSize<Content: View>(_ content: Content, viewport: Viewport) -> CGSize {
        let view = content.environment(\.sottoLayout, viewport.layout)
            .environment(\.dynamicTypeSize, viewport.textSize)
        let controller = UIHostingController(rootView: view)
        controller.traitOverrides.preferredContentSizeCategory = viewport.contentSizeCategory
        return controller.sizeThatFits(
            in: CGSize(width: viewport.size.width, height: 20_000)
        )
    }

    private func nameEditor(in view: UIView) async throws -> UITextField {
        for _ in 0..<100 {
            if let field = descendants(of: view).compactMap({ $0 as? UITextField })
                .first(where: { $0.text == "Synthetic learner" }) { return field }
            await settle()
        }
        XCTFail("The synthetic Settings response must reach the real profile editor.")
        throw SottoAPIError.message("The Settings fixture did not load.")
    }

    private func settle() async {
        try? await Task.sleep(for: .milliseconds(60))
    }

    private func descendants(of view: UIView) -> [UIView] {
        [view] + view.subviews.flatMap { descendants(of: $0) }
    }

    private func verticalScrollView(in view: UIView) -> UIScrollView? {
        descendants(of: view).compactMap { $0 as? UIScrollView }.first {
            $0.isScrollEnabled && $0.bounds.width > view.bounds.width * 0.7
                && $0.contentSize.height > $0.bounds.height
        }
    }

    private func scrollAncestor(of view: UIView) -> UIScrollView? {
        var ancestor = view.superview
        while let candidate = ancestor {
            if let scroll = candidate as? UIScrollView, scroll.isScrollEnabled { return scroll }
            ancestor = candidate.superview
        }
        return nil
    }

    private func scrollToEnd(_ scroll: UIScrollView) {
        scroll.setContentOffset(CGPoint(
            x: 0, y: max(0, scroll.contentSize.height - scroll.bounds.height
                         + scroll.adjustedContentInset.bottom)
        ), animated: false)
    }

    private func attach(_ view: UIView, name: String) {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(bounds: view.bounds, format: format).image { _ in
            view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = "synthetic-\(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor
    private struct MountedViewport {
        let window: UIWindow
        let content: UIHostingController<AnyView>
        let previousWindow: UIWindow?

        func close() {
            window.endEditing(true)
            window.isHidden = true
            window.rootViewController = nil
            previousWindow?.makeKeyAndVisible()
        }
    }

    private final class ViewportController: UIViewController {
        let content: UIViewController
        let size: CGSize

        init(content: UIViewController, size: CGSize) {
            self.content = content
            self.size = size
            super.init(nibName: nil, bundle: nil)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("Use init(content:size:)") }

        override func viewDidLoad() {
            super.viewDidLoad()
            addChild(content)
            view.addSubview(content.view)
            content.didMove(toParent: self)
        }

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            content.view.frame = CGRect(origin: .zero, size: size)
            content.view.layoutIfNeeded()
        }
    }
}
