import SwiftUI

struct VocabularyStudyRecap<Continuation: View>: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @AccessibilityFocusState private var summaryFocused: Bool
    let session: SottoPracticeStart
    let receipt: SottoVocabularyReceipt
    let misses: [SottoVocabularyFeedback]
    let showDetails: Bool
    let onRecall: () -> Void
    @ViewBuilder var continuation: () -> Continuation

    private var swipe: Bool { session.focus == .swipe }
    private var flashcards: Bool { session.mode == SottoVocabularyMode.flashcards.rawValue }
    private var result: String {
        if flashcards {
            return "\(receipt.studied) \(receipt.studied == 1 ? "word" : "words") studied"
        }
        return "\(receipt.correct) of \(receipt.total) correct this round"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if showDetails {
                VStack(alignment: .leading, spacing: 12) {
                    summary
                    if !swipe { recall }
                }
                .vocabularyPanel()
            }
            // Keep the refill mounted while waiting to show a settled result.
            continuation()
            if showDetails {
                if swipe { recall }
                if !misses.isEmpty { revisit }
            }
        }
    }

    @ViewBuilder private var summary: some View {
        let stack = dynamicTypeSize > .xLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(spacing: 14))
        stack {
            symbol
            VStack(alignment: .leading, spacing: 4) {
                Text(swipe ? "This set" : "Session complete")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(SottoTheme.primary)
                Text(result)
                    .font(.system(.title2, design: .serif, weight: .semibold))
                    .foregroundStyle(SottoTheme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($summaryFocused)
                    .onAppear { summaryFocused = true }
            }
        }
        if flashcards {
            if let summary = session.ratingSummary {
                Text("\(summary.known) known · \(summary.unknown) still learning")
                    .font(.body.weight(.medium)).monospacedDigit()
                    .foregroundStyle(SottoTheme.ink)
                    .accessibilityHint("Your ratings for this set.")
                if summary.studied > 0 {
                    Text("\(summary.studied) previously studied without a rating.")
                        .font(.callout).foregroundStyle(SottoTheme.muted)
                }
            }
            if session.practiceOnly == true {
                Text("Your review dates stayed the same.")
                    .font(.callout).foregroundStyle(SottoTheme.muted)
            }
        } else {
            Text(misses.isEmpty
                 ? "Come back at your next review to see what you remember."
                 : "Practice missed words now. Come back later to see what you remember.")
                .font(.callout).foregroundStyle(SottoTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var symbol: some View {
        ZStack {
            if flashcards {
                Circle().fill(SottoTheme.primary.opacity(0.1))
                Image(systemName: "rectangle.stack.fill").foregroundStyle(SottoTheme.primary)
            } else {
                Circle().stroke(SottoTheme.teal.opacity(0.16), lineWidth: 4)
                Circle()
                    .trim(from: 0, to: CGFloat(receipt.correct) / CGFloat(max(receipt.total, 1)))
                    .stroke(SottoTheme.teal, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                Image(systemName: receipt.correct == receipt.total ? "checkmark" : "textformat")
                    .foregroundStyle(SottoTheme.teal)
            }
        }
        .font(.system(size: 21, weight: .semibold))
        .frame(width: 48, height: 48)
        .accessibilityHidden(true)
    }

    @ViewBuilder private var recall: some View {
        if session.cards?.isEmpty == false {
            let title = misses.isEmpty
                ? (flashcards ? "Type meanings for this set" : "Test yourself again")
                : "Practice \(misses.count) \(misses.count == 1 ? "word" : "words") again"
            Button(action: onRecall) {
                Label(title, systemImage: "arrow.counterclockwise")
            }
            .buttonStyle(VocabularyStudyActionStyle(primary: !swipe))
            .accessibilityLabel(title)
            .accessibilityHint("Your score and review dates stay the same.")
        }
    }

    private var revisit: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(swipe ? "Recent words to revisit" : "Words to revisit")
                .font(.headline).foregroundStyle(SottoTheme.ink)
                .accessibilityAddTraits(.isHeader)
            ForEach(Array(misses.enumerated()), id: \.offset) { index, feedback in
                if index > 0 { Divider() }
                VStack(alignment: .leading, spacing: 4) {
                    Text(feedback.lemma)
                        .font(.system(.title3, design: .serif, weight: .semibold))
                        .foregroundStyle(SottoTheme.ink)
                    Text(feedback.meaning).foregroundStyle(SottoTheme.muted)
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
            }
        }
        .vocabularyPanel()
    }
}

extension View {
    func vocabularyPanel() -> some View {
        padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(SottoTheme.surface, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }
}

struct VocabularyStudyActionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    let primary: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .foregroundStyle(primary ? SottoTheme.onPrimary : SottoTheme.primary)
            .padding(.vertical, 12)
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(primary ? SottoTheme.primary : SottoTheme.primary.opacity(0.10),
                        in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .opacity(!enabled ? 0.5 : configuration.isPressed ? 0.8 : 1)
    }
}
