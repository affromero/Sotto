import SwiftUI

struct CourseHeroPanel: View {
    @Environment(\.sottoLayout) private var layout
    let title: String
    let course: SottoCourse
    let isManualPlacement: Bool
    let onPlacement: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.system(layout == .compact ? .title : .largeTitle, design: .serif, weight: .semibold))
                .foregroundStyle(SottoTheme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { level; Spacer(minLength: 0); placement }
                VStack(alignment: .leading, spacing: 4) { level; placement }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var level: some View {
        Text("\(course.currentLevel) · \(levelLabel(course.currentLevel))")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(SottoTheme.primary)
    }

    @ViewBuilder private var placement: some View {
        if isManualPlacement {
            Button(action: onPlacement) {
                Label("Confirm level", systemImage: "checkmark.seal")
                    .font(.callout.weight(.medium))
                    .frame(minHeight: 44)
            }
            .buttonStyle(.borderless)
            .tint(SottoTheme.primary)
            .accessibilityHint("You chose this level. Check whether it fits.")
        } else if course.placementSource == "PLACEMENT" {
            Text("Set by placement test")
                .font(.callout)
                .foregroundStyle(SottoTheme.muted)
        }
    }
}

struct CourseActionGrid: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let lesson: SottoCourseClassSummary?
    let primaryTitle: String
    let primaryIcon: String
    let generating: Bool
    let onPrimary: () -> Void
    let onPractice: (String) -> Void
    var onPracticeCourseNotes: ((String) -> Void)? = nil
    let due: SottoPracticeOverview?
    let onLive: () -> Void
    let onExam: () -> Void
    let onPlacement: () -> Void
    let onWorkbook: () -> Void
    let onMemory: () -> Void

    /// Vocabulary reviews use the dictionary schedule shown in the picker.
    private func practiceLabel(_ option: PracticeKindOption) -> String {
        guard option.kind != "VOCAB", let due, let count = option.dueCount(in: due), count > 0 else {
            return option.label
        }
        return "\(option.label) (\(count) due)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            CourseCover(lesson: lesson, title: primaryTitle, icon: primaryIcon,
                        generating: generating, action: onPrimary)

            if dynamicTypeSize > .xLarge {
                VStack(spacing: 10) { practiceActions }
            } else {
                HStack(spacing: 12) { practiceActions }
            }

            if dynamicTypeSize > .xLarge {
                VStack(alignment: .leading, spacing: 6) { tools(horizontal: true) }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { tools(horizontal: false) }
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 154))], alignment: .leading, spacing: 8) {
                        tools(horizontal: true)
                    }
                }
            }
        }
    }

    @ViewBuilder private func tools(horizontal: Bool) -> some View {
        CourseTool(title: "Live", icon: "waveform", tint: SottoTheme.rose, horizontal: horizontal, action: onLive)
        CourseTool(title: "Exam", icon: "checklist", tint: SottoTheme.amber, horizontal: horizontal, action: onExam)
        CourseTool(title: "Placement", icon: "checkmark.seal", tint: SottoTheme.teal, horizontal: horizontal, action: onPlacement)
        CourseTool(title: "Workbook", icon: "pencil.and.scribble", tint: SottoTheme.primary, horizontal: horizontal, action: onWorkbook)
        CourseTool(title: "Memory", icon: "brain", tint: SottoTheme.success, horizontal: horizontal, action: onMemory)
    }

    @ViewBuilder private var practiceActions: some View {
        Button { onPractice("VOCAB") } label: {
            StudyActionLabel(title: "Vocabulary", icon: "rectangle.stack.fill",
                             detail: "Flashcards and word review", tint: SottoTheme.primary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Vocabulary, Flashcards and word review")
        .accessibilityHint("Swipe through words or review what’s due.")

        Menu {
            ForEach(practiceOptions) { option in
                Button(practiceLabel(option)) { onPractice(option.kind) }
            }
            if let onPracticeCourseNotes {
                Menu("Course notes only") {
                    ForEach(practiceOptions) { option in
                        Button(option.label) { onPracticeCourseNotes(option.kind) }
                    }
                }
            }
        } label: {
            StudyActionLabel(title: "Practice", icon: "target",
                             detail: "Skills and exercises", tint: SottoTheme.teal)
        }
        .buttonStyle(.plain)
    }
}

private struct StudyActionLabel: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: String
    let icon: String
    let detail: String
    let tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: icon)
                .font(.title2.weight(.semibold))
                .foregroundStyle(tint)
                .frame(minHeight: 28)
                .accessibilityHidden(true)
            Text(title)
                .font(.headline)
                .foregroundStyle(SottoTheme.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text(detail)
                .font(.subheadline)
                .foregroundStyle(SottoTheme.muted)
                .lineLimit(dynamicTypeSize > .xLarge ? 1... : 2...)
                .fixedSize(horizontal: false, vertical: true)
        }
        .multilineTextAlignment(.leading)
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SottoTheme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}

