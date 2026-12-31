import SwiftUI

struct VocabularyCardSurface<Content: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @GestureState private var dragX: CGFloat = 0
    private var offset: CGFloat { max(-64, min(64, dragX * 0.75)) }
    private var committed: Bool { abs(dragX) >= 80 }
    let canSwipe: Bool
    let rate: (Bool) -> Void
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 18, content: content)
            .frame(maxWidth: .infinity, minHeight: 260, alignment: .leading)
            .padding(22)
            .background(SottoTheme.surface, in: RoundedRectangle(cornerRadius: 20))
            .overlay {
                RoundedRectangle(cornerRadius: 20)
                    .stroke(offset == 0 ? SottoTheme.line : offset > 0 ? SottoTheme.success : SottoTheme.rose,
                            lineWidth: committed ? 3 : 1)
                    .allowsHitTesting(false)
            }
            .offset(x: reduceMotion ? 0 : offset)
            .background(alignment: dragX > 0 ? .leading : .trailing) {
                if !reduceMotion && dragX != 0 {
                    Image(systemName: dragX > 0 ? "checkmark.circle.fill" : "arrow.counterclockwise.circle.fill")
                        .font(.title).foregroundStyle(dragX > 0 ? SottoTheme.success : SottoTheme.rose)
                        .frame(width: 56)
                        .opacity(committed ? 1 : 0.35)
                        .accessibilityHidden(true)
                }
            }
            .sensoryFeedback(.selection, trigger: committed) { !$0 && $1 }
            .contentShape(Rectangle())
            .simultaneousGesture(swipe, including: canSwipe ? .all : .subviews)
    }

    private var swipe: some Gesture {
        DragGesture(minimumDistance: 16, coordinateSpace: .global)
            .updating($dragX) { gesture, distance, _ in
                let drag = gesture.translation
                guard canSwipe, abs(drag.width) > abs(drag.height) * 1.5 else { distance = 0; return }
                distance = drag.width
            }
            .onEnded { gesture in
                let drag = gesture.translation
                guard canSwipe, abs(drag.width) >= 80, abs(drag.width) > abs(drag.height) * 1.5 else { return }
                rate(drag.width > 0)
            }
    }
}

struct VocabularyRatingButtons: View {
    let rate: (Bool) -> Void

    var body: some View {
        SottoAdaptiveStack(spacing: 8) {
            Button { rate(false) } label: {
                Label("Reveal meaning", systemImage: "arrow.left")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered).tint(SottoTheme.rose)
            .accessibilityLabel("Reveal meaning")
            Button { rate(true) } label: {
                Label("Know it", systemImage: "arrow.right")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent).tint(SottoTheme.primary)
            .accessibilityLabel("Know it")
        }
        .controlSize(.large)
    }
}

struct VocabularyRecallControls: View {
    let mode: SottoVocabularyMode
    @Binding var answer: String
    let check: () -> Void
    let reveal: () -> Void

    private var empty: Bool { answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        TextField(mode == .word ? "The word" : "Its meaning", text: $answer)
            .textFieldStyle(.roundedBorder)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.done)
            .onSubmit { if !empty { check() } }
        Button(action: check) {
            Text("Check answer").frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent).tint(SottoTheme.primary).controlSize(.large)
        .disabled(empty)
        Button("I can’t recall it", action: reveal)
            .buttonStyle(.bordered).tint(SottoTheme.primary).controlSize(.large)
    }
}
