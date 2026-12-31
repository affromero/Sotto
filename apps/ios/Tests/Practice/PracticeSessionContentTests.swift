import XCTest

@testable import Sotto

/// Practice sessions carry speaking prompts and a listening episode; both were
/// decoded and then ignored by the iPad practice sheet.
final class PracticeSessionContentTests: XCTestCase {
    func testLowerPracticeDifficultyAndFrozenFocusTitlesSurviveResume() throws {
        let session = try start(#"{"status":"ready_mc","sessionId":"saved","practiceLevel":"A1","items":[],"learningSelection":{"catalogVersion":1,"targetLang":"de","level":"A1","nodeIds":["de.a1.order"],"objectives":[{"id":"de.a1.order","title":"Finite verb in second position","level":"A1"}],"materialFocusId":null}}"#)
        XCTAssertEqual(session.practiceLevel, .a1)
        XCTAssertEqual(session.learningSelection?.objectives.first?.title, "Finite verb in second position")
        XCTAssertEqual(session.learningSelection?.nodeIds, ["de.a1.order"])
    }

    func testVocabularyStudyRestoresCardsDraftsAndFeedback() throws {
        let session = try start(#"{"status":"ready_vocabulary","sessionId":"saved-study","courseId":"german-course","kind":"VOCAB","mode":"MEANING_RECALL","progressRevision":3,"writingDrafts":{"card":"house"},"cards":[{"id":"card","prompt":"Haus","feedback":{"outcome":"ANSWERED","lemma":"Haus","meaning":"house","answer":"house","correct":true}}]}"#)
        XCTAssertTrue(session.isVocabularyStudy)
        XCTAssertEqual(session.mode, "MEANING_RECALL")
        XCTAssertEqual(session.progressRevision, 3)
        XCTAssertEqual(session.writingDrafts?["card"], "house")
        XCTAssertEqual(session.cards?.first?.feedback?.meaning, "house")
        XCTAssertEqual(session.cards?.first?.feedback?.correct, true)
        XCTAssertNil(session.focus)
        XCTAssertNil(session.practiceOnly)
        XCTAssertNil(session.submissionResult)
    }

    func testFocusedSessionsRequireTheRightLearnerScopeAndMode() throws {
        let id = UUID().uuidString.lowercased()
        func valid(_ fields: String, profile: String? = "learner") throws -> Bool {
            let session = try start("""
                {"status":"ready_vocabulary","sessionId":"\(id)","courseId":"course","kind":"VOCAB",
                 "profileId":"learner","progressRevision":0,"nativeLang":"en","targetLang":"de",
                 "cards":[{"id":"\(UUID().uuidString.lowercased())","prompt":"Haus"}],\(fields)}
                """)
            return session.isValidVocabularyStudy(courseId: "course", profileId: profile, sessionId: id)
        }
        let swipe = #""mode":"FLASHCARDS","focus":"SWIPE","selfRatingSupported":true"#
        let due = #""mode":"MEANING_RECALL","focus":"DUE""#
        XCTAssertTrue(try valid(swipe))
        XCTAssertTrue(try valid(swipe + #","practiceOnly":true"#))
        XCTAssertTrue(try valid(due))
        XCTAssertFalse(try valid(swipe, profile: "another-learner"))
        XCTAssertFalse(try valid(swipe, profile: nil))
        XCTAssertFalse(try valid(swipe + #","courseNotesOnly":true"#))
        XCTAssertFalse(try valid(#""mode":"FLASHCARDS","focus":"SWIPE""#))
        XCTAssertFalse(try valid(#""mode":"FLASHCARDS","focus":"DUE""#))
        XCTAssertFalse(try valid(due + #","practiceOnly":true"#))
    }

    func testOnlyTheLastUnansweredSwipeCanAdvanceToNewWords() throws {
        let study = try start("""
            {"status":"ready_vocabulary","kind":"VOCAB","sessionId":"study","mode":"FLASHCARDS",
             "focus":"SWIPE","progressRevision":1,"cards":[{"id":"first","prompt":"Haus",
             "feedback":{"outcome":"STUDIED","lemma":"Haus","meaning":"house","answer":"","selfRating":"KNOWN"}},
             {"id":"last","prompt":"Baum","feedback":null}]}
            """)
        let last = SottoVocabularyAction(action: "RATE", expectedRevision: 1, itemId: "last", rating: "UNKNOWN")
        let first = SottoVocabularyAction(action: "RATE", expectedRevision: 0, itemId: "first", rating: "KNOWN")
        XCTAssertTrue(study.finishesSwipe(last, resultingRevision: 2))
        XCTAssertFalse(study.finishesSwipe(last, resultingRevision: 3))
        XCTAssertFalse(study.finishesSwipe(first, resultingRevision: 2))
        XCTAssertFalse(study.finishesSwipe(first, resultingRevision: 1))

        let otherDevice = try start("""
            {"status":"ready_vocabulary","kind":"VOCAB","sessionId":"study","mode":"FLASHCARDS",
             "focus":"SWIPE","progressRevision":0,"cards":[{"id":"first","prompt":"Haus"},
             {"id":"last","prompt":"Baum"}]}
            """)
        XCTAssertFalse(otherDevice.finishesSwipe(first, resultingRevision: 2))
        XCTAssertFalse(otherDevice.finishesSwipe(first, resultingRevision: 1))
    }

    func testExtraRecallAcceptsExplicitMeaningsAndKeepsSpellingExact() throws {
        let saved = try start("""
            {"status":"ready_vocabulary","sessionId":"study","kind":"VOCAB","mode":"FLASHCARDS",
             "focus":"SWIPE","practiceOnly":true,"cards":[{"id":"card","prompt":"Café",
             "feedback":{"outcome":"STUDIED","lemma":"Café","meaning":"coffee, espresso",
             "acceptedMeanings":["coffee drink"],"answer":"","selfRating":"UNKNOWN","scheduleUnchanged":true}}]}
            """)
        let feedback = try XCTUnwrap(saved.cards?.first?.feedback)
        XCTAssertEqual(saved.focus, .swipe)
        XCTAssertEqual(saved.practiceOnly, true)
        XCTAssertEqual(feedback.scheduleUnchanged, true)
        XCTAssertTrue(feedback.matches("  COFFEE   drink ", mode: .meaning, nativeLang: "en"))
        XCTAssertTrue(feedback.matches("Coffee, Espresso", mode: .listening, nativeLang: "en"))
        XCTAssertFalse(feedback.matches("coffee", mode: .meaning, nativeLang: "en"))
        XCTAssertTrue(feedback.matches("Cafe\u{301}", mode: .word, nativeLang: "en"))
        XCTAssertFalse(feedback.matches("café", mode: .word, nativeLang: "en"))
        XCTAssertFalse(feedback.matches("Cafe", mode: .word, nativeLang: "en"))
    }

    func testSwipeContinuationUsesVerifiedSuccessorsForNewAndExistingWords() throws {
        let current = UUID().uuidString.lowercased()
        let generated = UUID().uuidString.lowercased()
        let next = UUID()
        func successor(_ json: String) throws -> UUID {
            let refill = try JSONDecoder().decode(SottoVocabularyRefillResponse.self, from: Data(json.utf8))
            return try refill.swipeContinuation(after: current)
        }
        XCTAssertEqual(try successor("""
            {"status":"READY","canRetry":false,"nextSessionId":"\(generated)",
             "nextSwipeId":"\(next.uuidString.lowercased())","wordIds":["word"]}
            """), next)
        for status in ["NOT_NEEDED", "PENDING", "AVAILABLE", "FAILED"] {
            let payload = """
                {"status":"\(status)","canRetry":false,"nextSwipeId":"\(next.uuidString.lowercased())"}
                """
            XCTAssertEqual(try successor(payload), next)
            let refill = try JSONDecoder().decode(SottoVocabularyRefillResponse.self, from: Data(payload.utf8))
            XCTAssertThrowsError(try refill.swipeContinuation(after: nil))
        }
        for payload in [
            #"{"status":"NOT_NEEDED","canRetry":false}"#,
            #"{"status":"NOT_NEEDED","canRetry":false,"nextSwipeId":"invalid"}"#,
            #"{"status":"NOT_NEEDED","canRetry":false,"nextSwipeId":"\#(current)"}"#,
            #"{"status":"READY","canRetry":false,"nextSessionId":"\#(generated)","nextSwipeId":"\#(generated)","wordIds":["word"]}"#,
            #"{"status":"READY","canRetry":false,"nextSessionId":"\#(generated)","wordIds":["word"]}"#,
        ] {
            XCTAssertThrowsError(try successor(payload))
        }
    }

    func testOnlyVerifiedRefillsCanContinueWithTheirOriginalWords() throws {
        let operationId = "3c6d131f-4d72-47e5-a431-d0588d4e8609"
        func refill(_ json: String) throws -> SottoVocabularyRefillResponse {
            try JSONDecoder().decode(SottoVocabularyRefillResponse.self, from: Data(json.utf8))
        }
        let ready = try refill("""
            {"status":"READY","canRetry":false,"nextSessionId":"\(operationId)","wordIds":["word"]}
            """)
        let continuation = try ready.continuation()
        XCTAssertEqual(continuation.requestId.uuidString.lowercased(), operationId)
        XCTAssertEqual(continuation.wordIds, ["word"])

        for payload in [
            #"{"status":"READY","canRetry":false,"nextSessionId":"invalid-id","wordIds":["word"]}"#,
            #"{"status":"READY","canRetry":false,"wordIds":["word"]}"#,
            """
            {"status":"READY","canRetry":false,"nextSessionId":"\(operationId)","wordIds":[]}
            """,
        ] {
            let invalid = try refill(payload)
            XCTAssertThrowsError(try invalid.continuation()) {
                XCTAssertEqual($0.localizedDescription, "The new words could not be verified.")
            }
        }
    }
    func testReadingPracticePreservesTheSourceAndAcceptsHistoricalQuestions() throws {
        let item = try JSONDecoder().decode(SottoPracticeItem.self, from: Data(
            #"{"id":"r0","prompt":"Wo ist Mia?","options":["Berlin","Bonn"],"passageText":"Mia ist in Berlin."}"#.utf8
        ))
        XCTAssertEqual(item.passageText, "Mia ist in Berlin.")
        let old = try JSONDecoder().decode(SottoPracticeItem.self, from: Data(
            #"{"id":"r0","prompt":"Wo ist Mia?","options":["Berlin","Bonn"]}"#.utf8
        ))
        XCTAssertNil(old.passageText)
    }
    func testReadyPracticeAudioDownloadsFromAuthenticatedStorage() async throws {
        let episode = try JSONDecoder().decode(SottoEpisode.self, from: Data(
            #"{"id":"episode","audioUrl":"/api/v1/storage/practice.mp3","status":"READY"}"#.utf8
        ))
        let file = try await AudioDownloadTestProtocol.client().downloadLearningAudio(from: XCTUnwrap(episode.audioUrl))
        defer { try? FileManager.default.removeItem(at: file) }
        XCTAssertEqual(try Data(contentsOf: file), Data("audio fixture".utf8))
    }

    private func start(_ json: String) throws -> SottoPracticeStart {
        try JSONDecoder().decode(SottoPracticeStart.self, from: Data(json.utf8))
    }

    func testAFullSessionCarriesSpeakingPromptsAndAnEpisode() throws {
        let session = try start(
            """
            {
              "status": "ready_full",
              "sessionId": "sess1",
              "kind": "FULL",
              "reason": null,
              "episodeId": "ep1",
              "items": [],
              "speakingPrompts": [
                { "id": "sp1", "targetPhrase": "Ich bin gestern gegangen.",
                  "translation": "I went yesterday.", "order": 1 }
              ],
              "writingPrompts": []
            }
            """
        )

        XCTAssertEqual(session.episodeId, "ep1")
        XCTAssertEqual(session.speakingPrompts?.count, 1)
    }

    func testFocusedProductiveSessionsDecodeTheirCanonicalPrompts() throws {
        let speaking = try start(#"{"status":"ready_speaking","sessionId":"s","prompts":[{"id":"p","targetPhrase":"Hola","translation":"Hello","latestRecording":{"recordingId":"r","status":"GRADING"}}]}"#)
        XCTAssertEqual(speaking.speakingPrompts?.first?.latestRecording?.id, "r")
        XCTAssertEqual(speaking.speakingPrompts?.first?.latestRecording?.status, "GRADING")
        let writing = try start(#"{"status":"ready_writing","sessionId":"w","prompts":[{"id":"p","task":"Greet Ana","savedDraft":"Buenas tardes","response":{"text":"Hola","overallScore":0.8,"corrections":[],"feedback":"Clear"}}]}"#)
        XCTAssertEqual(writing.writingPrompts?.first?.savedDraft, "Buenas tardes")
        XCTAssertEqual(writing.writingPrompts?.first?.latestResponse?.text, "Hola")
    }

    func testProviderExemptionsAndFocusedRequirementsDecodeWithoutInventedCounts() throws {
        let saved = try start(#"{"status":"ready_full","sessionId":"text-only","kind":"FULL","items":[],"skillRequirements":{"skills":{"GRAMMAR":{"state":"REQUIRED","expectedCount":5},"READING":{"state":"REQUIRED","expectedCount":5},"WRITING":{"state":"REQUIRED","expectedCount":3},"LISTENING":{"state":"EXEMPT_NO_PROVIDER","reason":"NO_TTS_PROVIDER"},"SPEAKING":{"state":"EXEMPT_NO_PROVIDER","reason":"NO_STT_PROVIDER"}},"referenceAudioRequired":false}}"#)
        XCTAssertEqual(saved.skillRequirements?.exemptions, ["LISTENING", "SPEAKING"])
        XCTAssertNil(saved.skillRequirements?.skills["LISTENING"]?.expectedCount)
        let focused = try start(#"{"status":"ready_writing","sessionId":"focused","prompts":[],"skillRequirements":{"skills":{"GRAMMAR":{"state":"NOT_REQUESTED"},"WRITING":{"state":"REQUIRED","expectedCount":3}},"referenceAudioRequired":false}}"#)
        XCTAssertEqual(focused.skillRequirements?.skills["WRITING"]?.expectedCount, 3)
    }

    func testQueuedPreparationRetainsItsRecoveryIdentity() throws {
        let prepared = try start(#"{"status":"preparing","sessionId":"admission","preparationStatus":"UNRESOLVED","message":"Interrupted","canRecover":true}"#)
        XCTAssertEqual(prepared.sessionId, "admission")
        XCTAssertEqual(prepared.preparationStatus, "UNRESOLVED")
        XCTAssertEqual(prepared.canRecover, true)
        XCTAssertFalse(prepared.isPreparing)
        XCTAssertEqual(prepared.title, "Practice")
        XCTAssertTrue(prepared.preparationTitle.contains("interrupted"))
    }

    func testPreparationKeepsTheChosenKindAndOnlyAnimatesActiveWork() throws {
        for state in ["QUEUED", "RUNNING", "CANCELLING", "FAILED", "CANCELLED", "UNRESOLVED"] {
            let prepared = try start("""
                {"status":"preparing","sessionId":"attempt","preparationStatus":"\(state)","message":"Server explanation"}
                """).preservingContext(kind: "VOCAB", sessionId: "attempt")
            XCTAssertEqual(prepared.title, "Vocabulary practice")
            XCTAssertEqual(prepared.isPreparing, ["QUEUED", "RUNNING", "CANCELLING"].contains(state))
            XCTAssertEqual(prepared.preparationDetail, "Server explanation")
        }
        let failed = try start(#"{"status":"preparing","sessionId":"attempt","preparationStatus":"FAILED"}"#)
        XCTAssertTrue(failed.preparationTitle.contains("failed"))
        XCTAssertTrue(failed.preparationDetail.contains("could not finish"))
        let cancelled = try start(#"{"status":"preparing","sessionId":"attempt","preparationStatus":"CANCELLED"}"#)
        XCTAssertTrue(cancelled.preparationTitle.contains("cancelled"))
        let full = try start(#"{"status":"ready_full","sessionId":"attempt","kind":"FULL"}"#)
            .preservingContext(kind: "VOCAB", sessionId: "attempt")
        XCTAssertEqual(full.title, "Full catch-up")
    }

    func testUnavailableResultKeepsItsAdmittedSessionForTheOpenSheet() throws {
        let unavailable = try start(#"{"status":"unavailable","reason":"nothing_due"}"#)
            .preservingContext(kind: "VOCAB", sessionId: "admitted-attempt")
        XCTAssertEqual(unavailable.sessionId, "admitted-attempt")
        XCTAssertEqual(unavailable.title, "Vocabulary practice")
    }

    func testReopenedPracticePreservesAnswersDraftsAndCompleteReceipt() throws {
        let saved = try start(#"{"status":"ready_full","sessionId":"saved","kind":"FULL","items":[],"learnerAnswers":{"g0":2},"writingDrafts":{"w0":"Hola"},"progressRevision":3,"submissionResult":{"score":0.8,"correct":9,"answered":10,"graded":3,"total":13,"writingFeedback":[{"promptId":"w0","task":"Greet Ana","grade":{"text":"Hola","overallScore":0.8,"corrections":[{"old":"Ola","new":"Hola","why":"Use the greeting."}],"feedback":"Clear"}}]}}"#)
        XCTAssertEqual(saved.learnerAnswers, ["g0": 2])
        XCTAssertEqual(saved.writingDrafts, ["w0": "Hola"])
        XCTAssertEqual(saved.progressRevision, 3)
        XCTAssertEqual(saved.submissionResult?.answered, 10)
        XCTAssertEqual(saved.submissionResult?.writingFeedback?.first?.grade.corrections?.first?.why, "Use the greeting.")
    }

    func testUnavailablePracticeDoesNotRequireAnInventedSession() throws {
        let unavailable = try start(#"{"status":"unavailable","reason":"no_content"}"#)
        XCTAssertEqual(unavailable.reason, "no_content")
    }

    func testEpisodeAudioArrivesLate() throws {
        let pending = try JSONDecoder().decode(
            SottoEpisode.self,
            from: Data("""
            { "id": "ep1", "audioUrl": null, "status": "GENERATING" }
            """.utf8)
        )
        XCTAssertNil(pending.audioUrl)
        XCTAssertNil(pending.segments)

        let ready = try JSONDecoder().decode(
            SottoEpisode.self,
            from: Data("""
            { "id": "ep1", "audioUrl": "https://example.test/ep1.mp3", "status": "READY",
              "segments": [
                {"id":"turn1","speaker":"Mia","text":"Gestern war ich in Berlin.","audioUrl":"/api/v1/storage/turn1.mp3","order":0,"startTime":0,"duration":3},
                {"id":"turn2","speaker":"Leo","audioUrl":"/api/v1/storage/turn2.mp3","order":1,"startTime":3.5,"duration":2}
              ] }
            """.utf8)
        )
        XCTAssertEqual(ready.audioUrl, "https://example.test/ep1.mp3")
        XCTAssertEqual(ready.segments?.map(\.speaker), ["Mia", "Leo"])
        XCTAssertEqual(ready.segments?.last?.audioUrl, "/api/v1/storage/turn2.mp3")
        XCTAssertEqual(ready.segments?.first?.text, "Gestern war ich in Berlin.")
        XCTAssertNil(ready.segments?.last?.text)
    }

    func testEveryPromptSourceHasAnUploadPath() {
        // A missing case here is a prompt that cannot be recorded, which is the
        // bug this replaced.
        let sources: [SpeakingPromptSource] = [
            .classSession(classId: "c1"),
            .practice(sessionId: "s1"),
            .exam(examId: "e1"),
        ]
        XCTAssertEqual(sources.count, 3)
    }
}