private struct CourseTool: View {
    let title: String
    let icon: String
    let tint: Color
    let horizontal: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            let line = horizontal
                ? AnyLayout(HStackLayout(spacing: 8))
                : AnyLayout(VStackLayout(spacing: 5))
            line {
                Image(systemName: icon)
                    .font(.headline)
                    .foregroundStyle(tint)
                    .frame(minWidth: 44, minHeight: 44)
                    .background(tint.opacity(0.11), in: Circle())
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .fixedSize(horizontal: !horizontal, vertical: true)
                    .foregroundStyle(SottoTheme.ink)
            }
            .frame(maxWidth: .infinity, alignment: horizontal ? .leading : .center)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }
}

struct SourcedClassPanel: View {
    @EnvironmentObject private var model: SottoAppModel
    let course: SottoCourse
    let activeClassId: String?

    @State private var link = ""
    @State private var topics: [SottoTopicSuggestion] = []
    @State private var isLoadingTopics = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            PanelHeader(
                title: "Class about...",
                subtitle: "Use a link or one interest starter.",
                icon: "link"
            )

            HStack(spacing: 10) {
                TextField("Paste a source link", text: $link)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .textFieldStyle(.roundedBorder)

                Button {
                    startFromLink()
                } label: {
                    Image(systemName: "arrow.right")
                        .font(.headline)
                        .frame(width: 44, height: 44)
                        .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)
                .foregroundStyle(SottoTheme.onPrimary)
                .background(SottoTheme.primary)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .disabled(link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityLabel("Build class from link")
            }

            if activeClassId != nil {
                Label("Active class waiting. This opens it first.", systemImage: "bolt.circle")
                    .font(.caption)
                    .foregroundStyle(SottoTheme.muted)
            }

            if isLoadingTopics {
                ProgressView("Loading topic ideas")
                    .controlSize(.small)
            } else if !topics.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Interest starters")
                        .font(.caption.bold())
                        .foregroundStyle(SottoTheme.muted)
                    FlowLayout(spacing: 8) {
                        ForEach(topics) { topic in
                            Button(topic.label) {
                                start(source: .topic(topic.query))
                            }
                            .buttonStyle(ChipButtonStyle(tint: SottoTheme.primary))
                        }
                    }
                }
            }

            if let error {
                Label(error, systemImage: "exclamationmark.triangle")
                    .font(.callout)
                    .foregroundStyle(.red)
            }
        }
        .panelStyle()
        .task(id: course.id) {
            await loadTopics()
        }
    }

    private func loadTopics() async {
        guard topics.isEmpty else { return }
        isLoadingTopics = true
        defer { isLoadingTopics = false }
        do {
            topics = try await model.fetchCourseTopics(courseId: course.id)
        } catch {
            topics = []
        }
    }

    private func startFromLink() {
        let trimmed = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https"
        else {
            error = "Use a full http or https link."
            return
        }
        start(source: .sourceUrl(trimmed))
    }

    private func start(source: SottoClassGenerationSource) {
        error = nil
        if let activeClassId {
            model.run {
                model.beginClassPrelude(activeClassId)
            }
            return
        }
        link = ""
        model.startClassGeneration(for: course, source: source)
    }
}

struct TeachingApproachPanel: View {
    @EnvironmentObject private var model: SottoAppModel
    let course: SottoCourse

    @State private var selected: SottoPedagogyStyle
    @State private var status = ""

    init(course: SottoCourse) {
        self.course = course
        _selected = State(initialValue: course.pedagogy)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            PanelHeader(
                title: "Teaching approach",
                subtitle: "Used for future generation.",
                icon: "slider.horizontal.3"
            )

            Picker("Teaching approach", selection: $selected) {
                ForEach(SottoPedagogyStyle.allCases) { style in
                    Text(style.label).tag(style)
                }
            }
            .pickerStyle(.menu)
            .onChange(of: selected) { _, next in
                save(next)
            }

            VStack(alignment: .leading, spacing: 5) {
                Text(selected.summary)
                    .font(.callout)
                    .foregroundStyle(SottoTheme.ink)
                Text("Based on: \(selected.basis)")
                    .font(.caption)
                    .foregroundStyle(SottoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !status.isEmpty {
                Text(status)
                    .font(.caption)
                    .foregroundStyle(SottoTheme.muted)
            }
        }
        .panelStyle()
        .onChange(of: course.pedagogy) { _, next in
            selected = next
        }
    }

    private func save(_ next: SottoPedagogyStyle) {
        guard next != course.pedagogy else { return }
        status = "Saving..."
        Task {
            do {
                let saved = try await model.updateCoursePedagogy(courseId: course.id, pedagogy: next)
                await MainActor.run {
                    selected = saved
                    status = "Saved for future generation."
                }
            } catch {
                await MainActor.run {
                    selected = course.pedagogy
                    status = "Could not save. Try again."
                }
            }
        }
    }
}

struct CourseNotesEditor: View {
    @EnvironmentObject private var model: SottoAppModel
    let course: SottoCourse

