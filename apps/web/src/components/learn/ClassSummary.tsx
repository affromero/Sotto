'use client';

/**
 * ClassSummary renders the end-of-class wrap-up from the design bundle
 * (`class-summary.jsx`), driven by the authoritative `/submit` result.
 *
 * Adaptation: the design's hardcoded "tomorrow's thread" + vocab-graph stats
 * are replaced with our real submission data (overall score, sections passed)
 * and a next-step card. Failed classes can regenerate the missed sections.
 */

import { useRouter } from 'next/navigation';
import { ClassGlyph } from './ClassGlyph';
import { CefrDisclaimer } from './CefrDisclaimer';
import { ScoreDial } from './ClassWidgets';
import {
  skillLabel,
  type ClassFeedbackNote,
  type ClassSection,
  type ClassSpeakingAlignmentToken,
  type ClassSubmitResult,
  type ClassVocabularyItem,
} from './classTypes';
import styles from './ClassSummary.module.css';

interface ClassSummaryProps {
  lesson: { title: string; level: string; objective: string };
  order: number;
  courseNotesOnly?: boolean;
  result: ClassSubmitResult;
  sections: ClassSection[];
  vocabulary: ClassVocabularyItem[];
  feedbackNotes?: ClassFeedbackNote[];
  regenerating: boolean;
  onRetryFailed: () => void;
}

