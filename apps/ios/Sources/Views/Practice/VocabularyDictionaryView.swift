import SwiftUI

struct VocabularyDictionaryQuery: Equatable {
    var search = ""
    var filter = "all"
    var page = 1
    var refresh = 0
    var courseNotesOnly: Bool

    var isFiltered: Bool { !search.isEmpty || filter != "all" }
}

struct VocabularyDictionaryView: View {
    static let searchAnchor = "vocabulary-dictionary-search"

    @EnvironmentObject private var model: SottoAppModel
    let courseId: String
    let dictionary: SottoDictionary
    @Binding var selected: Set<String>
    @Binding var query: VocabularyDictionaryQuery
    @Binding var focusSearch: Bool
    let disabled: Bool
    let onEdit: (SottoDictionaryWord) -> Void
    let onSupportSaved: (String?) -> Void

    @State private var error: String?
    @State private var busyMaterial: String?
    @State private var supportChoice: String?
    @State private var savingSupport = false
    @AccessibilityFocusState private var searchFocused: Bool

    private var support: String {
        supportChoice ?? dictionary.vocabularySupport ?? ""
    }

    var body: some View {
        Section("Your dictionary") {
            TextField("Find a word or meaning", text: $query.search)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .onChange(of: query.search) { _, _ in query.page = 1 }
                .accessibilityFocused($searchFocused)
                .onChange(of: focusSearch, initial: true) { _, requested in
                    // The row may be created only after the form scrolls into the dictionary.
                    guard requested else { return }
                    searchFocused = true
                    focusSearch = false
                }
                .id(Self.searchAnchor)
            Picker("Show", selection: $query.filter) {
                Text("All words").tag("all")
                Text("New").tag("unseen")
                Text("Learning").tag("learning")
                Text("Due").tag("due")
                Text("Strong").tag("strong")
            }
            .onChange(of: query.filter) { _, _ in query.page = 1 }

            if query.isFiltered {
                Button("Clear search and filters") {
                    query.search = ""
                    query.filter = "all"
                    query.page = 1
                }
            }
            if dictionary.words.isEmpty {
                if query.isFiltered { Text("No words match this view.").foregroundStyle(SottoTheme.muted) }
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(dictionary.total) \(dictionary.total == 1 ? "word" : "words")")
                        .font(.headline)
                    if dictionary.counts.hasStudyWords != false {
                        Text(query.courseNotesOnly
                             ? "Selecting words switches from notes to your selection."
                             : "Choose up to 24 words across pages.")
                            .font(.callout).foregroundStyle(SottoTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                ForEach(dictionary.words) { word in
                    VocabularyWordRow(
                        courseId: courseId, word: word, selected: selected.contains(word.id),
                        canAdd: selected.count < 24, disabled: disabled,
                        onSelect: {
                            if selected.contains(word.id) { selected.remove(word.id) }
                            else if selected.count < 24 { selected.insert(word.id) }
                        },
                        onEdit: { onEdit(word) }
                    )
                }
            }

            if dictionary.pages > 1 {
                HStack {
                    Button { query.page -= 1 } label: {
                        Label("Previous page", systemImage: "chevron.left")
                            .labelStyle(.iconOnly).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless).disabled(query.page <= 1)
                    Spacer()
                    Text("\(query.page) / \(dictionary.pages)")
                        .monospacedDigit()
                        .accessibilityLabel("Page \(query.page) of \(dictionary.pages)")
                    Spacer()
                    Button { query.page += 1 } label: {
                        Label("Next page", systemImage: "chevron.right")
                            .labelStyle(.iconOnly).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless).disabled(query.page >= dictionary.pages)
                }
            }
            if let error { Text(error).foregroundStyle(SottoTheme.rose) }
        }

        if !dictionary.materials.isEmpty {
            Section("Words from your materials") {
                ForEach(dictionary.materials) { material in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(material.name).font(.headline)
                        Text(material.status.replacingOccurrences(of: "_", with: " ").capitalized)
                        if material.totalChunks > 0 {
                            Text("\(material.processedChunks) / \(material.totalChunks) sections · \(material.entries) entries").font(.caption)
                        }
                        if let failure = material.error { Text(failure).foregroundStyle(SottoTheme.rose) }
                        if ["NOT_INDEXED", "FAILED", "UNRESOLVED"].contains(material.status) {
                            Button(material.status == "NOT_INDEXED" ? "Index all vocabulary" : "Retry unfinished sections") {
                                Task { await index(material) }
                            }.disabled(disabled || busyMaterial != nil)
                        }
                    }
                }
            }
        }

        Section("Vocabulary support") {
            Picker("What makes vocabulary difficult?", selection: Binding(
                get: { support }, set: { supportChoice = $0 }
            )) {
                Text("I’m not sure yet").tag("")
                Text("Remembering meanings").tag("MEANING_RECALL")
                Text("Finding words").tag("WORD_RECALL")
                Text("Recognizing words by sound").tag("LISTENING_RECOGNITION")
            }
            .disabled(disabled || savingSupport)
            Button("Save vocabulary support") { Task { await saveSupport() } }
                .disabled(disabled || savingSupport || support == (dictionary.vocabularySupport ?? ""))
        }
    }

    private func index(_ material: SottoVocabularyImport) async {
        guard let client = model.makeClient() else { return }
        busyMaterial = material.id
        defer { busyMaterial = nil }
        do {
            try await client.indexVocabulary(materialId: material.id, retry: material.status != "NOT_INDEXED")
            guard model.isCurrentLearningClient(client) else { return }
            error = nil
            query.refresh += 1
        } catch { self.error = error.localizedDescription }
    }

    private func saveSupport() async {
        guard let client = model.makeClient() else { return }
        savingSupport = true
        defer { savingSupport = false }
        do {
            let preference = support.isEmpty ? nil : support
            try await client.saveVocabularySupport(courseId: courseId, support: preference)
            guard model.isCurrentLearningClient(client) else { return }
            error = nil
            onSupportSaved(preference)
            query.refresh += 1
        } catch { self.error = error.localizedDescription }
    }
}

struct VocabularyWordRow: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let courseId: String
    let word: SottoDictionaryWord
    let selected: Bool
    let canAdd: Bool
    let disabled: Bool
    let onSelect: () -> Void
    let onEdit: () -> Void

