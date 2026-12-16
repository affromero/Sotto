import SwiftUI

struct ClassLanguageHelpSheet: View {
    @EnvironmentObject private var model: SottoAppModel
    @Environment(\.sottoLayout) private var layout
    @Environment(\.dismiss) private var dismiss
    let classId: String
    let teaching: SottoClassTeaching
    let revision: String?

    @State private var result: SottoClassLessonHelpResponse?
    @State private var failure: String?
    @State private var busy = false
    @State private var retry = false
    @State private var reload = 0

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    if busy {
                        loadingCard
                    } else if let message = failure ?? (result?.status == .failed ? result?.error : nil) {
                        failureCard(message)
                    } else if let response = result, let help = response.help, response.status == .ready {
                        helpContent(help, response: response)
                    }
                }
                .frame(maxWidth: 760, alignment: .leading)
                .padding(layout == .compact ? 18 : 24)
                .frame(maxWidth: .infinity)
            }
            .background(SottoTheme.paper)
            .navigationTitle("Language help")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Back to lesson") { dismiss() } }
        }
        .tint(SottoTheme.primary)
        .task(id: reload) { await load(retry: retry, generation: reload) }
    }

    @MainActor private func load(retry: Bool, generation: Int) async {
        busy = true
        failure = nil
        result = nil
        defer { if generation == reload { busy = false } }
        do {
            let loader = ClassLessonHelpLoader(
                teaching: teaching,
                revision: revision,
                read: { try await model.fetchClassLessonHelp(classId: classId) },
                start: { try await model.startClassLessonHelp(classId: classId, request: $0) }
            )
            _ = try await loader.load(retry: retry) { value in
                if generation == reload { result = value }
            }
        } catch {
            if !Task.isCancelled && generation == reload { failure = error.localizedDescription }
        }
    }

    private var loadingCard: some View {
        HStack(spacing: 14) {
            ProgressView()
                .tint(SottoTheme.primary)
            Text("Preparing your language help")
                .font(.callout)
                .foregroundStyle(SottoTheme.muted)
        }
        .padding(layout == .compact ? 18 : 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SottoTheme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(SottoTheme.line))
    }

    private func failureCard(_ message: String) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("Language help unavailable", systemImage: "exclamationmark.triangle")
                .font(.headline)
                .foregroundStyle(SottoTheme.ink)
            Text(message)
                .font(.body)
                .foregroundStyle(SottoTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
            Button(result?.canRetry == true ? "Retry language help" : "Check saved status") {
                retry = result?.canRetry == true
                reload += 1
            }
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
        }
        .padding(layout == .compact ? 18 : 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SottoTheme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(SottoTheme.line))
    }

    private func helpContent(_ help: SottoClassLessonHelp, response: SottoClassLessonHelpResponse) -> some View {
        let paragraphs = explanationParagraphs(help.explanation)
        let cardPadding: CGFloat = layout == .compact ? 18 : 24
        let nativeTitle = help.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let originalTitle = teaching.title.trimmingCharacters(in: .whitespacesAndNewlines)

        return VStack(alignment: .leading, spacing: 28) {
            VStack(alignment: .leading, spacing: 10) {
                sectionEyebrow("\(languageName(response.nativeLang)) help")
                Text(help.title)
                    .font(.system(.title, design: .serif).bold())
                    .foregroundStyle(SottoTheme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if !originalTitle.isEmpty && originalTitle != nativeTitle {
                    Text(teaching.title)
                        .font(.callout)
                        .foregroundStyle(SottoTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            Divider()

            VStack(alignment: .leading, spacing: 16) {
                Text("How it works")
                    .font(.headline)
                    .foregroundStyle(SottoTheme.primary)
                ForEach(Array(paragraphs.enumerated()), id: \.offset) { _, paragraph in
                    Text(paragraph)
                        .font(.body)
                        .foregroundStyle(SottoTheme.ink)
                        .lineSpacing(4)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
            }

            correctionCard(help.correctionExplanation, padding: cardPadding)

            VStack(alignment: .leading, spacing: 20) {
                Text("Worked examples")
                    .font(.headline)
                    .foregroundStyle(SottoTheme.primary)
                ForEach(Array(help.workedExamples.enumerated()), id: \.offset) { index, example in
                    VStack(alignment: .leading, spacing: 14) {
                        Divider()
                        sectionEyebrow("Example \(String(format: "%02d", index + 1))")
                        Text(example.prompt)
                            .font(.body)
                            .foregroundStyle(SottoTheme.ink)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)

                        VStack(alignment: .leading, spacing: 12) {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Say it")
                                    .font(.caption.bold())
                                    .foregroundStyle(SottoTheme.muted)
                                Text(teaching.workedExamples[index].answer)
                                    .font(.headline)
                                    .foregroundStyle(SottoTheme.primary)
                                    .lineSpacing(3)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .textSelection(.enabled)
                            }
                            Divider().overlay(SottoTheme.line.opacity(0.6))
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Meaning")
                                    .font(.caption.bold())
                                    .foregroundStyle(SottoTheme.muted)
                                Text(example.meaning)
                                    .font(.callout)
                                    .foregroundStyle(SottoTheme.ink)
                                    .lineSpacing(3)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .textSelection(.enabled)
                            }
                        }
                        .padding(16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(SottoTheme.primary.opacity(0.08))
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

                        VStack(alignment: .leading, spacing: 6) {
                            Text("Why it works")
                                .font(.caption.bold())
                                .foregroundStyle(SottoTheme.muted)
                            Text(example.explanation)
                                .font(.body)
                                .foregroundStyle(SottoTheme.ink)
                                .lineSpacing(3)
                                .fixedSize(horizontal: false, vertical: true)
                                .textSelection(.enabled)
                        }
                    }
                }
            }

            guidedPracticeCard(help, targetLang: response.targetLang, padding: cardPadding)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func correctionCard(_ explanation: String, padding: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            sectionEyebrow("Notice the difference")
            Text("Compare the sentences")
                .font(.system(.title2, design: .serif))
                .foregroundStyle(SottoTheme.ink)
            comparisonRow(
                teaching.commonMistake.incorrect,
                label: "Incorrect",
                accent: SottoTheme.rose,
                emphasized: false
            )
            Image(systemName: "arrow.down")
                .foregroundStyle(SottoTheme.primary)
                .accessibilityHidden(true)
            comparisonRow(
                teaching.commonMistake.correction,
                label: "Correction",
                accent: SottoTheme.success,
                emphasized: true
            )
            Text(explanation)
                .font(.body)
                .foregroundStyle(SottoTheme.ink)
                .lineSpacing(4)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .padding(padding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SottoTheme.primary.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(SottoTheme.line))
    }

    private func guidedPracticeCard(_ help: SottoClassLessonHelp, targetLang: String, padding: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Try it first")
                .font(.headline)
                .foregroundStyle(SottoTheme.primary)

            VStack(alignment: .leading, spacing: 6) {
                Text("In \(languageName(targetLang))")
                    .font(.caption.bold())
                    .foregroundStyle(SottoTheme.muted)
                Text(teaching.guidedPractice.prompt)
                    .font(.headline)
                    .foregroundStyle(SottoTheme.primary)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(SottoTheme.primary.opacity(0.07))
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

            VStack(alignment: .leading, spacing: 6) {
                Text("Meaning")
                    .font(.caption.bold())
                    .foregroundStyle(SottoTheme.muted)
                Text(help.guidedPrompt)
                    .font(.body)
                    .foregroundStyle(SottoTheme.ink)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(alignment: .top, spacing: 12) {
                Rectangle().fill(SottoTheme.primary.opacity(0.5)).frame(width: 3)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Hint")
                        .font(.caption.bold())
                        .foregroundStyle(SottoTheme.muted)
                    Text(help.guidedHint)
                        .font(.callout)
                        .foregroundStyle(SottoTheme.ink)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(padding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SottoTheme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(SottoTheme.line))
    }

    private func comparisonRow(_ text: String, label: String, accent: Color, emphasized: Bool) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Rectangle().fill(accent).frame(width: 3)
            VStack(alignment: .leading, spacing: 6) {
                Text(label)
                    .font(.caption.bold())
                    .foregroundStyle(SottoTheme.muted)
                Text(text)
                    .font(emphasized ? .headline : .body)
                    .foregroundStyle(emphasized ? SottoTheme.primary : SottoTheme.ink)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func sectionEyebrow(_ text: String) -> some View {
        Text(text.uppercased())
            .font(.caption.monospaced().weight(.medium))
            .tracking(1)
            .foregroundStyle(SottoTheme.primary)
    }

    private func explanationParagraphs(_ text: String) -> [String] {
        text.replacingOccurrences(of: "\r\n", with: "\n")
            .components(separatedBy: "\n\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }
}
