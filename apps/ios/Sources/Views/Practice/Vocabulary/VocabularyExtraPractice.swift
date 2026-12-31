import SwiftUI

/// Uses only feedback already returned by the server. These answers never enter the progress writer.
struct VocabularyExtraPractice: View {
    enum Kind { case recall, swipe }

    let session: SottoPracticeStart
    let words: [SottoVocabularyFeedback]
    let kind: Kind
    let onEnd: () -> Void

    @State private var index = 0
    @AccessibilityFocusState private var promptFocused: Bool
    @AccessibilityFocusState private var correctionFocused: Bool
    @State private var repeats: [SottoVocabularyFeedback] = []
    @State private var spelling = false
    @State private var answer = ""
    @State private var revealed = false

    private var mode: SottoVocabularyMode {
        if spelling { return .word }
        let original = SottoVocabularyMode(rawValue: session.mode ?? "") ?? .meaning
        return original == .flashcards ? .meaning : original
    }
    private var finishLabel: String { session.receipt == nil ? "Back to swiping" : "See results" }

    var body: some View {
        if words.isEmpty {
            Button(finishLabel, action: onEnd).controlSize(.large)
        } else {
            let queue = words + repeats
            let word = queue[index % queue.count]
            let last = kind == .recall && index + 1 == queue.count
            let correct = !answer.isEmpty && word.matches(answer, mode: mode, nativeLang: session.nativeLang ?? "und")
            VStack(alignment: .leading, spacing: 14) {
                Text("Extra practice").font(.headline).foregroundStyle(SottoTheme.primary)
                Text("Your score and review dates stay the same.").foregroundStyle(SottoTheme.muted)
                VocabularyCardSurface(canSwipe: kind == .swipe && !revealed, rate: rate) {
                    prompt(word)
                        .accessibilityValue("Word \(index % queue.count + 1) of \(queue.count)")
                        .accessibilityFocused($promptFocused)
                        .onAppear { promptFocused = !revealed }
                    if revealed {
                        if !answer.isEmpty {
                            Text(correct ? "Recalled" : "Keep practicing")
                                .font(.headline).foregroundStyle(correct ? SottoTheme.success : SottoTheme.rose)
                            if !correct {
                                Text("Your answer").font(.subheadline).foregroundStyle(SottoTheme.muted)
                                Text(answer)
                            }
                        }
                        if mode == .listening { Text(word.lemma).font(.title3) }
                        Text(mode == .word ? word.lemma : word.meaning)
                            .font(.title2.weight(.medium)).textSelection(.enabled)
                            .accessibilityValue(answer.isEmpty ? "" : correct ? "Recalled" : "Keep practicing")
                            .accessibilityFocused($correctionFocused)
                            .onAppear { correctionFocused = true }
                        if last && !spelling && session.mode == SottoVocabularyMode.flashcards.rawValue {
                            Button("Try spelling") {
                                spelling = true
                                repeats.removeAll()
                                advance(to: 0)
                            }
                            .buttonStyle(.borderedProminent).tint(SottoTheme.primary).controlSize(.large)
                            Button(finishLabel, action: onEnd).buttonStyle(.bordered).controlSize(.large)
                        } else {
                            Button(last ? finishLabel : "Next word") {
                                if last { onEnd(); return }
                                // Repeat a miss once, only after another prompt separates the two attempts.
                                if kind == .recall && !correct && index < words.count { repeats.append(word) }
                                advance(to: index + 1)
                            }
                            .buttonStyle(.borderedProminent).tint(SottoTheme.primary).controlSize(.large)
                        }
                    } else if kind == .swipe {
                        VocabularyRatingButtons(rate: rate)
                    } else {
                        VocabularyRecallControls(mode: mode, answer: $answer) {
                            answer = answer.trimmingCharacters(in: .whitespacesAndNewlines)
                            revealed = true
                        } reveal: {
                            answer = ""
                            revealed = true
                        }
                    }
                }
                .id(index)
                if !last || !revealed {
                    Button(finishLabel, action: onEnd)
                        .buttonStyle(.bordered).controlSize(.large)
                }
            }
        }
    }

    @ViewBuilder
    private func prompt(_ word: SottoVocabularyFeedback) -> some View {
        if mode == .listening {
            Text("Listen, then write its meaning.").font(.title3)
            if let card = session.cards?.first(where: { $0.feedback == word }) {
                VocabularyPronunciation(path: "/api/v1/practice/\(session.sessionId)/vocabulary/\(card.id)/audio")
            } else {
                Text("The saved pronunciation is unavailable.").foregroundStyle(SottoTheme.rose)
            }
        } else {
            Text(mode == .word ? word.meaning : word.lemma)
                .font(.system(.largeTitle, design: .serif, weight: .medium))
                .foregroundStyle(SottoTheme.ink).accessibilityAddTraits(.isHeader)
        }
    }

    private func rate(_ known: Bool) {
        guard kind == .swipe, !revealed else { return }
        if known { advance(to: (index + 1) % words.count) }
        else { revealed = true }
    }

    private func advance(to next: Int) {
        answer = ""
        revealed = false
        index = next
        promptFocused = true
    }
}
