use std::sync::Arc;

use crate::api::{
    ClassPreludeMaterial, NextClassOutcome, SpeakingUploadResponse, WritingGradeResponse, types,
};

#[derive(Clone, Debug)]
pub(crate) enum LearningMapIntent {
    Open,
    Up,
    Down,
    Select,
    Back,
    Toggle,
    Preview,
    Refresh,
    Level(i8),
    Current,
    Requirements,
    Search,
    Input(char),
    Erase,
    Advance,
    Scroll(i16),
}

/// Actions are the reduced intents the [`crate::app::App`] event loop applies
/// to its state. Terminal input is mapped to actions; async API calls dispatch
/// a tokio task that sends a result action (e.g. [`Action::CoursesLoaded`])
/// back through the channel, so the render loop never blocks on the network.
///
/// Network results are wrapped in `Arc` because [`Action`] is `Clone` (the
/// gitpane loop clones actions) but the underlying error type is not, and the
/// payloads can be large.
#[derive(Clone, Debug)]
pub(crate) enum Action {
    /// Lightweight housekeeping tick.
    Tick,
    /// Redraw the UI.
    Render,
    /// Exit the application.
    Quit,
    /// The terminal was resized to `(width, height)`.
    Resize(u16, u16),

    // --- Navigation / input intents (mapped from key events) ---
    /// Move the active selection cursor up.
    Up,
    /// Move the active selection cursor down.
    Down,
    /// Confirm the current selection (Enter / number key chooses an option).
    Select,
    /// Pick a specific 1-based option/list index (number keys).
    Choose(usize),
    /// Back out one screen level (Esc / q at a non-root screen).
    Back,
    /// Retry the failed action on the persistent error screen (`r`).
    Retry,
    /// Toggle audio play/pause (space, on the listening screen).
    PlayPause,
    /// Start/stop a speaking recording (`r`, on the speaking screen).
    ToggleRecord,
    /// Scroll the current item's prompt up (PageUp; long reading passages).
    ScrollUp,
    /// Scroll the current item's prompt down (PageDown).
    ScrollDown,
    ClassDirectionScroll(bool),
    ClassHistoryToggle,
    ClassHistoryScroll(bool),
    ClassHistoryAudioMove(bool),
    ClassHistoryAudioPlay,
    /// A typed character for the writing editor.
    Input(char),
    /// Newline in the writing editor (Enter).
    InputNewline,
    /// Backspace in the writing editor.
    InputBackspace,
    /// Submit the writing editor's text (Ctrl-D).
    SubmitText,
    /// Start notes-based placement from the language picker (`m`).
    NotesStart,
    /// A typed character for the notes-placement materials editor.
    NotesInput(char),
    /// Newline in the notes-placement materials editor (Enter).
    NotesInputNewline,
    /// Backspace in the notes-placement materials editor.
    NotesInputBackspace,
    /// Submit the pasted materials for level deduction (Ctrl-D).
    NotesSubmit,
    /// Accept the deduced level and create the course ("start here").
    NotesConfirm,
    NotesAcceptPartial,
    /// Take the MC test instead of accepting the deduced level (`t`).
    NotesTakeTest,
    /// Back out of notes placement (Esc).
    NotesCancel,
    /// Continue the course / advance to the next class.
    NextClass,
    LearningMap(LearningMapIntent),
    LearningMapLoaded(u64, ApiResult<types::LearningMapResponse>),
    LearningSelectionPreviewed(u64, ApiResult<types::LearningSelectionPreview>),
    LearningLevelAdvanced(u64, ApiResult<types::LearningLevelCompletion>),

    // --- Async API results, delivered by spawned tasks ---
    //
    // Each result carries the `request generation` it was dispatched under (see
    // `App::request_gen`). The handler drops the result when the generation no
    // longer matches the current one, so a fetch that was in flight when the
    // learner navigated away never applies to the wrong target.
    /// `GET /courses` returned (or failed).
    CoursesLoaded(u64, ApiResult<types::CoursesListResponse>),
    /// `GET /courses/{id}/practice` returned (or failed).
    DueLoaded(u64, ApiResult<types::PracticeOverviewResponse>),
    /// `POST /courses/{id}/practice` returned (or failed).
    PracticeStarted(u64, ApiResult<types::StartPracticeResponse>),
    PracticeCancel,
    PracticeRecover,
    PracticeReconcile,
    PracticeReconciled(String, u64, ApiResult<serde_json::Value>),
    PlayReference,
    PracticeProgressSaved(String, u64, ApiResult<types::LearningProgressResponse>),
    /// `POST /practice/{sessionId}/submit` returned (or failed).
    Submitted(u64, ApiResult<types::SubmitPracticeResponse>),
    /// `GET /episodes/{id}` returned (or failed) for a listening session.
    EpisodeLoaded(u64, ApiResult<types::EpisodeDetailResponse>),
    /// Segment/episode audio bytes were downloaded (or failed) for playback.
    AudioDownloaded(u64, ApiResult<Vec<u8>>),
    /// Multipart speaking upload returned (or failed).
    SpeakingUploaded(u64, ApiResult<SpeakingUploadResponse>),
    /// A speaking grading poll returned (or failed).
    SpeakingPolled(u64, ApiResult<types::SpeakingPollResponse>),

