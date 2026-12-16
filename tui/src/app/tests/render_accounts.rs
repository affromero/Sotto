    // --- Responsive: tiny-size render smoke --------------------------------

    use ratatui::Terminal;
    use ratatui::backend::TestBackend;

    #[test]
    fn canonical_only_review_is_visible_in_total_and_each_relevant_skill() {
        let mut app = test_app();
        let overview: types::PracticeOverviewResponse = serde_json::from_value(serde_json::json!({
            "due":{"vocab":0,"grammar":0,"objectives":1,"bySkill":{"GRAMMAR":1,"WRITING":1}},
            "totalVocab":0,"recent":[]
        })).unwrap();
        app.view = View::CourseHome {
            course: course("A"), due: DueCounts::from(&overview), menu_cursor: 1,
            notice: None, starting: false, course_notes_only: false,
        };
        let mut terminal = Terminal::new(TestBackend::new(120, 30)).unwrap();
        terminal.draw(|frame| { let _ = app.draw(frame); }).unwrap();
        let text: String = terminal.backend().buffer().content().iter().map(|cell| cell.symbol()).collect();
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(text.contains("Due 1 total"));
        assert!(text.contains("0 legacy grammar"));
        assert!(text.contains("1 objective"));
        assert!(!text.contains("1 objectives"));
        assert!(text.contains("Grammar (1 due)"));
        assert!(text.contains("Writing (1 due)"));
        assert!(text.contains("Full practice (1 due)"));
    }

    #[test]
    fn course_notes_only_toggle_updates_course_home_scope_and_hints() {
        let mut app = test_app();
        let overview: types::PracticeOverviewResponse = serde_json::from_value(serde_json::json!({
            "due":{"vocab":0,"grammar":1,"objectives":0,"bySkill":{"GRAMMAR":1}},
            "totalVocab":0,"recent":[]
        })).unwrap();
        app.view = View::CourseHome {
            course: course("A"),
            due: DueCounts::from(&overview),
            menu_cursor: 0,
            notice: None,
            starting: false,
            course_notes_only: false,
        };
        assert!(matches!(
            app.map_key(KeyEvent::from(KeyCode::Char('o'))),
            Some(Action::ToggleCourseNotesScope)
        ));
        app.on_toggle_course_notes_scope();
        assert!(matches!(
            app.view,
            View::CourseHome {
                course_notes_only: true,
                ..
            }
        ));
        let mut terminal = Terminal::new(TestBackend::new(140, 30)).unwrap();
        terminal.draw(|frame| { let _ = app.draw(frame); }).unwrap();
        let text: String = terminal.backend().buffer().content().iter().map(|cell| cell.symbol()).collect();
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(text.contains("Scope: Course notes only"));
        assert!(text.contains("c notes refresher"));
        assert!(!text.contains("(1 due)"));
    }

    /// Render `app` into a `w`×`h` test backend; returns Ok if no panic.
    fn render_at(app: &mut App, w: u16, h: u16) {
        let backend = TestBackend::new(w, h);
        let mut terminal = Terminal::new(backend).expect("test terminal");
        terminal
            .draw(|frame| {
                let _ = app.draw(frame);
            })
            .expect("draw must not fail");
    }

    #[test]
    fn every_main_screen_renders_at_tiny_sizes_without_panicking() {
        // 40x15 (just above the floor), 40x10 (the floor), and 20x6 (below the
        // floor -> the "too small" notice). None may panic.
        for view in representative_views() {
            let mut app = test_app();
            app.view = view;
            render_at(&mut app, 40, 15);
            render_at(&mut app, 40, 10);
            render_at(&mut app, 20, 6);
            // And with each overlay open, at a tiny size.
            app.theme_picker = overlay::ThemePicker::opened();
            render_at(&mut app, 40, 12);
            app.theme_picker = overlay::ThemePicker::closed();
            app.help_open = true;
            render_at(&mut app, 40, 12);
        }
    }

    #[test]
    fn below_floor_shows_the_too_small_notice_only() {
        let mut app = test_app();
        app.view = View::courses(&[course_summary("c0")]);
        let backend = TestBackend::new(20, 6);
        let mut terminal = Terminal::new(backend).expect("test terminal");
        terminal
            .draw(|frame| {
                let _ = app.draw(frame);
            })
            .expect("draw");
        let buf = terminal.backend().buffer().clone();
        let rendered: String = buf.content().iter().map(|c| c.symbol()).collect();
        assert!(
            rendered.contains("too small") || rendered.contains("small"),
            "below the floor the notice must be shown",
        );
    }

    #[test]
    fn the_active_theme_actually_reaches_the_rendered_buffer() {
        use ratatui::style::Color;

        let bg_of = |app: &mut App| -> Color {
            let backend = TestBackend::new(60, 20);
            let mut terminal = Terminal::new(backend).expect("test terminal");
            terminal
                .draw(|frame| {
                    let _ = app.draw(frame);
                })
                .expect("draw");
            // The top-left cell's background is the themed window background.
            terminal.backend().buffer()[(0, 0)].bg
        };

        let mut app = test_app();
        app.view = View::courses(&[course_summary("c0")]);
        // Light (default) paints the aula paper background...
        assert_eq!(bg_of(&mut app), Color::Rgb(0xF5, 0xF4, 0xF0));

        // ...switching to dark repaints with the terminal background, proving the
        // theme is applied end-to-end (not merely stored).
        app.theme.mode = crate::theme::Mode::Dark;
        assert_eq!(bg_of(&mut app), Color::Rgb(0x12, 0x13, 0x10));
    }

    // --- P9: account management --------------------------------------------

    /// An app with two profiles (active = "home") around a recording factory, so
    /// a switch test can assert which profile the client was rebuilt for.
    fn two_profile_app() -> (App, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        let mut config = stub_config();
        // stub_config sets a single "default" profile; replace with home+work.
        config.profiles.clear();
        config.upsert_profile(
            "home",
            crate::config::Profile {
                server_url: "stub://home".into(),
                api_key: "sk_home".into(),
                name: Some("Home Learner".into()),
            },
        );
        config.upsert_profile(
            "work",
            crate::config::Profile {
                server_url: "stub://work".into(),
                api_key: "sk_work".into(),
                name: Some("Work Learner".into()),
            },
        );
        config.active = "home".into();
        let (factory, built) = recording_factory();
        let app = App::with_factory_at(config, factory, None).expect("two-profile app builds");
        (app, built)
    }

    #[test]
    fn switching_accounts_preserves_a_recording_that_could_not_be_saved() {
        let (mut app, _) = two_profile_app();
        app.view = View::courses(&[course_summary("c0")]);
        app.retained_class_recording = Some(b"unsaved audio".to_vec());
        app.on_toggle_accounts();
        app.on_down();
        app.on_switch_account();

        assert_eq!(app.config.active, "home");
        assert_eq!(app.retained_class_recording.as_deref(), Some(b"unsaved audio".as_slice()));
        assert!(matches!(app.view, View::Courses { .. }));
    }

    #[tokio::test]
    async fn switching_accounts_preserves_each_learners_uncertain_class_upload() {
        let (mut app, _) = two_profile_app();
        let sections = serde_json::json!([{
            "id": "speaking", "skill": "SPEAKING", "status": "READY",
            "episode": null, "questions": [], "writingPrompts": [],
            "prompts": [{ "id": "s0", "targetPhrase": "Hola", "translation": "Hello", "order": 0 }]
        }]);
        app.view = class_with_sections(sections.clone());
        let key = app.view.learning_key().unwrap();
        app.on_class_speaking_uploaded(app.request_gen, Arc::new(Err("home upload unknown".into())));
        app.on_toggle_accounts();
        app.on_down();
        app.on_switch_account();
        assert_eq!(app.config.active, "work");
        assert!(!app.practice_cache.contains_key(&key));

        app.view = class_with_sections(sections);
        app.on_class_speaking_uploaded(app.request_gen, Arc::new(Err("work upload unknown".into())));
        app.on_toggle_accounts();
        app.on_up();
        app.on_switch_account();
        assert_eq!(app.config.active, "home");
        let home = app.practice_cache.get(&key).expect("home's class is retained");
        assert!(home.has_uncertain_upload());
        assert!(matches!(home, View::Class { sections: Some(sections), .. }
            if matches!(&sections[0].progress, SectionProgress::Speaking { phase: SpeakingPhase::UnknownUpload { message }, .. } if message.contains("home upload unknown"))));

        app.on_toggle_accounts();
        app.on_down();
        app.on_switch_account();
        let work = app.practice_cache.get(&key).expect("work's class is retained");
        assert!(work.has_uncertain_upload());
        assert!(matches!(work, View::Class { sections: Some(sections), .. }
            if matches!(&sections[0].progress, SectionProgress::Speaking { phase: SpeakingPhase::UnknownUpload { message }, .. } if message.contains("work upload unknown"))));
    }

    #[tokio::test]
    async fn account_aliases_share_the_same_uncertain_upload_fence() {
        let (mut app, _) = two_profile_app();
        let mut home = app.config.profiles.get("home").unwrap().clone();
        home.server_url.push('/');
        app.config.upsert_profile("alias", home);
        app.view = class_with_sections(serde_json::json!([{
            "id": "speaking", "skill": "SPEAKING", "status": "READY",
            "episode": null, "questions": [], "writingPrompts": [],
            "prompts": [{ "id": "s0", "targetPhrase": "Hola", "translation": "Hello", "order": 0 }]
        }]));
        let key = app.view.learning_key().unwrap();
        app.on_class_speaking_uploaded(app.request_gen, Arc::new(Err("unknown upload".into())));
        app.on_toggle_accounts();
        app.on_up();
        app.on_switch_account();
        assert_eq!(app.config.active, "alias");
        assert!(app.practice_cache.get(&key).is_some_and(View::has_uncertain_upload));
    }

    #[test]
    fn switching_accounts_waits_for_an_upload_in_progress() {
        let (mut app, _) = two_profile_app();
        app.view = class_with_sections(serde_json::json!([{
            "id": "speaking", "skill": "SPEAKING", "status": "READY",
            "episode": null, "questions": [], "writingPrompts": [],
            "prompts": [{ "id": "s0", "targetPhrase": "Hola", "translation": "Hello", "order": 0 }]
        }]));
        if let Some(section) = app.current_section_mut()
            && let SectionProgress::Speaking { phase, .. } = &mut section.progress {
            *phase = SpeakingPhase::Uploading;
        }
        app.on_toggle_accounts();
        app.on_down();
        app.on_switch_account();
        assert_eq!(app.config.active, "home");
        assert!(app.view.has_upload_in_progress());
    }

    #[tokio::test]
    async fn switching_accounts_requires_reconciliation_for_a_pending_progress_save() {
        let (mut app, _) = two_profile_app();
        app.view = class_with_sections(serde_json::json!([{
            "id": "grammar", "skill": "GRAMMAR", "status": "READY",
            "episode": null, "prompts": [], "writingPrompts": [],
            "questions": [{ "id": "g0", "order": 0, "question": "?", "options": ["a", "b"] }]
        }]));
        let key = app.view.learning_key().unwrap();
        if let View::Class { progress, .. } = &mut app.view {
            progress.revision = 4;
            progress.in_flight = Some(12);
        }
        app.on_toggle_accounts();
        app.on_down();
        app.on_switch_account();
        app.on_toggle_accounts();
        app.on_up();
        app.on_switch_account();
        let View::Class { progress, .. } = app.practice_cache.get(&key).unwrap() else { panic!("saved class") };
        assert!(progress.dirty && progress.conflict);
        assert!(progress.in_flight.is_none());
        assert_eq!(progress.revision, 4);
        app.on_practice_progress_saved(key.clone(), 12, ok(serde_json::from_value(serde_json::json!({
            "saved": true, "progressRevision": 5
        })).unwrap()));
        let View::Class { progress, .. } = app.practice_cache.get(&key).unwrap() else { panic!("saved class") };
        assert_eq!(progress.revision, 4);
        assert!(progress.conflict);
    }

    #[tokio::test]
    async fn a_late_upload_receipt_after_switch_keeps_the_original_audio_and_fence() {
        let (mut app, _) = two_profile_app();
        app.view = class_with_sections(serde_json::json!([{
            "id": "speaking", "skill": "SPEAKING", "status": "READY",
            "episode": null, "questions": [], "writingPrompts": [],
            "prompts": [{ "id": "s0", "targetPhrase": "Hola", "translation": "Hello", "order": 0 }]
        }]));
        let key = app.view.learning_key().unwrap();
        let original_generation = app.request_gen;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recording.wav");
        std::fs::write(&path, b"audio").unwrap();
        if let View::Class { material_source, .. } = &mut app.view { *material_source = Some("a".repeat(64)); }
        let target = app.current_class_recording_binding().unwrap();
        let profile = app.config.active_profile().unwrap();
        let owner = (profile.server_url.trim_end_matches('/').to_string(), profile.api_key.clone());
        app.pending_class_audio.insert(original_generation, PendingClassAudio { path: path.clone(), owner, target, origin: app.view.clone() });
        if let Some(section) = app.current_section_mut()
            && let SectionProgress::Speaking { phase, .. } = &mut section.progress {
            *phase = SpeakingPhase::Uploading;
        }
        app.on_back();
        app.on_toggle_accounts();
        app.on_down();
        app.on_switch_account();
        app.on_class_speaking_uploaded(original_generation, ok(SpeakingUploadResponse {
            recording_id: "saved".into(), status: "PENDING".into(),
        }));
        assert_eq!(std::fs::read(&path).unwrap(), b"audio");
        assert!(!app.practice_cache.contains_key(&key));
        app.on_toggle_accounts();
        app.on_up();
        app.on_switch_account();
        let cached = app.practice_cache.get(&key).expect("original class is retained");
        assert!(matches!(cached, View::Class { sections: Some(sections), .. }
            if matches!(&sections[0].progress, SectionProgress::Speaking { phase: SpeakingPhase::UnknownUpload { message }, .. } if message.contains(&path.display().to_string()))));
    }

    #[tokio::test]
    async fn a_removed_prompt_preserves_its_recording_in_recovery() {
        let (mut app, _) = two_profile_app();
        app.view = class_with_sections(serde_json::json!([{
            "id": "speaking", "skill": "SPEAKING", "status": "READY",
            "episode": null, "questions": [], "writingPrompts": [],
            "prompts": [{ "id": "s0", "targetPhrase": "Hola", "translation": "Hello", "order": 0 }]
        }]));
        if let View::Class { material_source, .. } = &mut app.view { *material_source = Some("a".repeat(64)); }
        let target = app.current_class_recording_binding().unwrap();
        let profile = app.config.active_profile().unwrap();
        let owner = (profile.server_url.trim_end_matches('/').to_string(), profile.api_key.clone());
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recording.wav");
        std::fs::write(&path, b"audio").unwrap();
        if let Some(section) = app.current_section_mut()
            && let SectionProgress::Speaking { phase, .. } = &mut section.progress { *phase = SpeakingPhase::Uploading; }
        let mut origin = app.view.clone();
        origin.mark_abandoned_uploads_unknown(Some(&path));
        app.pending_class_audio.insert(app.request_gen, PendingClassAudio { path: path.clone(), owner, target, origin });
        if let Some(section) = app.current_section_mut()
            && let SectionProgress::Speaking { prompts, .. } = &mut section.progress { prompts.clear(); }
        app.on_class_speaking_uploaded(app.request_gen, ok(SpeakingUploadResponse {
            recording_id: "saved".into(), status: "PENDING".into(),
        }));
        assert_eq!(std::fs::read(&path).unwrap(), b"audio");
        assert!(matches!(&app.view, View::ClassPrelude { retained_work, .. }
            if retained_work.iter().any(|line| line.contains(&path.display().to_string()))));
        assert!(!app.view.has_upload_in_progress());
    }

    #[tokio::test]
    async fn a_receipt_for_another_owner_is_quarantined_without_exposing_its_path() {
        let (mut app, _) = two_profile_app();
        app.view = class_with_sections(serde_json::json!([{
            "id": "speaking", "skill": "SPEAKING", "status": "READY",
            "episode": null, "questions": [], "writingPrompts": [],
            "prompts": [{ "id": "s0", "targetPhrase": "Hola", "translation": "Hello", "order": 0 }]
        }]));
        if let View::Class { material_source, .. } = &mut app.view { *material_source = Some("a".repeat(64)); }
        let target = app.current_class_recording_binding().unwrap();
        let profile = app.config.active_profile().unwrap();
        let owner = (profile.server_url.trim_end_matches('/').to_string(), profile.api_key.clone());
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("recording.wav");
        std::fs::write(&path, b"audio").unwrap();
        if let Some(section) = app.current_section_mut()
            && let SectionProgress::Speaking { phase, .. } = &mut section.progress { *phase = SpeakingPhase::Uploading; }
        let mut origin = app.view.clone();
        origin.mark_abandoned_uploads_unknown(Some(&path));
        app.pending_class_audio.insert(app.request_gen, PendingClassAudio { path: path.clone(), owner: owner.clone(), target, origin });
        app.config.set_active("work").unwrap();
        app.on_class_speaking_uploaded(app.request_gen, ok(SpeakingUploadResponse {
            recording_id: "saved".into(), status: "PENDING".into(),
        }));
        assert_eq!(std::fs::read(&path).unwrap(), b"audio");
        assert!(matches!(&app.view, View::Error { message, .. } if !message.contains(&path.display().to_string())));
        assert!(app.account_practice_cache.get(&owner).unwrap().values().any(View::has_uncertain_upload));
    }

    #[test]
    fn a_opens_the_account_switcher_and_a_closes_it() {
        let mut app = test_app();
        app.view = View::courses(&[]);
        assert!(!app.accounts.open);

        // `A` (shift+a) opens it; lowercase `a` does NOT (no audio screen here).
        assert!(matches!(
            app.map_key(key(KeyCode::Char('A'))),
            Some(Action::ToggleAccounts)
        ));
        app.on_toggle_accounts();
        assert!(app.accounts.open);

        app.on_toggle_accounts();
        assert!(!app.accounts.open);
    }

    #[test]
    fn switcher_is_modal_and_swallows_screen_keys() {
        let (mut app, _) = two_profile_app();
        app.view = View::courses(&[course_summary("c0")]);
        app.on_toggle_accounts();

        // Enter switches; arrows move; a number key is swallowed (no Choose leaks).
        assert!(matches!(
            app.map_key(key(KeyCode::Enter)),
            Some(Action::SwitchAccount)
        ));
        assert!(matches!(app.map_key(key(KeyCode::Up)), Some(Action::Up)));
        assert!(app.map_key(key(KeyCode::Char('2'))).is_none());
        // Still on Courses; nothing navigated behind the overlay.
        assert!(matches!(app.view, View::Courses { .. }));
    }

    #[tokio::test]
    async fn switching_account_rebuilds_the_client_for_the_new_profile_and_reloads() {
        let (mut app, built) = two_profile_app();
        // The factory built the initial client for the active "home" profile.
        assert_eq!(*built.lock().unwrap(), vec!["stub://home".to_string()]);

        // Open the switcher; cursor starts on the active profile ("home", index 0
        // since BTreeMap orders home<work). Move to "work" and switch.
        app.on_toggle_accounts();
        app.on_down(); // -> work (index 1)
        let gen_before = app.request_gen;
        app.on_switch_account();

        // Active profile changed, overlay closed, gen bumped (reload dispatched).
        assert_eq!(app.config.active, "work");
        assert!(!app.accounts.open);
        assert!(app.request_gen > gen_before, "switch reloads (bumps gen)");
        // The client was rebuilt for the new profile's server.
        assert_eq!(
            *built.lock().unwrap(),
            vec!["stub://home".to_string(), "stub://work".to_string()],
            "the client is rebuilt for the switched-to profile",
        );
    }

    #[test]
    fn switching_to_the_already_active_profile_is_a_noop_switch() {
        let (mut app, built) = two_profile_app();
        app.on_toggle_accounts();
        // Cursor is on the active "home"; Enter should not rebuild or reload.
        let gen_before = app.request_gen;
        app.on_switch_account();
        assert_eq!(app.config.active, "home");
        assert_eq!(app.request_gen, gen_before, "no reload for a no-op switch");
        assert_eq!(
            built.lock().unwrap().len(),
            1,
            "no client rebuild for the active profile",
        );
    }

    /// A two-profile app whose factory FAILS to build a client for the profile
    /// at `fail_server`. The "home" profile (active, built at startup) succeeds.
    fn app_with_failing_factory_for(
        fail_server: &'static str,
    ) -> (App, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        let mut config = stub_config();
        config.profiles.clear();
        config.upsert_profile(
            "home",
            crate::config::Profile {
                server_url: "stub://home".into(),
                api_key: "sk_home".into(),
                name: Some("Home Learner".into()),
            },
        );
        config.upsert_profile(
            "work",
            crate::config::Profile {
                server_url: "stub://work".into(),
                api_key: "sk_work".into(),
                name: Some("Work Learner".into()),
            },
        );
        config.active = "home".into();

        let built = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = std::sync::Arc::clone(&built);
        let factory: ClientFactory = Arc::new(move |profile: &crate::config::Profile| {
            sink.lock().unwrap().push(profile.server_url.clone());
            if profile.server_url == fail_server {
                Err(color_eyre::eyre::eyre!(
                    "bad key for {}",
                    profile.server_url
                ))
            } else {
                Ok(Arc::new(StubApi) as Arc<dyn Api>)
            }
        });
        let app = App::with_factory_at(config, factory, None).expect("home profile builds");
        (app, built)
    }

    #[tokio::test]
    async fn switching_to_a_profile_with_an_unbuildable_client_changes_nothing() {
        // "work" cannot build a client. Switching to it must NOT set active, must
        // NOT dispatch a fetch (which would load home's data under work), and must
        // surface the error while leaving "home" active and its view intact.
        let (mut app, built) = app_with_failing_factory_for("stub://work");
        // Put the app in a recognizable home state (not Loading).
        app.view = View::courses(&[course_summary("home-course")]);
        let gen_before = app.request_gen;

        app.on_toggle_accounts();
        app.on_down(); // cursor -> "work" (the bad profile)
        app.on_switch_account();

        // The switch was rejected: active stays "home".
        assert_eq!(
            app.config.active, "home",
            "a failed client build must not change the active profile",
        );
        // No fetch was dispatched: the generation did not advance and the view is
        // NOT reset to Loading (so no old-account data loads under a new profile).
        assert_eq!(
            app.request_gen, gen_before,
            "no courses fetch is dispatched when the new client cannot be built",
        );
        match &app.view {
            View::Courses { courses, .. } => {
                assert_eq!(courses.len(), 1, "the home view is left intact");
            }
            other => panic!("expected the home Courses view to remain, got {other:?}"),
        }
        // The factory was asked to build "work" (and it failed); the live client
        // is still home's (built once at startup). Builds: home (startup), work (failed).
        assert_eq!(
            *built.lock().unwrap(),
            vec!["stub://home".to_string(), "stub://work".to_string()],
        );
        // The overlay is closed and an error is shown.
        assert!(!app.accounts.open);
    }

    #[tokio::test]
    async fn api_identity_contract_returns_the_learner_identity() {
        // Exercise the trait-object identity contract. The CLI uses the
        // inherent SottoClient method covered by the HTTP client tests.
        let api: Arc<dyn Api> = Arc::new(StubApi);
        let me = api.me().await.expect("stub me");
        assert_eq!(me.id, "u_stub");
        assert_eq!(me.name.as_deref(), Some("Stub Learner"));
    }

    #[test]
    fn opening_accounts_dismisses_the_other_modals() {
        let mut app = test_app();
        app.view = View::courses(&[]);
        app.on_toggle_help();
        assert!(app.help_open);
        app.on_toggle_accounts();
        assert!(app.accounts.open && !app.help_open);
        // Opening the theme picker dismisses accounts.
        app.on_toggle_theme_picker();
        assert!(app.theme_picker.open && !app.accounts.open);
    }

    fn course_summary(id: &str) -> types::CourseSummary {
        serde_json::from_value(serde_json::json!({
            "id": id, "nativeLang": "en", "targetLang": "es",
            "currentLevel": "A1", "startLevel": "A1", "placementSource": null,
            "activeClassId": null,
            "curriculum": { "title": format!("Course {id}") },
            "placement": null
        }))
        .expect("valid course summary")
    }

    /// One representative instance of each main screen for the render + keymap
    /// smoke tests.
    fn representative_views() -> Vec<View> {
        vec![
            View::Loading,
            View::Error {
                message: "boom".into(),
                retry: state::RetryKind::Courses,
            },
            View::courses(&[course_summary("c0")]),
            View::CourseHome {
                course: course("A"),
                due: DueCounts {
                recent: Vec::new(),
                    vocab: 3,
                    grammar: 1,
                    objectives: 0,
                    by_skill: Default::default(),
                    total_vocab: 20,
                },
                menu_cursor: 0,
                notice: None,
                starting: false,
                course_notes_only: false,
            },
            View::start_items(
                course("A"),
                state::ReviewKind::Vocab,
                "s".into(),
                vec![state::VocabItem {
                    id: "v".into(),
                    prompt: "casa".into(),
                    options: vec!["house".into(), "dog".into()],
                }],
            ),
            View::start_listening(
                course("A"),
                "s".into(),
                "ep".into(),
                vec![state::VocabItem {
                    id: "v".into(),
                    prompt: "q".into(),
                    options: vec!["a".into(), "b".into()],
                }],
            ),
            View::start_speaking(
                course("A"),
                "s".into(),
                vec![state::SpeakingPrompt {
                    recording_id: None,
                    reference_tts_url: None,
                    id: "p".into(),
                    target_phrase: "hola".into(),
                    translation: "hi".into(),
                }],
            ),
            class_with_sections(serde_json::json!([
                { "id": "sec", "skill": "GRAMMAR", "status": "READY", "episode": null,
                  "prompts": [], "writingPrompts": [],
                  "questions": [{ "id": "q", "order": 0, "question": "?", "options": ["a","b"], "passageRef": null, "passageText": null }] }
            ])),
            exam_app_with_section("LISTENING").view,
            View::placement_lang(),
            View::placement_review(
                "en".into(),
                "es".into(),
                vec![state::PlacementQuestion {
                    id: "pq".into(),
                    prompt: "?".into(),
                    options: vec!["a".into(), "b".into()],
                }],
            ),
            View::Memory {
                course: course("A"),
                items: Some(vec![]),
                scroll: 0,
            },
            View::Settings { config: None },
        ]
    }