export function ClassSummary({
  lesson,
  order,
  courseNotesOnly = false,
  result,
  sections,
  vocabulary,
  feedbackNotes = [],
  regenerating,
  onRetryFailed,
}: ClassSummaryProps) {
  const router = useRouter();
  const overall = Math.round(result.overallScore * 100);
  const passed = result.passed;

  return (
    <div className={styles.root}>
      <div className={styles.segEnter}>
        <div className={styles.eyebrow}>
          <span className={styles.eyebrowIdx}>★ ·</span> Class complete
        </div>
        <h1 className={styles.title}>
          {passed ? (
            <>
              An hour, <em>well spent</em>.
            </>
          ) : (
            <>
              Close: <em>one more pass</em>.
            </>
          )}
        </h1>
        <p className={styles.modLede}>
          You moved through the class skills of &ldquo;{lesson.title}.&rdquo; Here&rsquo;s what held
          and what needs another pass.
        </p>

        <div className={styles.wrapHero}>
          <div className={styles.wrapTop}>
            <div className={styles.wrapLesson}>
              {lesson.level} · {courseNotesOnly ? 'Course notes refresher' : `Class ${order}`}
              <span>{lesson.title}</span>
            </div>
            <div className={styles.wrapTime}>
              <ClassGlyph name="clock" size={14} /> {overall}% overall
            </div>
          </div>

          <div className={styles.wrapScores}>
            {result.sections.map((s) => (
              <div className={styles.ws} key={s.id}>
                <ScoreDial value={Math.round(s.score * 100)} size={66} />
                <div className={styles.wsName}>{skillLabel(s.skill)}</div>
              </div>
            ))}
          </div>

          <div className={`${styles.wrapUnlock} ${passed ? '' : styles.wrapUnlockPending}`}>
            <ClassGlyph name={passed ? 'gate' : 'spark'} size={18} />
            <div className={styles.wuText}>
              {passed ? (
                courseNotesOnly ? (
                  <>Course notes refresher complete. Your curriculum progress stays unchanged.</>
                ) : (
                  <>
                    Your <b>{lesson.level} gate</b> cleared. The next class is ready when you are.
                  </>
                )
              ) : (
                <>
                  {result.passedSections} of {result.totalSections} sections cleared. Retry the
                  missed ones to open the <b>{lesson.level} gate</b>.
                </>
              )}
            </div>
          </div>

          <div className={styles.wrapGrid}>
            <div className={styles.wrapStat}>
              <div className={styles.wstLabel}>
                <ClassGlyph name="check" size={13} /> Sections
              </div>
              <div className={styles.wstVal}>
                {result.passedSections} / {result.totalSections}
              </div>
              <div className={styles.wstSub}>cleared this attempt</div>
            </div>
            <div className={styles.wrapStat}>
              <div className={styles.wstLabel}>
                <ClassGlyph name="graph" size={13} /> Overall
              </div>
              <div className={styles.wstVal}>{overall}%</div>
              <div className={styles.wstSub}>across required skills</div>
            </div>
          </div>
        </div>

        <FeedbackClinic
          result={result}
          sections={sections}
          vocabulary={vocabulary}
          feedbackNotes={feedbackNotes}
          practiceFeedback={result.source === 'ASSESSMENT'}
        />

        <CefrDisclaimer variant="compact" />

        <div className={styles.cactions}>
          {passed ? (
            <>
              <span className={styles.grow} />
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                onClick={() => router.push('/learn')}
              >
                Back to courses <ClassGlyph name="arrow" size={16} />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnBare}`}
                onClick={() => router.push('/learn')}
              >
                <ClassGlyph name="back" size={15} /> Courses
              </button>
              <span className={styles.grow} />
              {result.source === 'ASSESSMENT' ? (
                <p>Your result is saved. Assessment retry is not available yet.</p>
              ) : (
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  onClick={onRetryFailed}
                  disabled={regenerating}
                  aria-disabled={regenerating}
                >
                  {regenerating ? 'Preparing…' : 'Retry the missed sections'}{' '}
                  <ClassGlyph name="retry" size={15} />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export type ClassQuizCompletion = { sectionId: string; complete: boolean; passed: boolean };

export function ActiveClassFeedback({
  section,
  notes,
  vocabulary,
  completion,
  score,
  retrying,
  onRetrySection,
}: {
  section?: ClassSection;
  notes: ClassFeedbackNote[];
  vocabulary: ClassVocabularyItem[];
  completion: ClassQuizCompletion | null;
  score: number;
  retrying: boolean;
  onRetrySection: () => void;
}) {
  if (!section) return null;
  const liveSection =
    completion?.sectionId === section.id
      ? { id: section.id, skill: section.skill, score: score / 100, ...completion }
      : null;
  const feedbackNotes = [
    ...new Map(
      notes
        .filter((note) => note.skill === section.skill)
        .map((note) => [JSON.stringify([note.title, note.body, note.tone, note.score]), note])
    ).values(),
  ];
  const hasLiveFeedback =
    Boolean(liveSection?.complete) ||
    feedbackNotes.length > 0 ||
    section.prompts.some((prompt) => prompt.latestRecording?.status === 'SCORED') ||
    section.writingPrompts.some((prompt) => prompt.response);
  if (!hasLiveFeedback) return null;

  return (
    <FeedbackClinic
      result={null}
      sections={[section]}
      vocabulary={vocabulary}
      feedbackNotes={feedbackNotes}
      liveSection={liveSection}
      retrying={retrying}
      onRetrySection={onRetrySection}
      returnHref="#class-active-stage"
      returnLabel={`Back to ${skillLabel(section.skill)}`}
    />
  );
}

export function FeedbackClinic({
  result,
  sections,
  vocabulary,
  feedbackNotes = [],
  returnHref,
  returnLabel = 'Back to class',
  liveSection,
  onRetrySection,
  retrying = false,
  practiceFeedback = false,
}: {
  result?: ClassSubmitResult | null;
  sections: ClassSection[];
  vocabulary: ClassVocabularyItem[];
  feedbackNotes?: ClassFeedbackNote[];
  returnHref?: string;
  returnLabel?: string;
  liveSection?: {
    id: string;
    skill: string;
    score: number;
    complete: boolean;
    passed: boolean;
  } | null;
  onRetrySection?: () => void;
  retrying?: boolean;
  practiceFeedback?: boolean;
}) {
  const weakSections = (result?.sections ?? (liveSection?.complete ? [liveSection] : []))
    .filter((section) => !section.passed || section.score < 0.82)
    .sort((a, b) => a.score - b.score)
    .slice(0, 3);
  const speakingFeedback = sections
    .flatMap((section) => section.prompts)
    .filter((prompt) => prompt.latestRecording?.status === 'SCORED')
    .slice(0, 3);
  const writingFeedback = sections
    .flatMap((section) => section.writingPrompts)
    .filter((prompt) => prompt.response)
    .slice(0, 2);

  return (
    <section className={styles.clinic} id="feedback-clinic" aria-labelledby="feedback-clinic-title">
      <div className={styles.clinicHead}>
        <div>
          <div className={styles.eyebrow}>
            <span className={styles.eyebrowIdx}>◎ ·</span> Coach&apos;s review
          </div>
          <h2 className={styles.clinicTitle} id="feedback-clinic-title">
            Feedback Clinic
          </h2>
        </div>
        {returnHref && (
          <a className={styles.clinicReturn} href={returnHref}>
            <ClassGlyph name="back" size={15} /> {returnLabel}
          </a>
        )}
      </div>

      <div className={styles.clinicGrid}>
        {feedbackNotes.length > 0 && (
          <article className={styles.clinicCard}>
            <h3>{practiceFeedback ? 'Practice notes' : 'Live notes'}</h3>
            <div className={styles.feedbackNoteList}>
              {[...feedbackNotes]
                .sort((left, right) => Number(left.tone === 'good') - Number(right.tone === 'good'))
                .slice(0, 5)
                .map((note) => (
                  <div
                    className={`${styles.feedbackNote} ${
                      note.tone === 'good' ? styles.feedbackNoteGood : styles.feedbackNoteReview
                    }`}
                    key={note.id}
                  >
                    <div className={styles.speechLine}>
                      <span>{note.title}</span>
                      {typeof note.score === 'number' && <b>{formatPercent(note.score)}</b>}
                    </div>
                    <p className={styles.clinicText}>{note.body}</p>
                    <a className={styles.returnLink} href={note.returnHref}>
                      Return to current exercise
                    </a>
                  </div>
                ))}
            </div>
          </article>
        )}

        <article className={styles.clinicCard}>
          <h3>Targeted drills</h3>
          {weakSections.length > 0 ? (
            <div className={styles.drillList}>
              {weakSections.map((section) => (
                <div key={section.id} className={styles.drillRow}>
                  <span>{skillLabel(section.skill)}</span>
                  <b>{formatPercent(section.score, !section.passed)}</b>
                </div>
              ))}
            </div>
          ) : (
            <p className={styles.clinicText}>
              {result
                ? 'No sections need extra practice.'
                : liveSection?.complete
                  ? 'The current activity cleared its gate.'
                  : 'Finish the current activity to see its score and next steps.'}
            </p>
          )}
          {liveSection?.complete && !liveSection.passed && onRetrySection && (
            <button
              type="button"
              className={`${styles.btn} ${styles.btnBare}`}
              disabled={retrying}
              aria-busy={retrying}
              onClick={onRetrySection}
            >
              {retrying ? 'Preparing new questions...' : 'Practise with new questions'}
            </button>
          )}
        </article>

        <article className={styles.clinicCard}>
          <h3>{practiceFeedback ? 'Pronunciation practice' : 'Pronunciation'}</h3>
          {speakingFeedback.length > 0 ? (
            <div className={styles.speechList}>
              {speakingFeedback.map((prompt) => {
                const recording = prompt.latestRecording;
                const focus =
                  recording?.phonemeScores?.filter((token) => token.op !== 'match').slice(0, 3) ??
                  [];
                return (
                  <div className={styles.speechItem} key={prompt.id}>
                    <div className={styles.speechLine}>
                      <span>{prompt.targetPhrase}</span>
                      <b>{formatPercent(recording?.overallScore ?? 0)}</b>
                    </div>
                    {recording?.transcript && (
                      <p className={styles.transcript}>&ldquo;{recording.transcript}&rdquo;</p>
                    )}
                    {recording?.rubricScores && (
                      <div className={styles.axisRow}>
                        {(['accuracy', 'fluency', 'completeness'] as const).map((axis) => (
                          <span key={axis}>
                            {axis}: {formatPercent(recording.rubricScores?.[axis] ?? 0)}
                          </span>
                        ))}
                      </div>
                    )}
                    {focus.length > 0 && (
                      <div className={styles.soundFocus}>
                        {focus.map((token, index) => (
                          <span key={`${prompt.id}-${index}`}>{formatFocusToken(token)}</span>
                        ))}
                      </div>
                    )}
                    {recording?.feedback && (
                      <p className={styles.clinicText}>{recording.feedback}</p>
                    )}
                    {returnHref && (
                      <a className={styles.returnLink} href={returnHref}>
                        Return to current exercise
                      </a>
                    )}
                    {prompt.referenceTtsUrl && (
                      <audio
                        className={styles.referenceAudio}
                        src={prompt.referenceTtsUrl}
                        controls
                        preload="none"
                        aria-label={`Reference pronunciation for ${prompt.targetPhrase}`}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className={styles.clinicText}>
              Record speaking prompts to unlock voice-based feedback.
            </p>
          )}
        </article>

        <article className={styles.clinicCard}>
          <h3>Vocabulary</h3>
          {vocabulary.length > 0 ? (
            <>
              <div className={styles.vocabChips}>
                {vocabulary.slice(0, 10).map((item) => (
                  <span className={styles.vocabChip} key={item.lemma}>
                    <b>{item.lemma}</b>
                    <small>{item.gloss}</small>
                  </span>
                ))}
              </div>
              <p className={styles.clinicText}>
                These are queued into the learner vocabulary flow after the class.
              </p>
            </>
          ) : (
            <p className={styles.clinicText}>No lesson vocabulary was attached to this class.</p>
          )}
        </article>

        <article className={styles.clinicCard}>
          <h3>{practiceFeedback ? 'Writing practice' : 'Writing'}</h3>
          {writingFeedback.length > 0 ? (
            <div className={styles.writingList}>
              {writingFeedback.map((prompt) => (
                <div className={styles.writingItem} key={prompt.id}>
                  <div className={styles.speechLine}>
                    <span>{prompt.task}</span>
                    <b>{formatPercent(prompt.response?.overallScore ?? 0)}</b>
                  </div>
                  {prompt.response?.feedback && (
                    <p className={styles.clinicText}>{prompt.response.feedback}</p>
                  )}
                  {returnHref && (
                    <a className={styles.returnLink} href={returnHref}>
                      Return to current exercise
                    </a>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className={styles.clinicText}>
              Complete writing prompts to receive correction feedback.
            </p>
          )}
        </article>
      </div>
    </section>
  );
}

function formatPercent(value: number, belowGate = false): string {
  return `${belowGate ? Math.floor(value * 1000) / 10 : Math.round(value * 100)}%`;
}

function formatFocusToken(token: ClassSpeakingAlignmentToken): string {
  if (token.expected && token.actual) return `${token.expected} -> ${token.actual}`;
  return token.expected ?? token.actual ?? 'sound';
}