    @State private var bodyText = ""
    @State private var savedBodyText = ""
    @State private var materials: [SottoCourseMaterial] = []
    @State private var materialsCursor: String?
    @State private var materialPageCursors = Set<String>()
    @State private var isLoaded = false
    @State private var isLoading = false
    @State private var isSaving = false
    @State private var message = ""
    @State private var error = ""

    private let maxLength = 12_000

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            PanelHeader(
                title: "Course notes",
                subtitle: "Save official notes, vocab, or textbook context.",
                icon: "note.text"
            )

            CourseMaterialList(materials: materials)
            if let level = SottoLearningLevel(rawValue: course.currentLevel) {
                SourceFocusPracticePanel(courseId: course.id, target: course.targetLang, level: level)
                    .environmentObject(model)
            }
            if let cursor = materialsCursor {
                Button("Load more material originals") { Task { await loadMoreMaterials(cursor) } }
                    .frame(minHeight: 44).disabled(isLoading || isSaving)
            }

            CourseMaterialTransferControls(courseId: course.id) { response in
                materials = response.materials ?? []
                materialsCursor = response.nextCursor
                materialPageCursors = []
                message = "Original materials saved separately from editable notes."
            }
            .environmentObject(model)
            .disabled(!isLoaded || isLoading || isSaving)

            TextEditor(text: $bodyText)
                .font(.body)
                .frame(minHeight: 150)
                .scrollContentBackground(.hidden)
                .padding(10)
                .background(SottoTheme.paper)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(SottoTheme.line)
                )
                .disabled(!isLoaded || isLoading || isSaving)
                .onChange(of: bodyText) { _, next in
                    if next.count > maxLength {
                        bodyText = String(next.prefix(maxLength))
                    }
                }

            HStack {
                Text(isLoading ? "Loading notes..." : "\(max(0, maxLength - bodyText.count)) chars left")
                    .font(.caption)
                    .foregroundStyle(SottoTheme.muted)

                Spacer()

                Button {
                    saveNotes()
                } label: {
                    Label(isSaving ? "Saving" : "Save notes", systemImage: "tray.and.arrow.down")
                }
                .buttonStyle(.borderedProminent)
                .disabled(!isLoaded || isLoading || isSaving)
            }

            if isLoaded && (!savedBodyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !materials.isEmpty) {
                CourseNotesStudyPanel(
                    course: course,
                    hasUnsavedChanges: bodyText != savedBodyText,
                    disabled: isLoading || isSaving
                )
                .environmentObject(model)
            }

            if !message.isEmpty {
                Text(message)
                    .font(.caption)
                    .foregroundStyle(SottoTheme.success)
            }
            if !error.isEmpty {
                Label(error, systemImage: "exclamationmark.triangle")
                    .font(.caption)
                    .foregroundStyle(.red)
            }
        }
        .panelStyle()
        .task(id: course.id) {
            await loadNotes()
        }
    }

    private func loadNotes() async {
        guard !isLoaded else { return }
        isLoading = true
        error = ""
        defer { isLoading = false }
        do {
            let response = try await model.fetchCourseNotes(courseId: course.id)
            let loadedBody = response.body ?? ""
            bodyText = loadedBody
            savedBodyText = loadedBody
            materials = response.materials ?? []
            materialsCursor = response.nextCursor
            materialPageCursors = []
            isLoaded = true
        } catch {
            self.error = "Could not load course notes."
        }
    }

    private func saveNotes() {
        isSaving = true
        error = ""
        message = ""
        Task {
            do {
                let response = try await model.saveCourseNotes(courseId: course.id, body: bodyText)
                await MainActor.run {
                    let saved = response.body ?? ""
                    bodyText = saved
                    savedBodyText = saved
                    message = notesStatus(response)
                    isSaving = false
                }
            } catch {
                await MainActor.run {
                    self.error = "Could not save course notes."
                    isSaving = false
                }
            }
        }
    }

    private func loadMoreMaterials(_ cursor: String) async {
        guard !isLoading, !isSaving, !materialPageCursors.contains(cursor) else { return }
        isLoading = true; error = ""
        defer { isLoading = false }
        do {
            let response = try await model.fetchCourseNotes(courseId: course.id, cursor: cursor)
            let next = response.nextCursor
            guard next == nil || (next != cursor && !materialPageCursors.contains(next!)) else {
                throw SottoAPIError.message("The material list repeated a pagination receipt. Refresh the course before continuing.")
            }
            let known = Set(materials.map(\.id))
            materials.append(contentsOf: (response.materials ?? []).filter { !known.contains($0.id) })
            materialPageCursors.insert(cursor)
            materialsCursor = next
        } catch { self.error = error.localizedDescription }
    }

    private func notesStatus(_ response: SottoCourseNotesResponse) -> String {
        let added = response.addedVocabulary ?? 0
        if added > 0 {
            return "Saved. \(added) vocabulary item\(added == 1 ? "" : "s") added."
        }
        return "Saved."
    }
}