    var body: some View {
        let hasWord = !word.lemma.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        VStack(alignment: .leading, spacing: 6) {
            if !hasWord {
                Text("This entry has no word to practice.")
                    .foregroundStyle(SottoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            } else if word.hasMeaning {
                selectableWord
            } else {
                definition
                Button("Add meaning", systemImage: "plus", action: onEdit)
                    .buttonStyle(.bordered).controlSize(.large)
                    .accessibilityLabel("Add meaning for \(word.lemma)")
                    .disabled(disabled)
            }
            if word.hasMeaning && hasWord {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { reviewStatus }
                    VStack(alignment: .leading, spacing: 4) { reviewStatus }
                }
                .font(.subheadline)
            }
            if hasWord {
                VocabularyPronunciation(path: "/api/v1/courses/\(courseId)/vocabulary/\(word.id)/audio")
                    .font(.callout.weight(.medium))
            }
            if !word.sources.isEmpty {
                DisclosureGroup("\(word.sourceCount) source \(word.sourceCount == 1 ? "location" : "locations")") {
                    ForEach(Array(word.sources.enumerated()), id: \.offset) { _, source in
                        Text("\(source.name): \(source.quote) · \(source.meaning)")
                            .font(.callout).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
        .padding(.vertical, 6)
    }

    @ViewBuilder private var selectableWord: some View {
        if dynamicTypeSize.isAccessibilitySize { definition }
        HStack(alignment: .center, spacing: 6) {
            if dynamicTypeSize.isAccessibilitySize { Spacer() }
            else { definition }
            Button(action: onSelect) {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.title2)
                    .foregroundStyle(selected ? SottoTheme.primary : SottoTheme.muted)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Select \(word.lemma)")
            .accessibilityAddTraits(selected ? .isSelected : [])
            .disabled(disabled || (!selected && !canAdd))
            Button(action: onEdit) {
                Image(systemName: "pencil")
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Edit meanings for \(word.lemma)")
            .disabled(disabled)
        }
    }

    private var stateLabel: String {
        switch word.state {
        case "unseen": "New"
        case "introduced": "Seen"
        case "due": "Review due"
        default: word.state.capitalized
        }
    }

    @ViewBuilder private var reviewStatus: some View {
        Text(stateLabel)
            .fontWeight(.semibold)
            .foregroundStyle(word.state == "due" ? SottoTheme.primary : SottoTheme.muted)
        if word.lastReviewed != nil {
            Text("Estimated strength \(Int((word.mastery * 100).rounded()))% · \(word.reviews) \(word.reviews == 1 ? "review" : "reviews")")
                .foregroundStyle(SottoTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var definition: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(word.lemma)
                .font(.system(.title2, design: .serif, weight: .semibold))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if word.hasMeaning || word.partOfSpeech != nil {
                let details = [word.hasMeaning ? word.translation : nil, word.partOfSpeech]
                Text(details.compactMap { $0 }.joined(separator: " · "))
                    .foregroundStyle(SottoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct VocabularyMeaningEditor: View {
    @EnvironmentObject private var model: SottoAppModel
    let courseId: String
    let word: SottoDictionaryWord
    let onSave: () -> Void
    @State private var meaning: String
    @State private var aliases: String
    @State private var busy = false
    @State private var error: String?

    init(courseId: String, word: SottoDictionaryWord, onSave: @escaping () -> Void) {
        self.courseId = courseId
        self.word = word
        self.onSave = onSave
        _meaning = State(initialValue: word.hasMeaning ? word.translation : "")
        _aliases = State(initialValue: word.acceptedMeanings.joined(separator: "\n"))
    }

    var body: some View {
        Form {
            Section("On the card") {
                Text(word.lemma)
                    .font(.system(.title2, design: .serif, weight: .semibold))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                TextField("Primary meaning", text: $meaning)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .submitLabel(.done)
            }
            Section {
                TextField("Other meanings", text: $aliases, axis: .vertical)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .lineLimit(3...8)
            } header: {
                Text("Also accept")
            } footer: {
                Text("Enter one meaning per line. Changes apply to future recall sessions.")
            }
        }
        .disabled(busy)
        .scrollContentBackground(.hidden)
        .background(SottoTheme.paper)
        .navigationTitle(word.hasMeaning ? "Edit meanings" : "Add meaning")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy)
        .interactiveDismissDisabled(busy)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { Task { await save() } }
                    .accessibilityLabel("Save meanings")
                    .accessibilityInputLabels(["Save", "Save meanings"])
                    .disabled(busy || meaning.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .alert("Couldn’t save meanings", isPresented: Binding(
            get: { error != nil }, set: { if !$0 { error = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(error ?? "")
        }
    }

    private func save() async {
        guard !busy, let client = model.makeClient() else { return }
        busy = true
        defer { busy = false }
        do {
            let values = aliases.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            try await client.saveVocabularyMeaning(courseId: courseId, wordId: word.id,
                meaning: SottoVocabularyMeaning(translation: meaning.trimmingCharacters(in: .whitespacesAndNewlines), acceptedMeanings: values))
            guard model.isCurrentLearningClient(client) else { return }
            onSave()
        } catch { self.error = error.localizedDescription }
    }
}
