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
        VStack(spacing: 18, content: content)
            .frame(maxWidth: .infinity, minHeight: 250)
            .padding(20)
            .background(SottoTheme.surface, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 26, style: .continuous)
                    .stroke(offset == 0 ? SottoTheme.line.opacity(0.6) : offset > 0 ? SottoTheme.success : SottoTheme.rose,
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
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.isEnabled) private var enabled
    let rate: (Bool) -> Void

    var body: some View {
        let stack = dynamicTypeSize > .xLarge
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
        stack {
            action("Reveal meaning", known: false)
            action("Know it", known: true)
        }
        .opacity(enabled ? 1 : 0.6)
    }

    private func action(_ title: String, known: Bool) -> some View {
        Button { rate(known) } label: {
            VStack(spacing: 4) {
                Image(systemName: known ? "arrow.right" : "arrow.left")
                Text(title)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .font(.callout.weight(.semibold))
            .foregroundStyle(known ? SottoTheme.onPrimary : SottoTheme.rose)
            .padding(.horizontal, 6)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 64)
            .background(known ? SottoTheme.success : SottoTheme.rose.opacity(0.10),
                        in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityHint(known ? "Marks the word as known." : "Marks the word as still learning.")
    }
}

struct VocabularyRecallControls: View {
    @FocusState private var focused: Bool
    let mode: SottoVocabularyMode
    @Binding var answer: String
    let check: () -> Void
    let reveal: () -> Void

    private var empty: Bool { answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        TextField(mode == .word ? "The word" : "Its meaning", text: $answer)
            .textFieldStyle(.plain)
            .font(.title3)
            .focused($focused)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(minHeight: 54)
            .background(SottoTheme.paper, in: RoundedRectangle(cornerRadius: 14))
            .overlay {
                RoundedRectangle(cornerRadius: 14)
                    .stroke(focused ? SottoTheme.primary : SottoTheme.line, lineWidth: focused ? 2 : 1)
                    .allowsHitTesting(false)
            }
            .contentShape(Rectangle())
            .onTapGesture { focused = true }
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.done)
            .onSubmit { if !empty { check() } }
        Button(action: check) {
            Text("Check answer").frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent).tint(SottoTheme.primary).controlSize(.large)
        .disabled(empty)
        Button(action: reveal) {
            Text("I can’t recall it").frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.borderless).tint(SottoTheme.primary)
    }
}
