import SwiftUI
import UIKit
import PencilKit

struct ClassSessionView: View {
    @Environment(\.sottoLayout) private var layout
    @EnvironmentObject private var model: SottoAppModel
    let classDetail: SottoClassDetail

    @ObservedObject var progress: LearningProgressStore
    @State private var hydrated = false
    @State private var answers: [String: Int] = [:]
    @State private var submittedAnswers: [String: Int] = [:]
    @ObservedObject var drafts: WritingDraftStore
    var activityOwner: SottoLearnerIdentity? = nil
    var initialSectionId: String? = nil
    @State private var selectedStage = "lesson"
    @State private var showingRemoveConfirmation = false
    @State private var selectionHelpRequest: LearnerSelectionHelpRequest?
    @State private var selectionHelp: SottoSelectionHelpResponse?
    @State private var selectionHelpError: String?
    @State private var isLoadingSelectionHelp = false
    @State private var isExportingClass = false
    @State private var classExportError: String?
    @State private var exportedClass: ClassPDFExport?
    @State private var unreviewedPencilAnswers = Set<String>()
    @State private var pencilReviewError: String?
    @State private var pencilToolPicker = WorkbookTools.makeWorkbookToolPicker()
    @State private var prerequisite: ScopedClassPrerequisite?
    @State private var showingAssessment = false

    private var currentClass: SottoClassDetail {
        model.selectedClass ?? classDetail
    }

    private var prerequisiteScope: ClassPrerequisiteScope? {
        guard let credentials = model.credentials, credentials.selectedProfile != nil,
              model.selectedClass?.id == classDetail.id,
              let sourceHash = currentClass.prerequisiteSourceHash else { return nil }
        return ClassPrerequisiteScope(credentials: credentials, classId: currentClass.id, sourceHash: sourceHash)
    }

    private var currentPrerequisite: SottoClassPrerequisiteResponse? {
        guard let scope = prerequisiteScope, prerequisite?.scope == scope else { return nil }
        return prerequisite?.response
    }

    /// Only the choices that moved since the last submit.
    private var changedAnswers: [SottoSubmitAnswer] {
        answers
            .filter { submittedAnswers[$0.key] != $0.value }
            .map { SottoSubmitAnswer(questionId: $0.key, selectedIndex: $0.value) }
    }

    private var everyAnswer: [SottoSubmitAnswer] {
        answers.map { SottoSubmitAnswer(questionId: $0.key, selectedIndex: $0.value) }
    }

    private var hasChanges: Bool {
        !changedAnswers.isEmpty || drafts.hasChanges
    }

    var body: some View {
        NavigationStack {
            sessionLifecycle
        }
    }

    private var sessionScroll: some View {
        ScrollViewReader { scroll in
            ScrollView {
                if currentClass.taskMaterialRevision == nil && !currentClass.submitted {
                    Text("Update your Sotto server before saving class edits. Your work stays on this screen until it can be verified.")
                        .foregroundStyle(.red)
                        .padding(.horizontal, 16)
                }
                classContent
                    .padding(layout == .compact ? 16 : 28)
                    .frame(maxWidth: 980, alignment: .leading)
                    .background {
                        WorkbookPencilScrollPolicy(enabled: model.pencilWorkbook && layout.supportsHandwriting)
                            .allowsHitTesting(false)
                    }
                    .id("class-content")
            }
            .onChange(of: selectedStage) { _, _ in scroll.scrollTo("class-content", anchor: .top) }
        }
    }

