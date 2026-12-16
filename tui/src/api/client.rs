impl SottoClient {
    /// Build a client for `server_url`, authenticating every request with
    /// `api_key`.
    pub fn new(server_url: &str, api_key: &str) -> Result<Self> {
        let mut headers = reqwest::header::HeaderMap::new();
        let mut auth = reqwest::header::HeaderValue::from_str(&format!("Bearer {api_key}"))
            .map_err(|e| eyre!("invalid API key for Authorization header: {e}"))?;
        auth.set_sensitive(true);
        headers.insert(reqwest::header::AUTHORIZATION, auth);

        let http = reqwest::Client::builder()
            .default_headers(headers.clone())
            .build()
            .map_err(|e| eyre!("failed to build HTTP client: {e}"))?;
        let history_http = reqwest::Client::builder()
            .default_headers(headers)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .map_err(|e| eyre!("failed to build recording client: {e}"))?;

        // Unauthenticated client for downloading presigned/CDN URLs. Never
        // carries the Sotto bearer key, so the credential cannot leak to the
        // third-party host the presigned URL points at.
        let download_http = reqwest::Client::builder()
            .build()
            .map_err(|e| eyre!("failed to build download HTTP client: {e}"))?;

        let base_url = server_url.trim_end_matches('/').to_string();
        // Share the authenticated reqwest client with the generated client so
        // the multipart upload reuses one connection pool + the Bearer header.
        let inner = GeneratedClient::new_with_client(&base_url, http.clone());
        Ok(Self {
            inner,
            http,
            history_http,
            download_http,
            base_url,
        })
    }

    /// List the courses available to the authenticated learner.
    pub async fn courses(&self) -> Result<types::CoursesListResponse> {
        let resp = self
            .inner
            .list_courses()
            .await
            .map_err(|e| eyre!("failed to list courses: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Fetch the practice overview (due counts + recent sessions) for a course.
    pub async fn practice_overview(
        &self,
        course_id: &str,
    ) -> Result<types::PracticeOverviewResponse> {
        let resp = self
            .inner
            .get_practice_overview(course_id)
            .await
            .map_err(|e| eyre!("failed to load practice overview: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Start a single-skill practice session for a course. The response is a
    /// discriminated union: `ready`/`ready_speaking`/`ready_writing` when a
    /// session was created, otherwise `unavailable` with a reason.
    pub async fn start_practice(
        &self,
        course_id: &str,
        kind: types::PracticeKind,
        request_id: uuid::Uuid,
        course_notes_only: bool,
    ) -> Result<types::StartPracticeResponse> {
        let body = types::StartPracticeRequest {
            kind,
            course_notes_only: course_notes_only.then_some(true),
            focus_target_id: None,
            learning_selection: None,
            request_id: Some(request_id),
        };
        let resp = self
            .inner
            .start_practice(course_id, &body)
            .await
            .map_err(|e| eyre!("failed to start practice: {e}"))?;
        Ok(resp.into_inner())
    }

    pub async fn resume_practice(&self, session_id: &str) -> Result<types::StartPracticeResponse> {
        Ok(self
            .inner
            .resume_practice(session_id)
            .await
            .map_err(|e| eyre!("failed to resume practice: {e}"))?
            .into_inner())
    }

    pub async fn practice_generation_action(
        &self,
        session_id: &str,
        recover: bool,
    ) -> Result<types::StartPracticePreparing> {
        let body = types::PracticeGenerationAction {
            action: if recover {
                types::PracticeGenerationActionAction::Recover
            } else {
                types::PracticeGenerationActionAction::Cancel
            },
            acknowledge_unknown_outcome: Some(recover),
        };
        Ok(self
            .inner
            .practice_generation_action(session_id, &body)
            .await
            .map_err(|e| eyre!("failed to change preparation: {e}"))?
            .into_inner())
    }

    pub async fn save_learning_progress(
        &self,
        class: bool,
        id: &str,
        progress: types::LearningProgressRequest,
    ) -> Result<types::LearningProgressResponse> {
        let kind = if class { "classes" } else { "practice" };
        let response = self
            .http
            .patch(format!("{}/api/v1/{kind}/{id}", self.base_url))
            .json(&progress)
            .send()
            .await?;
        let status = response.status();
        if !status.is_success() {
            return Err(eyre!(
                "progress was not saved ({status}): {}",
                response.text().await?
            ));
        }
        Ok(response.json().await?)
    }

    pub async fn submit_practice_writing(
        &self,
        session_id: &str,
        prompt_id: &str,
        text: String,
    ) -> Result<WritingGradeResponse> {
        let url = format!(
            "{}/api/v1/practice/{session_id}/writing/{prompt_id}",
            self.base_url
        );
        self.submit_writing_at(&url, text).await
    }

    /// Submit graded answers for a practice session and return the score.
    pub async fn submit_practice(
        &self,
        session_id: &str,
        answers: Vec<types::SubmitPracticeRequestAnswersItem>,
    ) -> Result<types::SubmitPracticeResponse> {
        let body = types::SubmitPracticeRequest { answers };
        let resp = self
            .inner
            .submit_practice(session_id, &body)
            .await
            .map_err(|e| eyre!("failed to submit practice answers: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Fetch episode detail (listening): ordered segments with playable URLs.
    pub async fn episode(&self, episode_id: &str) -> Result<types::EpisodeDetailResponse> {
        let resp = self
            .inner
            .get_episode(episode_id)
            .await
            .map_err(|e| eyre!("failed to load episode: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Poll grading status for an uploaded speaking attempt.
    pub async fn poll_speaking(
        &self,
        session_id: &str,
        prompt_id: &str,
        recording_id: &str,
    ) -> Result<types::SpeakingPollResponse> {
        let resp = self
            .inner
            .poll_speaking(session_id, prompt_id, recording_id)
            .await
            .map_err(|e| eyre!("failed to poll speaking grade: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Upload a recorded WAV attempt for a practice speaking prompt.
    pub async fn upload_speaking(
        &self,
        session_id: &str,
        prompt_id: &str,
        wav: Vec<u8>,
    ) -> Result<SpeakingUploadResponse> {
        let url = format!(
            "{}/api/v1/practice/{}/speaking/{}",
            self.base_url, session_id, prompt_id
        );
        self.upload_wav(&url, wav, None).await
    }

    /// POST a WAV as multipart (field `audio`, filename `attempt.wav`, mime
    /// `audio/wav`) to `url`. The Bearer header rides on the shared client.
    /// Shared by the practice and class speaking upload paths.
    async fn upload_wav(&self, url: &str, wav: Vec<u8>, binding: Option<&ClassSpeakingBinding>) -> Result<SpeakingUploadResponse> {
        let part = reqwest::multipart::Part::bytes(wav)
            .file_name("attempt.wav")
            .mime_str("audio/wav")
            .map_err(|e| eyre!("invalid audio mime: {e}"))?;
        let mut form = reqwest::multipart::Form::new().part("audio", part);
        if let Some(binding) = binding {
            if binding.attempt <= 0 || binding.material_revision.len() != 64 ||
                !binding.material_revision.bytes().all(|value| value.is_ascii_digit() || (b'a'..=b'f').contains(&value)) {
                return Err(eyre!("Class material identity is unavailable."));
            }
            form = form.text("expectedAttempt", binding.attempt.to_string())
                .text("taskMaterialRevision", binding.material_revision.clone());
        }

        let resp = self
            .http
            .post(url)
            .multipart(form)
            .send()
            .await
            .map_err(|e| eyre!("speaking upload request failed: {e}"))?;
        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            if binding.is_some() && serde_json::from_str::<serde_json::Value>(&body).ok()
                .and_then(|value| value["code"].as_str().map(str::to_string))
                .is_some_and(|code| match code.as_str() {
                    "CLASS_MATERIAL_CHANGED" | "PREREQUISITE_ACK_REQUIRED" => status.as_u16() == 409,
                    "CLASS_RECORDING_REJECTED" => [400, 401, 404, 409].contains(&status.as_u16()),
                    _ => false,
                }) {
                return Err(ClassRecordingRejected.into());
            }
            return Err(eyre!("speaking upload failed ({status}): {body}"));
        }
        let receipt = resp.json::<SpeakingUploadResponse>()
            .await
            .map_err(|e| eyre!("could not parse upload response: {e}"))?;
        if receipt.recording_id.trim().is_empty() || receipt.recording_id.trim() != receipt.recording_id || receipt.status != "PENDING" {
            return Err(eyre!("The upload receipt is incomplete. Its outcome is unknown."));
        }
        Ok(receipt)
    }

    /// Download raw bytes from an absolute (presigned/CDN) URL.
    ///
    /// Uses the UNAUTHENTICATED [`Self::download_http`] client so the Sotto API
    /// key is never sent to the third-party host the presigned URL points at.
    /// Errors are reported without the URL, since presigned links carry
    /// credentials in their query string that must not be logged.
    pub async fn class_history_audio(&self, class_id: &str, prompt_id: &str, recording_id: &str) -> Result<Vec<u8>> {
        const MAX_BYTES: usize = 64 * 1024 * 1024;
        if [class_id, prompt_id, recording_id].iter().any(|id| id.is_empty() || id.len() > 200 || *id == "." || *id == "..") {
            return Err(eyre!("Invalid saved recording identity"));
        }
        let mut url = reqwest::Url::parse(&self.base_url).map_err(|_| eyre!("Invalid server URL"))?;
        if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
            return Err(eyre!("Invalid server URL"));
        }
        url.set_query(None);
        url.set_fragment(None);
        {
            let mut segments = url.path_segments_mut().map_err(|_| eyre!("Invalid server URL"))?;
            segments.pop_if_empty().extend(["api", "v1", "classes", class_id, "speaking", prompt_id, "recordings", recording_id, "audio"]);
        }
        let mut response = self.history_http.get(url).header(reqwest::header::ACCEPT, "audio/*, application/octet-stream")
            .send().await.map_err(|_| eyre!("Saved recording request failed"))?;
        if response.status() != reqwest::StatusCode::OK { return Err(eyre!("Saved recording unavailable ({})", response.status())); }
        let content_type = response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
        if !content_type.starts_with("audio/") && !content_type.starts_with("application/octet-stream") {
            return Err(eyre!("The server did not return audio"));
        }
        if response.content_length().is_some_and(|length| length > MAX_BYTES as u64) { return Err(eyre!("Saved recording is too large for terminal playback")); }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| eyre!("Could not read saved recording"))? {
            if chunk.len() > MAX_BYTES.saturating_sub(bytes.len()) { return Err(eyre!("Saved recording is too large for terminal playback")); }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    pub async fn download(&self, url: &str) -> Result<Vec<u8>> {
        let resp = self
            .download_http
            .get(url)
            .send()
            .await
            // reqwest's error Display can embed the URL (with presigned
            // credentials); use the status-only kind here, not `{e}`.
            .map_err(|_| eyre!("audio download request failed"))?;
        let status = resp.status();
        if !status.is_success() {
            return Err(eyre!("audio download failed ({status})"));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|_| eyre!("could not read audio bytes"))?;
        Ok(bytes.to_vec())
    }

    // --- Classes ----------------------------------------------------------

    /// Create/advance to the next gated class. Hand-rolled (not progenitor-
    /// generated) because the route returns two distinct bodies by status:
    /// `201 { classId }` or `200 { done: true }`. Dispatches on the status into
    /// [`NextClassOutcome`]. The 409 "gated" case surfaces as an error.
    pub async fn next_class(
        &self,
        course_id: &str,
        course_notes_only: bool,
    ) -> Result<NextClassOutcome> {
        let url = format!("{}/api/v1/courses/{}/next-class", self.base_url, course_id);
        // The route accepts an optional `{ sourceUrl?, topic?, courseNotesOnly? }`
        // body; an empty object requests a normal curriculum class.
        let payload = if course_notes_only {
            serde_json::json!({ "courseNotesOnly": true })
        } else {
            serde_json::json!({})
        };
        let resp = self
            .http
            .post(&url)
            .json(&payload)
            .send()
            .await
            .map_err(|e| eyre!("next-class request failed: {e}"))?;

        match resp.status().as_u16() {
            201 => {
                let body: types::NextClassCreatedResponse = resp
                    .json()
                    .await
                    .map_err(|e| eyre!("could not parse next-class (created): {e}"))?;
                Ok(NextClassOutcome::Created {
                    class_id: body.class_id,
                })
            }
            200 => {
                // 200 always carries { done: true }; parse to validate the shape.
                let _body: types::NextClassDoneResponse = resp
                    .json()
                    .await
                    .map_err(|e| eyre!("could not parse next-class (done): {e}"))?;
                Ok(NextClassOutcome::Done)
            }
            409 => {
                let body: serde_json::Value = resp.json().await?;
                match body["activeClassId"].as_str() {
                    Some(class_id) => Ok(NextClassOutcome::Created {
                        class_id: class_id.to_string(),
                    }),
                    None => Err(eyre!("The class gate could not be resolved: {body}")),
                }
            }
            status => {
                let body = resp.text().await.unwrap_or_default();
                Err(eyre!("next-class failed ({status}): {body}"))
            }
        }
    }

    pub async fn repair_class(
        &self,
        class_id: &str,
        expected_attempt: i64,
    ) -> Result<NextClassOutcome> {
        let response = self
            .http
            .post(format!("{}/api/v1/classes/{class_id}", self.base_url))
            .json(&serde_json::json!({ "scope": "sections", "expectedAttempt": expected_attempt }))
            .send()
            .await?;
        if response.status().as_u16() != 202 {
            return Err(eyre!(
                "Class repair was not accepted ({}): {}",
                response.status(),
                response.text().await?
            ));
        }
        let receipt: types::ClassRegenerationAccepted = response.json().await?;
        if receipt.status.to_string() != "GENERATING" {
            return Err(eyre!("Invalid class repair acknowledgement"));
        }
        Ok(NextClassOutcome::Created {
            class_id: class_id.to_string(),
        })
    }

    pub async fn class_prelude(&self, class_id: &str) -> Result<types::ClassPreludeResponse> {
        Ok(self.inner.get_class_teaching_prelude(class_id).await
            .map_err(|e| eyre!("failed to load prerequisite teaching: {e}"))?.into_inner())
    }

    pub async fn class_prerequisite(&self, class_id: &str) -> Result<types::ClassPrerequisiteResponse> {
        Ok(self.inner.get_class_prerequisite(class_id).await
            .map_err(|e| eyre!("failed to load prerequisite directions: {e}"))?.into_inner())
    }

    pub async fn prepare_class_prelude(
        &self,
        class_id: &str,
        request: types::ClassPrerequisiteRequest,
        recovery: bool,
    ) -> Result<types::ClassPreludeResponse> {
        Ok(self.inner.prepare_class_teaching_prelude(class_id, recovery.then_some("1"), &request).await
            .map_err(|e| eyre!("failed to prepare prerequisite teaching: {e}"))?.into_inner())
    }

    pub async fn acknowledge_class_prelude(
        &self,
        class_id: &str,
        request: types::ClassPreludeAcknowledgment,
    ) -> Result<types::ClassPreludeAcknowledgmentResponse> {
        Ok(self.inner.acknowledge_class_teaching_prelude(class_id, &request).await
            .map_err(|e| eyre!("failed to save prerequisite acknowledgment: {e}"))?.into_inner())
    }

    /// Fetch a class with its sections.
    pub async fn class(&self, class_id: &str) -> Result<types::ClassDetailResponse> {
        let resp = self
            .inner
            .get_class(class_id)
            .await
            .map_err(|e| eyre!("failed to load class: {e}"))?;
        Ok(resp.into_inner())
    }

    pub async fn class_progress_recovery(&self, class_id: &str) -> Result<types::ClassProgressRecovery> {
        Ok(self.inner.get_class_progress_recovery(class_id).await
            .map_err(|e| eyre!("failed to check class progress: {e}"))?.into_inner())
    }

    /// Submit a class's MC answers and get the grade result.
    pub async fn submit_class(
        &self,
        class_id: &str,
        answers: Vec<types::SubmitClassRequestAnswersItem>,
    ) -> Result<types::SubmitClassResponse> {
        let body = types::SubmitClassRequest { answers };
        let resp = self
            .inner
            .submit_class(class_id, &body)
            .await
            .map_err(|e| eyre!("failed to submit class: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Upload a class speaking attempt (raw multipart at the class path).
    pub async fn upload_class_speaking(
        &self,
        class_id: &str,
        prompt_id: &str,
        binding: &ClassSpeakingBinding,
        wav: Vec<u8>,
    ) -> Result<SpeakingUploadResponse> {
        let url = format!(
            "{}/api/v1/classes/{}/speaking/{}",
            self.base_url, class_id, prompt_id
        );
        self.upload_wav(&url, wav, Some(binding)).await
    }

    /// Poll grading for a class speaking attempt (raw GET; same response shape
    /// as the generated practice poll).
    pub async fn poll_class_speaking(
        &self,
        class_id: &str,
        prompt_id: &str,
        recording_id: &str,
    ) -> Result<types::SpeakingPollResponse> {
        let url = format!(
            "{}/api/v1/classes/{}/speaking/{}",
            self.base_url, class_id, prompt_id
        );
        self.poll_speaking_at(&url, recording_id).await
    }

    /// GET a speaking grading poll at `url` (raw; the response shape matches the
    /// generated practice poll). Shared by the class and exam speaking paths.
    async fn poll_speaking_at(
        &self,
        url: &str,
        recording_id: &str,
    ) -> Result<types::SpeakingPollResponse> {
        let resp = self
            .http
            .get(url)
            .query(&[("recordingId", recording_id)])
            .send()
            .await
            .map_err(|e| eyre!("speaking poll request failed: {e}"))?;
        let status = resp.status();
        if !status.is_success() {
            return Err(eyre!("speaking poll failed ({status})"));
        }
        resp.json::<types::SpeakingPollResponse>()
            .await
            .map_err(|e| eyre!("could not parse speaking poll: {e}"))
    }

    /// Submit a class writing response (`{ text }`), graded synchronously.
    pub async fn submit_class_writing(
        &self,
        class_id: &str,
        prompt_id: &str,
        text: String,
    ) -> Result<WritingGradeResponse> {
        let url = format!(
            "{}/api/v1/classes/{}/writing/{}",
            self.base_url, class_id, prompt_id
        );
        self.submit_writing_at(&url, text).await
    }

    /// POST `{ text }` to a writing-grading `url`. Shared by the class and exam
    /// writing paths.
    async fn submit_writing_at(&self, url: &str, text: String) -> Result<WritingGradeResponse> {
        let resp = self
            .http
            .post(url)
            .json(&serde_json::json!({ "text": text }))
            .send()
            .await
            .map_err(|e| eyre!("writing submit request failed: {e}"))?;
        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(eyre!("writing submit failed ({status}): {body}"));
        }
        resp.json::<WritingGradeResponse>()
            .await
            .map_err(|e| eyre!("could not parse writing grade: {e}"))
    }

    // --- Exams ------------------------------------------------------------

    /// Start a mock exam for `course_id` at an optional CEFR level.
    pub async fn start_exam(
        &self,
        course_id: &str,
        level: Option<types::CefrLevel>,
    ) -> Result<types::StartExamResponse> {
        let course_id = types::StartExamRequestCourseId::try_from(course_id.to_string())
            .map_err(|e| eyre!("invalid course id: {e}"))?;
        let body = types::StartExamRequest { course_id, level };
        let resp = self
            .inner
            .start_exam(&body)
            .await
            .map_err(|e| eyre!("failed to start exam: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Fetch an exam with its sections (and result, once scored).
    pub async fn exam(&self, exam_id: &str) -> Result<types::ExamDetailResponse> {
        let resp = self
            .inner
            .get_exam(exam_id)
            .await
            .map_err(|e| eyre!("failed to load exam: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Submit an exam's MC answers and get the band/score result.
    pub async fn submit_exam(
        &self,
        exam_id: &str,
        answers: Vec<types::SubmitExamRequestAnswersItem>,
    ) -> Result<types::SubmitExamResponse> {
        let body = types::SubmitExamRequest { answers };
        let resp = self
            .inner
            .submit_exam(exam_id, &body)
            .await
            .map_err(|e| eyre!("failed to submit exam: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Upload an exam speaking attempt (raw multipart at the exam path).
    pub async fn upload_exam_speaking(
        &self,
        exam_id: &str,
        prompt_id: &str,
        wav: Vec<u8>,
    ) -> Result<SpeakingUploadResponse> {
        let url = format!(
            "{}/api/v1/exams/{}/speaking/{}",
            self.base_url, exam_id, prompt_id
        );
        self.upload_wav(&url, wav, None).await
    }

    /// Poll grading for an exam speaking attempt.
    pub async fn poll_exam_speaking(
        &self,
        exam_id: &str,
        prompt_id: &str,
        recording_id: &str,
    ) -> Result<types::SpeakingPollResponse> {
        let url = format!(
            "{}/api/v1/exams/{}/speaking/{}",
            self.base_url, exam_id, prompt_id
        );
        self.poll_speaking_at(&url, recording_id).await
    }

    /// Submit an exam writing response (`{ text }`), graded synchronously.
    pub async fn submit_exam_writing(
        &self,
        exam_id: &str,
        prompt_id: &str,
        text: String,
    ) -> Result<WritingGradeResponse> {
        let url = format!(
            "{}/api/v1/exams/{}/writing/{}",
            self.base_url, exam_id, prompt_id
        );
        self.submit_writing_at(&url, text).await
    }

    // --- Placement / memory / onboarding ----------------------------------

    /// Declare a CEFR level manually; creates the course or raises to it.
    pub async fn manual_placement(
        &self,
        native: &str,
        target: &str,
        level: &str,
    ) -> Result<types::ManualPlacementResponse> {
        let body = types::ManualPlacementRequest {
            native: types::ManualPlacementRequestNative::try_from(native.to_string())
                .map_err(|e| eyre!("invalid native language code: {e}"))?,
            target: types::ManualPlacementRequestTarget::try_from(target.to_string())
                .map_err(|e| eyre!("invalid target language code: {e}"))?,
            level: types::CefrLevel::try_from(level)
                .map_err(|e| eyre!("invalid CEFR level: {e}"))?,
        };
        let resp = self
            .inner
            .manual_placement(&body)
            .await
            .map_err(|e| eyre!("failed to set manual placement: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Permanently delete a course and everything tied to it.
    pub async fn delete_course(
        &self,
        course_id: &str,
        confirm: &str,
    ) -> Result<types::DeleteCourseResponse> {
        let body = types::DeleteCourseRequest {
            confirm: confirm.to_string(),
        };
        let resp = self
            .inner
            .delete_course(course_id, &body)
            .await
            .map_err(|e| eyre!("failed to delete course: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Fetch the course's memory graph (vocab/grammar nodes + edges).
    pub async fn graph(&self, course_id: &str) -> Result<types::MemoryGraphResponse> {
        let resp = self
            .inner
            .get_graph(course_id)
            .await
            .map_err(|e| eyre!("failed to load memory graph: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Fetch instance/owner config (self-hosted, owner, non-secret infra).
    pub async fn onboarding_config(&self) -> Result<types::OnboardingConfigResponse> {
        let resp = self
            .inner
            .onboarding_config()
            .await
            .map_err(|e| eyre!("failed to load config: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Fetch the authenticated learner's identity.
    pub async fn me(&self) -> Result<types::MeResponse> {
        let resp = self
            .inner
            .get_me()
            .await
            .map_err(|e| eyre!("failed to load user: {e}"))?;
        Ok(resp.into_inner())
    }

    // --- Adaptive-listening Q&A -------------------------------------------

    /// Ask a contextual question about an episode; returns a PENDING interaction.
    pub async fn ask_interaction(
        &self,
        episode_id: &str,
        question: String,
        timestamp: f64,
    ) -> Result<types::InteractionResponse> {
        let question = types::AskInteractionRequestQuestion::try_from(question)
            .map_err(|e| eyre!("invalid question: {e}"))?;
        let body = types::AskInteractionRequest {
            question,
            timestamp,
        };
        let resp = self
            .inner
            .ask_interaction(episode_id, &body)
            .await
            .map_err(|e| eyre!("failed to ask question: {e}"))?;
        Ok(resp.into_inner())
    }

    /// Poll an interaction's status/answer.
    pub async fn poll_interaction(
        &self,
        episode_id: &str,
        interaction_id: &str,
    ) -> Result<types::InteractionResponse> {
        let resp = self
            .inner
            .poll_interaction(episode_id, interaction_id)
            .await
            .map_err(|e| eyre!("failed to poll question: {e}"))?;
        Ok(resp.into_inner())
    }
}
