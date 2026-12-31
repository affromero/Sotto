import Foundation

enum SottoVocabularyFocus: String, Codable {
    case swipe = "SWIPE"
    case due = "DUE"
}

enum SottoVocabularyMode: String, CaseIterable, Identifiable, Codable {
    case flashcards = "FLASHCARDS"
    case meaning = "MEANING_RECALL"
    case word = "WORD_RECALL"
    case listening = "LISTENING_RECALL"

    var id: String { rawValue }
    var title: String {
        switch self {
        case .flashcards: return "Flashcards"
        case .meaning: return "Remember the meaning"
        case .word: return "Find the word"
        case .listening: return "Listen and remember"
        }
    }
}

struct SottoVocabularyCard: Decodable, Equatable, Identifiable {
    let id: String
    let prompt: String
    let feedback: SottoVocabularyFeedback?
}

struct SottoVocabularyFeedback: Decodable, Equatable {
    let outcome: String
    let lemma: String
    let meaning: String
    let acceptedMeanings: [String]?
    let answer: String
    let correct: Bool?
    let selfRating: String?
    let scheduleUnchanged: Bool?

    /// Local, ungraded retries follow vocabularyAnswerMatches on the server.
    func matches(_ answer: String, mode: SottoVocabularyMode, nativeLang: String) -> Bool {
        func normalize(_ text: String) -> String {
            text.precomposedStringWithCanonicalMapping.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        }
        let normalized = normalize(answer)
        guard !normalized.isEmpty, mode != .flashcards else { return false }
        if mode == .word { return normalized == normalize(lemma) }
        let locale = Locale(identifier: nativeLang)
        let folded = normalized.lowercased(with: locale)
        return ([meaning] + (acceptedMeanings ?? [])).contains { normalize($0).lowercased(with: locale) == folded }
    }
}

struct SottoVocabularyRatingSummary: Decodable, Equatable {
    let known: Int
    let unknown: Int
    let studied: Int
}

struct SottoVocabularyReceipt: Decodable, Equatable {
    let correct: Int
    let total: Int
    let studied: Int
}

extension SottoPracticeStart {
    var allowsAutomaticVocabularyRefill: Bool {
        isVocabularyStudy && focus == .swipe && practiceOnly != true && courseNotesOnly != true && receipt != nil
    }

    // An earlier rating can replay a receipt from another device. Only the
    // last unanswered card and a single revision can continue automatically.
    func finishesSwipe(_ input: SottoVocabularyAction, resultingRevision: Int) -> Bool {
        guard focus == .swipe, receipt == nil, input.action == "RATE", let itemId = input.itemId,
              resultingRevision > 0, input.expectedRevision == resultingRevision - 1,
              let cards else { return false }
        return cards.filter { $0.feedback == nil }.map(\.id) == [itemId]
    }

    func isValidVocabularyStudy(courseId: String, profileId: String?, sessionId: String) -> Bool {
        guard isVocabularyStudy, kind == nil || kind == "VOCAB",
              let profileId, !profileId.isEmpty, self.profileId == profileId,
              self.courseId == courseId, self.sessionId.lowercased() == sessionId.lowercased(),
              let mode = mode.flatMap(SottoVocabularyMode.init(rawValue:)),
              let progressRevision, progressRevision >= 0,
              let cards, (1...24).contains(cards.count),
              cards.allSatisfy({ !$0.id.isEmpty && !$0.prompt.isEmpty }),
              Set(cards.map(\.id)).count == cards.count else { return false }
        if let receipt, receipt.total != cards.count || cards.contains(where: { $0.feedback == nil }) {
            return false
        }
        if practiceOnly == true && focus != .swipe { return false }
        guard let focus else { return true }
        guard courseNotesOnly != true else { return false }
        switch focus {
        case .swipe: return mode == .flashcards && selfRatingSupported == true
        case .due: return mode != .flashcards && cards.count <= 8
        }
    }
}

struct SottoVocabularyAdmission: Codable, Equatable {
    let requestId: String
    let mode: SottoVocabularyMode
    var wordIds: [String]?
    var courseNotesOnly: Bool? = nil
    var focus: SottoVocabularyFocus? = nil
}

