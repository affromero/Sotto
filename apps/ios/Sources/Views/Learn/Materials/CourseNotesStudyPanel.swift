import SwiftUI

struct CourseNotesStudyPanel: View {
    @EnvironmentObject private var model: SottoAppModel
    @Environment(\.sottoLayout) private var layout
    let course: SottoCourse
    let hasUnsavedChanges: Bool
    let disabled: Bool

    private var isGenerating: Bool {
        model.classGenerationOperations[course.id] != nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Study from course notes")
                    .font(.headline)
                    .foregroundStyle(SottoTheme.ink)
                Text("Refresh only your saved notes and uploaded materials. Refresher classes stay separate from curriculum progress.")
                    .font(.caption)
                    .foregroundStyle(SottoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if hasUnsavedChanges {
                Text("Save your edits first to include them.")
                    .font(.caption)
                    .foregroundStyle(SottoTheme.primary)
            }

            if course.activeClassId != nil {
                Text("An active class is waiting. Opening it before starting a new refresher.")
                    .font(.caption)
                    .foregroundStyle(SottoTheme.primary)
            }

            SottoAdaptiveStack(spacing: 8) {
                Button {
                    startRefresherClass()
                } label: {
                    Label(
                        course.activeClassId != nil ? "Open active class" : "Take refresher class",
                        systemImage: course.activeClassId != nil ? "play.fill" : "sparkles.rectangle.stack"
                    )
                    .frame(maxWidth: layout == .compact ? .infinity : nil, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .disabled(disabled || isGenerating)

                Menu {
                    ForEach(practiceOptions) { option in
                        Button(option.label) {
                            startNotesPractice(option.kind)
                        }
                    }
                } label: {
                    Label("Practice from notes", systemImage: "target")
                        .frame(maxWidth: layout == .compact ? .infinity : nil, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .disabled(disabled)

                Button {
                    model.openVocabularyStudy(courseId: course.id, courseNotesOnly: true)
                } label: {
                    Label("Vocabulary from notes", systemImage: "character.book.closed")
                        .frame(maxWidth: layout == .compact ? .infinity : nil, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .disabled(disabled)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SottoTheme.paper)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(SottoTheme.line)
        )
    }

    private func startRefresherClass() {
        if let activeClassId = course.activeClassId {
            model.run {
                model.beginClassPrelude(activeClassId)
            }
            return
        }
        model.startClassGeneration(for: course, source: .courseNotes)
    }

    private func startNotesPractice(_ kind: String) {
        if kind == "VOCAB" {
            model.openVocabularyStudy(courseId: course.id, courseNotesOnly: true)
            return
        }
        model.run {
            await model.startPractice(courseId: course.id, kind: kind, courseNotesOnly: true)
        }
    }
}