struct CourseClassHistoryPanel: View {
    @EnvironmentObject private var model: SottoAppModel
    let course: SottoCourse

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .firstTextBaseline) {
                PanelHeader(
                    title: "Class history",
                    subtitle: "Reopen classes and workbooks.",
                    icon: "clock.arrow.circlepath"
                )
                Spacer()
                Text("\(course.classes.count) \(course.classes.count == 1 ? "class" : "classes")")
                    .font(.caption.bold())
                    .tracking(1.8)
                    .foregroundStyle(SottoTheme.muted)
            }

            if course.classes.isEmpty {
                Text("Classes you start or complete will appear here.")
                    .foregroundStyle(SottoTheme.muted)
            } else {
                VStack(spacing: 10) {
                    ForEach(course.classes) { item in
                        CourseClassHistoryRow(item: item)
                            .environmentObject(model)
                    }
                }
            }
        }
        .panelStyle()
    }
}

private struct CourseClassHistoryRow: View {
    @EnvironmentObject private var model: SottoAppModel
    @Environment(\.sottoLayout) private var layout
    let item: SottoCourseClassSummary

    var body: some View {
        HStack(alignment: .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 8) {
                    Text(statusLabel(item.status))
                        .font(.caption.bold())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(statusTint(item.status).opacity(0.12))
                        .foregroundStyle(statusTint(item.status))
                        .clipShape(Capsule())

                    Text(item.courseNotesOnly == true
                        ? "Course notes · \(item.lesson.level) · \(dateLabel(item))"
                        : "Class \(item.order) · \(item.lesson.level) · \(dateLabel(item))")
                        .font(.caption)
                        .foregroundStyle(SottoTheme.muted)
                        .lineLimit(1)
                }

                Text(classDisplayTitle(item))
                    .font(.headline)
                    .foregroundStyle(SottoTheme.ink)
                    .fixedSize(horizontal: false, vertical: true)

                HStack(spacing: 10) {
                    Text(item.courseNotesOnly == true
                        ? "Course notes refresher"
                        : (classDisplayTitle(item) == item.lesson.title ? "Course class" : "Source class"))
                    if item.attempt > 1 {
                        Text("attempt \(item.attempt)")
                    }
                    if let score = scoreLabel(item) {
                        Text(score)
                    }
                }
                .font(.caption)
                .foregroundStyle(SottoTheme.muted)
            }

            Spacer(minLength: 12)

            HStack(spacing: 8) {
                Button {
                    model.run {
                        model.beginClassPrelude(item.id)
                    }
                } label: {
                    Label(primaryActionLabel(item.status), systemImage: "book.pages")
                }
                .buttonStyle(.borderedProminent)

                Button {
                    model.run {
                        await model.openWorkbook(for: item.id, pencil: layout.supportsHandwriting)
                    }
                } label: {
                    Label("Workbook", systemImage: "pencil.and.scribble")
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(14)
        .background(SottoTheme.paper)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(SottoTheme.line)
        )
    }
}

private struct PanelHeader: View {
    let title: String
    let subtitle: String
    let icon: String

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon)
                .font(.callout.weight(.semibold))
                .frame(width: 32, height: 32)
                .background(SottoTheme.primary.opacity(0.08))
                .foregroundStyle(SottoTheme.primary)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(SottoTheme.ink)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(SottoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

private struct PanelStyleModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(SottoTheme.surface.opacity(0.76))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(SottoTheme.line.opacity(0.7))
            )
    }
}