    private var sessionSheets: some View {
        sessionScroll
            .background(SottoTheme.paper)
            .navigationTitle(
                currentClass.courseNotesOnly == true
                    ? (model.pencilWorkbook && layout.supportsHandwriting ? "Course notes workbook" : "Course notes")
                    : (model.pencilWorkbook && layout.supportsHandwriting ? "Class \(currentClass.order) workbook" : "Class \(currentClass.order)")
            )
            .navigationBarTitleDisplayMode(.inline)
            .sheet(isPresented: $showingAssessment) {
                ClassAssessmentView(classId: currentClass.id, attempt: currentClass.attempt ?? 1) { result in
                    model.classResult = result
                    showingAssessment = false
                    selectedStage = "review"
                }
                .environmentObject(model)
            }
            .toolbar {
                sessionToolbar
            }
            .sheet(isPresented: workbookSheetBinding) {
                if let workbook = model.workbook {
                    WorkbookView(response: workbook)
                        .environmentObject(model)
                }
            }
            .sheet(item: $exportedClass) { export in
                ClassShareSheet(activityItems: [export.url])
            }
            .alert(
                "Could not export class",
                isPresented: Binding(
                    get: { classExportError != nil },
                    set: { if !$0 { classExportError = nil } }
                )
            ) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(classExportError ?? "")
            }
            .sheet(item: $selectionHelpRequest, onDismiss: resetSelectionHelp) { request in
                SelectionHelpSheet(
                    request: request,
                    help: selectionHelp,
                    isLoading: isLoadingSelectionHelp,
                    errorMessage: selectionHelpError
                ) {
                    Task {
                        await loadSelectionHelp(for: request)
                    }
                }
                .presentationDetents([.medium, .large])
                .task(id: request.id) {
                    await loadSelectionHelp(for: request)
                }
            }
    }

    private var sessionLifecycle: some View {
        sessionSheets
            .confirmationDialog("Remove class?", isPresented: $showingRemoveConfirmation, titleVisibility: .visible) {
                Button("Remove class", role: .destructive) {
                    let classId = currentClass.id
                    model.run {
                        await model.deleteSelectedClass(classId: classId, progress: progress)
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This removes the current generated class and clears the active-class gate so you can generate a new one.")
            }
            .task(id: currentClass.id) {
                guard !hydrated else { return }
                progress.configure(client: model.makeClient(), path: "/api/v1/classes/\(currentClass.id)",
                    revision: currentClass.progressRevision ?? 0, attempt: currentClass.attempt ?? 1,
                    materialRevision: currentClass.taskMaterialRevision)
                answers = progress.answers ?? currentClass.learnerAnswers ?? [:]
                drafts.register(currentClass.sections.flatMap(\.writingPrompts), savedDrafts: currentClass.writingDrafts ?? [:])
                hydrated = true
                selectedStage = initialSectionId ?? "lesson"
                refreshPencilReviews()
            }
            .onChange(of: answers) { _, _ in saveProgress(); refreshPencilReviews() }
            .onChange(of: drafts.texts) { _, _ in saveProgress(); refreshPencilReviews() }
            .onDisappear { Task { await progress.flush() } }
            .onChange(of: currentClass.sections.map(\.id)) { _, _ in
                answers = currentClass.learnerAnswers ?? [:]
                refreshPencilReviews()
            }
    }

    private var classContent: some View {
        VStack(alignment: .leading, spacing: 26) {
            stageNavigation
            LearningSaveFailureView(progress: progress)
            pencilReviewStatus
            if let scope = prerequisiteScope {
                ClassPrerequisiteView(detail: currentClass, scope: scope, saved: $prerequisite)
                    .id(scope)
                    .frame(height: selectedStage == "lesson" ? nil : 0)
                    .clipped()
                    .accessibilityHidden(selectedStage != "lesson")
            }
            if selectedStage == "lesson" {
                if let teaching = currentClass.teaching {
                    ClassTeachingView(classId: currentClass.id, teaching: teaching, intro: currentClass.intro, prerequisite: currentPrerequisite, lessonHelpRevision: currentClass.lessonHelpRevision, onSelectionHelp: openSelectionHelp)
                    if let intro = currentClass.intro {
                        DisclosureGroup("Class summary") {
                            ClassIntroBlock(intro: intro, onSelectionHelp: openSelectionHelp)
                        }
                    }
                } else if let intro = currentClass.intro {
                    ClassIntroBlock(intro: intro, onSelectionHelp: openSelectionHelp)
                }
                ClassSpeakingHistoryView(
                    classId: currentClass.id,
                    history: currentClass.speakingHistory ?? [],
                    unlinked: currentClass.speakingHistoryUnlinked ?? []
                )
                ClassWritingHistoryView(
                    history: currentClass.writingHistory ?? [],
                    orphanDrafts: currentClass.orphanWritingDrafts ?? []
                )
                ClassQuizHistoryView(
                    history: currentClass.quizHistory ?? [],
                    orphanAnswers: currentClass.orphanQuizAnswers ?? [],
                    receipts: currentClass.quizSubmissionReceipts ?? [],
                    unreadable: currentClass.quizHistoryUnreadable ?? false
                )
            } else if selectedStage == "review" {
                if let result = model.classResult {
                    ClassResultBanner(result: result)
                    if result.source == "ASSESSMENT" && !result.passed {
                        Text("Your result is saved. Assessment retry is not available yet.")
                    }
                }
                ClassFeedbackClinicBlock(classDetail: currentClass, result: model.classResult)
                workbookSubmissionFooter
            } else if let section = orderedSections.first(where: { $0.id == selectedStage }) {
                if model.pencilWorkbook && layout.supportsHandwriting &&
                    (!section.questions.isEmpty || !section.writingPrompts.isEmpty) {
                    Text("Draw on the white page with Apple Pencil. Scroll with a finger. Tap Read my marks, check the result, then tap Use reviewed answer.")
                        .font(.callout).foregroundStyle(SottoTheme.muted)
                }
                DisclosureGroup("Lesson notes") {
                    if let teaching = currentClass.teaching {
                        ClassTeachingView(classId: currentClass.id, teaching: teaching, intro: currentClass.intro, prerequisite: currentPrerequisite, lessonHelpRevision: currentClass.lessonHelpRevision, onSelectionHelp: openSelectionHelp)
                    } else if let intro = currentClass.intro {
                        ClassIntroBlock(intro: intro, onSelectionHelp: openSelectionHelp)
                    }
                }
                classSection(section).id(section.id)
            }
            stageActions
        }
    }

    private var orderedSections: [SottoClassSection] {
        let order = ["GRAMMAR", "READING", "LISTENING", "SPEAKING", "WRITING"]
        return currentClass.sections.sorted {
            (order.firstIndex(of: $0.skill.uppercased()) ?? 99) <
                (order.firstIndex(of: $1.skill.uppercased()) ?? 99)
        }
    }

    private var stages: [String] { ["lesson"] + orderedSections.map(\.id) + ["review"] }

    private var stageNavigation: some View {
        Picker("Class section", selection: $selectedStage) {
            Text("Lesson").tag("lesson")
            ForEach(orderedSections) { section in
                Text(classSkillLabel(section.skill)).tag(section.id)
            }
            Text("Review and submit").tag("review")
        }
        .pickerStyle(.menu)
        .controlSize(.large)
        .accessibilityIdentifier("class-section-picker")
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var stageActions: some View {
        let index = stages.firstIndex(of: selectedStage) ?? 0
        return ViewThatFits(in: .horizontal) {
            HStack {
                Button("Previous section") { selectedStage = stages[index - 1] }
                    .disabled(index == 0)
                Spacer()
                nextStageButton(index: index)
            }
            VStack(alignment: .leading, spacing: 12) {
                Button("Previous section") { selectedStage = stages[index - 1] }
                    .disabled(index == 0)
                nextStageButton(index: index)
            }
        }
        .buttonStyle(.bordered)
        .controlSize(.large)
    }

    private func nextStageButton(index: Int) -> some View {
        Button(index == 0 ? "Start practice" : "Next section") {
            selectedStage = stages[index + 1]
        }
        .disabled(index + 1 >= stages.count)
    }

    private func classSection(_ section: SottoClassSection) -> some View {
        ClassSectionView(
            classId: currentClass.id,
            section: section,
            answers: $answers,
            drafts: drafts,
            pencilWorkbook: model.pencilWorkbook && layout.supportsHandwriting,
            classAttempt: currentClass.attempt ?? 1,
            speakingBinding: currentClass.attempt.flatMap { attempt in
                currentClass.taskMaterialRevision.map { SottoClassSpeakingBinding(attempt: attempt, materialRevision: $0) }
            },
            activityOwner: activityOwner,
            pencilToolPicker: pencilToolPicker,
            prerequisite: currentPrerequisite,
            onPencilReviewRequired: updatePencilReview,
            onSelectionHelp: openSelectionHelp
        )
    }

    private func updatePencilReview(id: String, required: Bool) {
        if required { unreviewedPencilAnswers.insert(id) }
        else { unreviewedPencilAnswers.remove(id) }
    }

    @ViewBuilder
    private var pencilReviewStatus: some View {
        if let pencilReviewError { Text(pencilReviewError).foregroundStyle(.red) }
        if !unreviewedPencilAnswers.isEmpty && !model.pencilWorkbook {
            Text(layout.supportsHandwriting ? "Open Workbook to review your saved Pencil answers before submitting." :
                "Widen this window to review your saved Pencil answers before submitting.")
                .foregroundStyle(SottoTheme.primary)
        }
    }

    @ViewBuilder
    private var workbookSubmissionFooter: some View {
        if !unreviewedPencilAnswers.isEmpty {
            Text("Review your Pencil answers before submitting. Read my marks helps you check circles, edits, and handwriting.")
                .foregroundStyle(SottoTheme.primary)
        }
        submitButton.buttonStyle(SottoPrimaryButtonStyle())
    }

    @ToolbarContentBuilder
    private var sessionToolbar: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button("Close") { model.closeClass() }
        }
        ToolbarItemGroup(placement: .primaryAction) {
            if layout == .compact {
                Menu { classTools } label: {
                    Label("Class actions", systemImage: "ellipsis.circle")
                }
            } else {
                classTools
            }
            submitButton
        }
    }

    @ViewBuilder
    private var classTools: some View {
        ProfileToolbarMenu {
            model.closeClass()
        }

        Button {
            exportCurrentClass()
        } label: {
            Label(isExportingClass ? "Exporting" : "Export", systemImage: "square.and.arrow.up")
        }
        .disabled(isExportingClass)

        Button {
            if layout.supportsHandwriting {
                model.pencilWorkbook.toggle()
                return
            }
            let classId = currentClass.id
            model.run {
                await model.openWorkbookPDF(for: classId)
            }
        } label: {
            if layout.supportsHandwriting {
                Text(model.pencilWorkbook ? "Class view" : "Workbook")
            } else {
                Label("Workbook", systemImage: "doc")
            }
        }

        if layout.supportsHandwriting {
            Button("PDF notes", systemImage: "doc") {
                model.run { await model.openWorkbookPDF(for: currentClass.id) }
            }
        }

        Menu {
            Button {
                model.run {
                    await model.regenerateSelectedClass()
                }
            } label: {
                Label("Regenerate class", systemImage: "arrow.triangle.2.circlepath")
            }

            Button(role: .destructive) {
                showingRemoveConfirmation = true
            } label: {
                Label("Remove class", systemImage: "trash")
            }
        } label: {
            Label("Class settings", systemImage: "ellipsis.circle")
        }
        .disabled(model.isLoading)

    }

    private var submitButton: some View {
        Button {
            let classId = currentClass.id
            model.run {
                let graded = await drafts.submit(
                    source: .classSession(classId: classId),
                    model: model,
                    includingUnchanged: false
                )
                guard graded else { return }

                let payload = everyAnswer
                do {
                    guard let client = model.makeClient() else { return }
                    let prelude = try await client.fetchClassPrelude(classId: classId)
                    guard model.isCurrentLearningClient(client), model.selectedClass?.id == classId else { return }
                    if [.base, .addendum].contains(prelude.kind) {
                        guard prelude.acknowledged == true else {
                            throw SottoAPIError.message("Review the lesson before starting the assessment.")
                        }
                        _ = try await progress.flushRevision()
                        guard model.isCurrentLearningClient(client), model.selectedClass?.id == classId else { return }
                        showingAssessment = true
                    } else if prelude.kind == .notRequired || prelude.kind == .replay {
                        if await model.submitClassAnswers(payload) { submittedAnswers = answers }
                    } else {
                        throw SottoAPIError.message("The lesson is not ready. Check its saved status.")
                    }
                } catch {
                    model.errorMessage = error.localizedDescription
                }
            }
        } label: {
            Label("Submit", systemImage: "checkmark.circle.fill")
        }
        .disabled(!hydrated || drafts.isOverLimit || drafts.isSubmitting || !unreviewedPencilAnswers.isEmpty)
    }

    private func refreshPencilReviews() {
        guard let credentials = model.credentials, let profile = credentials.selectedProfile else { return }
        let reviews = PencilReviewStore()
        let inks = LearningInkStore()
        var required = Set<String>()
        pencilReviewError = nil
        for section in currentClass.sections {
            let exercises = section.questions.map { PencilExercise.question($0) } + section.writingPrompts.map { PencilExercise.writing($0) }
            for exercise in exercises {
                let digest = PencilExercisePaper.taskDigest(prompt: exercise.prompt, passage: exercise.passage, options: exercise.options)
                let key = LearningInkStore.scope(server: credentials.serverURL, profileID: profile.id,
                    activity: "pencil/v1/\(currentClass.id)/\(currentClass.attempt ?? 1)/\(exercise.id)/\(digest)")
                let confirmed: PencilAnswer? = exercise.kind == "QUESTION" ? answers[exercise.id].map { .choice($0) } :
                    drafts.draft(for: exercise.id).map { .writing($0.text) }
                do {
                    if try reviews.requiresReview(drawing: inks.load(key), key: key, confirmedAnswer: confirmed) { required.insert(exercise.id) }
                } catch {
                    required.insert(exercise.id)
                    pencilReviewError = "Saved Pencil work could not be opened. It will not be overwritten. \(error.localizedDescription)"
                }
            }
        }
        unreviewedPencilAnswers = required
    }

    private func saveProgress() {
        guard hydrated, !currentClass.submitted else { return }
        progress.update(answers: answers, writingDrafts: drafts.texts)
    }

    private var workbookSheetBinding: Binding<Bool> {
        Binding {
            model.workbook != nil
        } set: { isPresented in
            if !isPresented {
                model.workbook = nil
            }
        }
    }

    private func openSelectionHelp(text: String, contextText: String) {
        let cleaned = cleanLearnerSelection(text)
        guard !cleaned.isEmpty else { return }
        selectionHelp = nil
        selectionHelpError = nil
        isLoadingSelectionHelp = true
        selectionHelpRequest = LearnerSelectionHelpRequest(
            courseId: currentClass.courseId,
            text: cleaned,
            contextText: cleanLearnerSelection(contextText)
        )
    }

    private func loadSelectionHelp(for request: LearnerSelectionHelpRequest) async {
        guard selectionHelpRequest?.id == request.id else { return }
        isLoadingSelectionHelp = true
        selectionHelpError = nil

        do {
            let response = try await model.fetchSelectionHelp(
                courseId: request.courseId,
                text: request.text,
                contextText: request.contextText
            )
            guard selectionHelpRequest?.id == request.id else { return }
            selectionHelp = response
        } catch {
            guard selectionHelpRequest?.id == request.id else { return }
            selectionHelpError = error.localizedDescription
        }

        isLoadingSelectionHelp = false
    }

    private func resetSelectionHelp() {
        selectionHelp = nil
        selectionHelpError = nil
        isLoadingSelectionHelp = false
    }

    private func exportCurrentClass() {
        isExportingClass = true
        classExportError = nil

        do {
            let url = try ClassPDFExporter.export(classDetail: currentClass, answers: answers)
            exportedClass = ClassPDFExport(url: url)
        } catch {
            classExportError = error.localizedDescription
        }

        isExportingClass = false
    }
}