struct SottoVocabularyAction: Codable, Equatable {
    let action: String
    let expectedRevision: Int
    var itemId: String?
    var answer: String?
    var rating: String?
}

struct SottoVocabularyAudioRequest: Encodable { let retry: Bool }
struct SottoVocabularyAudioStatus: Decodable { let status: String; let error: String? }
struct SottoVocabularyExamplesRequest: Codable {
    let operationId: String
    let retryOf: String?
    let sourceHash: String

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(operationId, forKey: .operationId)
        try values.encode(retryOf, forKey: .retryOf)
        try values.encode(sourceHash, forKey: .sourceHash)
    }
}
struct SottoVocabularyExamplesResponse: Decodable {
    struct Example: Decodable { let sentence: String; let translation: String? }
    let status: String
    let request: SottoVocabularyExamplesRequest
    let canRetry: Bool
    let error: String?
    let examples: [Example]?
}
struct SottoVocabularyRefillRequest: Codable {
    let operationId: String
    let generation: Int
    let triggerSessionId: String?
    let sourceHash: String

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(operationId, forKey: .operationId)
        try values.encode(generation, forKey: .generation)
        try values.encode(triggerSessionId, forKey: .triggerSessionId)
        try values.encode(sourceHash, forKey: .sourceHash)
    }
}
struct SottoVocabularyRefillResponse: Decodable {
    let status: String
    let canRetry: Bool
    let request: SottoVocabularyRefillRequest?
    let added: Int?
    let nextSessionId: String?
    let nextSwipeId: String?
    let wordIds: [String]?
    let error: String?

    func swipeContinuation(after sessionId: String?) throws -> UUID {
        guard let nextSwipeId, let next = UUID(uuidString: nextSwipeId),
              next != sessionId.flatMap(UUID.init(uuidString:)),
              next != nextSessionId.flatMap(UUID.init(uuidString:)),
              status == "READY" || (sessionId != nil && ["AVAILABLE", "PENDING", "FAILED", "NOT_NEEDED"].contains(status)) else {
            throw SottoAPIError.message("The next set of words could not be verified.")
        }
        return next
    }

    func continuation() throws -> (requestId: UUID, wordIds: [String]) {
        guard status == "READY", let nextSessionId,
              let requestId = UUID(uuidString: nextSessionId),
              let wordIds, !wordIds.isEmpty else {
            throw SottoAPIError.message("The new words could not be verified.")
        }
        return (requestId, wordIds)
    }
}
struct SottoVocabularyImportResult: Decodable { let status: String }

struct SottoDictionary: Decodable {
    struct Counts: Decodable {
        struct DelayedRecall: Decodable {
            let correct: Int
            let total: Int
        }
        let unseen: Int
        let due: Int
        let strong: Int
        let total: Int?
        let hasStudyWords: Bool?
        let nextDueAt: String?
        let delayedRecall: DelayedRecall?
    }
    let words: [SottoDictionaryWord]
    let resumeSessionId: String?
    let total: Int
    let page: Int
    let pages: Int
    let counts: Counts
    let vocabularySupport: String?
    let materials: [SottoVocabularyImport]
}

struct SottoDictionaryWord: Decodable, Identifiable, Hashable {
    struct Source: Decodable, Hashable {
        let name: String
        let quote: String
        let meaning: String
        let materialId: String
    }
    let id: String
    let lemma: String
    let translation: String
    let acceptedMeanings: [String]
    let partOfSpeech: String?
    let state: String
    let mastery: Double
    let reviews: Int
    let dueAt: String?
    let lastReviewed: String?
    let sourceCount: Int
    let sources: [Source]

    var hasMeaning: Bool { !translation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}

struct SottoVocabularyImport: Decodable, Identifiable {
    let id: String
    let name: String
    let status: String
    let error: String?
    let processedChunks: Int
    let totalChunks: Int
    let entries: Int
}

struct SottoVocabularyMeaning: Encodable {
    let translation: String
    let acceptedMeanings: [String]
}

struct SottoVocabularySaved: Decodable { let saved: Bool }
struct SottoVocabularySupport: Codable {
    let vocabularySupport: String?
    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(vocabularySupport, forKey: .vocabularySupport)
    }
}