private extension View {
    func panelStyle() -> some View {
        modifier(PanelStyleModifier())
    }
}

private struct ChipButtonStyle: ButtonStyle {
    let tint: Color

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.callout.weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(tint.opacity(configuration.isPressed ? 0.14 : 0.07))
            .clipShape(Capsule())
    }
}

private struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout Void
    ) -> CGSize {
        let maxWidth = proposal.width ?? 0
        var currentX: CGFloat = 0
        var currentY: CGFloat = 0
        var lineHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if currentX > 0, currentX + size.width > maxWidth {
                currentX = 0
                currentY += lineHeight + spacing
                lineHeight = 0
            }
            currentX += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }

        return CGSize(width: maxWidth, height: currentY + lineHeight)
    }

    func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout Void
    ) {
        var currentX = bounds.minX
        var currentY = bounds.minY
        var lineHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if currentX > bounds.minX, currentX + size.width > bounds.maxX {
                currentX = bounds.minX
                currentY += lineHeight + spacing
                lineHeight = 0
            }
            subview.place(
                at: CGPoint(x: currentX, y: currentY),
                proposal: ProposedViewSize(size)
            )
            currentX += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
    }
}

/// One practice type, and how many items are waiting for it.
struct PracticeKindOption: Identifiable {
    var id: String { kind }

    let kind: String
    let label: String

    /// Overall counts include each objective once; skill counts can overlap.
    func dueCount(in overview: SottoPracticeOverview) -> Int? {
        overview.due.count(for: kind)
    }
}

let practiceOptions: [PracticeKindOption] = [
    PracticeKindOption(kind: "FULL", label: "Full catch-up"),
    PracticeKindOption(kind: "GRAMMAR", label: "Grammar"),
    PracticeKindOption(kind: "READING", label: "Reading"),
    PracticeKindOption(kind: "LISTENING", label: "Listening"),
    PracticeKindOption(kind: "SPEAKING", label: "Speaking"),
    PracticeKindOption(kind: "WRITING", label: "Writing"),
    PracticeKindOption(kind: "VOCAB", label: "Vocabulary"),
]

func languageName(_ code: String) -> String {
    Locale.current.localizedString(forLanguageCode: code) ?? code.uppercased()
}

private func levelLabel(_ level: String) -> String {
    switch level {
    case "A1":
        return "Beginner"
    case "A2":
        return "Elementary"
    case "B1":
        return "Intermediate"
    case "B2":
        return "Upper-intermediate"
    case "C1":
        return "Advanced"
    case "C2":
        return "Mastery"
    default:
        return level
    }
}

private func statusLabel(_ status: String) -> String {
    switch status {
    case "LOCKED":
        return "Locked"
    case "GENERATING":
        return "Building"
    case "AVAILABLE":
        return "Ready"
    case "IN_PROGRESS":
        return "In progress"
    case "SUBMITTED":
        return "Submitted"
    case "PASSED":
        return "Passed"
    case "FAILED":
        return "Retry"
    default:
        return status.capitalized
    }
}

private func statusTint(_ status: String) -> Color {
    switch status {
    case "PASSED":
        return SottoTheme.success
    case "FAILED":
        return .red
    case "GENERATING", "LOCKED":
        return SottoTheme.muted
    default:
        return SottoTheme.primary
    }
}

private func primaryActionLabel(_ status: String) -> String {
    if status == "PASSED" { return "Review" }
    if status == "FAILED" { return "Retry" }
    if status == "AVAILABLE" { return "Start" }
    return "Resume"
}

private func scoreLabel(_ item: SottoCourseClassSummary) -> String? {
    guard let score = item.submission?.overallScore else { return nil }
    return "\(Int((score * 100).rounded()))%"
}

private func classDisplayTitle(_ item: SottoCourseClassSummary) -> String {
    let title = item.sourceTitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return title.isEmpty ? item.lesson.title : title
}

private func dateLabel(_ item: SottoCourseClassSummary) -> String {
    let raw = item.passedAt ?? item.failedAt ?? item.submittedAt ?? item.createdAt
    guard let raw else { return "recent" }
    let formatter = ISO8601DateFormatter()
    let date = ISO8601DateFormatter.fractional.date(from: raw) ?? formatter.date(from: raw)
    guard let date else { return "recent" }
    return DateFormatter.shortMonthDay.string(from: date)
}

private extension ISO8601DateFormatter {
    static var fractional: ISO8601DateFormatter {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }
}

private extension DateFormatter {
    static var shortMonthDay: DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = .current
        formatter.setLocalizedDateFormatFromTemplate("MMM d")
        return formatter
    }
}