    // --- Classes (the gated CEFR curriculum flow) ---
    /// `POST /courses/{id}/next-class` returned (or failed).
    NextClassResolved(u64, ApiResult<NextClassOutcome>),
    ClassPreludeLoaded(u64, ApiResult<types::ClassPreludeResponse>),
    ClassPreludeMaterialLoaded(u64, ApiResult<ClassPreludeMaterial>),
    /// `GET /classes/{id}` returned (or failed).
    ClassLoaded(u64, ApiResult<types::ClassDetailResponse>),
    /// `POST /classes/{id}/submit` returned (or failed).
    ClassSubmitted(u64, ApiResult<types::SubmitClassResponse>),
    /// A class listening section's episode loaded (or failed).
    ClassEpisodeLoaded(u64, ApiResult<types::EpisodeDetailResponse>),
    /// Class listening audio bytes were downloaded (or failed).
    ClassAudioDownloaded(u64, ApiResult<Vec<u8>>),
    ClassHistoryAudioDownloaded(u64, uuid::Uuid, String, String, String, ApiResult<Vec<u8>>),
    /// A class speaking attempt upload returned (or failed).
    ClassSpeakingUploaded(u64, ApiResult<SpeakingUploadResponse>),
    /// A class speaking grading poll returned (or failed).
    ClassSpeakingPolled(u64, ApiResult<types::SpeakingPollResponse>),
    /// A class writing submission was graded (or failed).
    ClassWritingGraded(u64, ApiResult<WritingGradeResponse>),

    // --- Exams (ungated mock exams; reuse the class section-walk actions
    //     ClassEpisodeLoaded/ClassAudioDownloaded/ClassSpeaking*/ClassWriting* ) ---
    /// Start the mock-exam flow (from the course screen).
    StartExam,
    /// `POST /exams` returned (or failed) — mints the exam id.
    ExamStarted(u64, ApiResult<types::StartExamResponse>),
    /// `GET /exams/{id}` returned (or failed).
    ExamLoaded(u64, ApiResult<types::ExamDetailResponse>),
    /// `POST /exams/{id}/submit` returned (or failed) — band/score result.
    ExamSubmitted(u64, ApiResult<types::SubmitExamResponse>),

    // --- Placement / memory / settings (P6d) ---
    /// Start placement (from the empty courses state or `n` on courses).
    StartPlacement,
    /// Open the memory graph for the current course (`m` on CourseHome).
    OpenMemory,
    /// Open the read-only settings/config view (`s`).
    OpenSettings,
    /// Toggle the placement language picker column (Tab).
    ToggleLangColumn,
    /// `GET /placement` returned (or failed) — the question batch.
    PlacementLoaded(u64, ApiResult<types::GeneratePlacementResponse>),
    /// `POST /placement` returned (or failed) — the assessed level + course id.
    PlacementSubmitted(u64, ApiResult<types::SubmitPlacementResponse>),
    /// `POST /placement/from-notes` returned (or failed) — the deduced level.
    NotesDeduced(u64, ApiResult<crate::api::PlacementAnalysisStatus>),
    /// `POST /placement/from-notes/confirm` returned (or failed) — created course.
    NotesConfirmed(u64, ApiResult<types::ConfirmFromNotesResponse>),
    /// `GET /courses/{id}/graph` returned (or failed) — the memory graph.
    GraphLoaded(u64, ApiResult<types::MemoryGraphResponse>),
    /// `GET /onboarding/config` returned (or failed).
    ConfigLoaded(u64, ApiResult<types::OnboardingConfigResponse>),

    // --- Manual placement overlay (declare a level yourself) ---
    /// Open the manual level picker from the language picker (`l`).
    ManualPlacementOpen,
    /// Submit the picked level (Enter in the overlay).
    ManualPlacementSubmit,
    /// Close the manual level picker (Esc).
    ManualPlacementClose,
    /// `POST /placement/manual` returned (or failed) — created/raised course.
    ManualPlaced(u64, ApiResult<types::ManualPlacementResponse>),

    // --- Course delete overlay (reset / remove) ---
    /// Open the delete-confirm overlay from the course home (`x`).
    DeleteCourseOpen,
    /// A typed character for the delete-confirm input.
    DeleteCourseInput(char),
    /// Backspace in the delete-confirm input.
    DeleteCourseBackspace,
    /// Confirm deletion (Enter once the typed code matches).
    DeleteCourseConfirm,
    /// Close the delete-confirm overlay (Esc).
    DeleteCourseClose,
    /// `DELETE /courses/{id}` returned (or failed).
    CourseDeleted(u64, ApiResult<types::DeleteCourseResponse>),

    // --- Adaptive-listening Q&A (P6e) ---
    /// Toggle the "ask a question" overlay on a listening screen (`a`).
    ToggleAsk,
    /// `POST /episodes/{id}/interact` returned (or failed) — the PENDING ask.
    InteractionAsked(u64, ApiResult<types::InteractionResponse>),
    /// `GET /episodes/{id}/interact/{interactionId}` poll returned (or failed).
    InteractionPolled(u64, ApiResult<types::InteractionResponse>),
    /// Answer-audio bytes downloaded (or failed) for spoken-clarification playback.
    AnswerAudioDownloaded(u64, ApiResult<Vec<u8>>),

    // --- Theme & polish (P7) ---
    /// Toggle the theme picker overlay (`t`).
    ToggleThemePicker,
    /// Toggle the key-help overlay (`?`).
    ToggleHelp,
    /// Cycle the value of the theme picker's focused row (Enter / → / space).
    CycleThemeValue,

    // --- Account management (P9) ---
    /// Toggle the account switcher overlay (`A`).
    ToggleAccounts,
    /// Switch to the profile under the switcher cursor (Enter): rebuild the Api
    /// client for that profile, persist active, and reload.
    SwitchAccount,
    /// Toggle course-notes-only scope on CourseHome (`o`).
    ToggleCourseNotesScope,
}

/// Result of an async API call, shareable across cloned actions. `Ok` carries
/// the typed response; `Err` carries a display string (the underlying error is
/// not `Clone`).
pub(crate) type ApiResult<T> = Arc<Result<T, String>>;
