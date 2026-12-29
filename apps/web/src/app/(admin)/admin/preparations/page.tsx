import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireAdmin } from '@/lib/auth-guards';
import { CopyButton } from '@/components/admin/CopyButton';
import {
  listAdminPreparationFailures,
  type AdminPreparationFailureRecord,
} from '@/lib/admin/preparation-failures';
import type {
  FormattedReviewDiagnostic,
  FormattedStageDiagnostic,
} from '@/lib/admin/preparation-failure-format';
import adminStyles from '@/app/(admin)/adminTheme.styles';
import styles from './page.module.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Preparation failures · Sotto admin' };

interface PageProps {
  searchParams: Promise<{
    courseId?: string;
  }>;
}

function formatTokenCount(value: number | null): string {
  return value === null ? 'unknown' : value.toLocaleString('en-US');
}

function renderReview(review: FormattedReviewDiagnostic, key: string) {
  if (review.reviewType === 'blind_section') {
    const rejectedQuestions = (review.blindQuestions ?? []).filter((question) => question.rejected);
    const displayed = rejectedQuestions.length ? rejectedQuestions : (review.blindQuestions ?? []);
    return (
      <div key={key} className={styles.stageBlock}>
        <h4 className={styles.stageTitle}>
          Blind solver review ({review.kind})
          {review.candidateOmitted ? ' · candidate omitted (size limit)' : ''}
        </h4>
        {review.sectionIssues && review.sectionIssues.length > 0 && (
          <p className={styles.summaryText}>Section issues: {review.sectionIssues.join(', ')}</p>
        )}
        {review.passageFeedback && review.passageFeedback.length > 0 && (
          <ul className={styles.findingList}>
            {review.passageFeedback.map((entry, idx) => (
              <li key={idx}>
                <strong>Passage:</strong>{' '}
                <span className={styles.quote}>&ldquo;{entry.quote}&rdquo;</span> {entry.reason}
              </li>
            ))}
          </ul>
        )}
        {displayed.map((question) => (
          <div key={question.index} className={styles.itemCard}>
            <div className={styles.itemHeader}>
              <span>Question #{question.index + 1}</span>
              <span>{question.issues.join(', ') || 'rejected'}</span>
            </div>
            {question.question && <p className={styles.summaryText}>{question.question}</p>}
            {question.options && (
              <ol className={styles.optionList}>
                {question.options.map((option, idx) => {
                  const isKey = question.keyedIndex === idx;
                  const isVerifier = question.verifierSelectedIndices.includes(idx);
                  return (
                    <li key={idx}>
                      {option}
                      {isKey && <span className={styles.optionMeta}>[generator key]</span>}
                      {isVerifier && <span className={styles.optionMeta}>[verifier pick]</span>}
                    </li>
                  );
                })}
              </ol>
            )}
            <div className={styles.recordMeta}>
              <span>
                Generator key:{' '}
                {question.keyedIndex !== null
                  ? `#${question.keyedIndex + 1}${question.keyedOption ? ` (${question.keyedOption})` : ''}`
                  : 'unavailable'}
              </span>
              <span>
                Verifier selected:{' '}
                {question.verifierSelectedIndices.length
                  ? question.verifierSelectedIndices
                      .map((idx, pos) => {
                        const text = question.verifierSelectedOptions?.[pos];
                        return `#${idx + 1}${text ? ` (${text})` : ''}`;
                      })
                      .join(', ')
                  : 'none'}
              </span>
            </div>
            {question.explanation && (
              <p className={styles.recordMeta}>Explanation: {question.explanation}</p>
            )}
          </div>
        ))}
      </div>
    );
  }

  const items = review.teachingItems ?? [];
  const rejectedItems = items.filter((item) => !item.acceptable || item.issues.length > 0);
  const displayed = rejectedItems.length ? rejectedItems : items;
  return (
    <div key={key} className={styles.stageBlock}>
      <h4 className={styles.stageTitle}>
        Teaching review ({review.kind}
        {review.exerciseMode ? ` · ${review.exerciseMode}` : ''})
        {review.candidateOmitted ? ' · candidate omitted (size limit)' : ''}
      </h4>
      {displayed.map((item) => (
        <div key={item.index} className={styles.itemCard}>
          <div className={styles.itemHeader}>
            <span>{item.addressLabel ?? `Item #${item.index + 1}`}</span>
            <span>{item.issues.join(', ') || (item.acceptable ? 'accepted' : 'rejected')}</span>
          </div>
          {item.summary.title && <p className={styles.summaryText}>{item.summary.title}</p>}
          {item.summary.question && <p className={styles.summaryText}>{item.summary.question}</p>}
          {item.summary.task && <p className={styles.summaryText}>{item.summary.task}</p>}
          {item.summary.targetPhrase && (
            <p className={styles.summaryText}>
              {item.summary.targetPhrase}
              {item.summary.translation ? `: ${item.summary.translation}` : ''}
            </p>
          )}
          {item.summary.options && (
            <ol className={styles.optionList}>
              {item.summary.options.map((option, idx) => (
                <li key={idx}>
                  {option}
                  {item.summary.correctIndex === idx && (
                    <span className={styles.optionMeta}>[generator key]</span>
                  )}
                </li>
              ))}
            </ol>
          )}
          {item.summary.explanation && (
            <p className={styles.recordMeta}>Explanation: {item.summary.explanation}</p>
          )}
          {item.summary.preview && <p className={styles.recordMeta}>{item.summary.preview}</p>}
          {item.findings.length > 0 ? (
            <ul className={styles.findingList}>
              {item.findings.map((finding, idx) => (
                <li key={idx}>
                  <strong>[{finding.issue}]</strong>{' '}
                  {finding.fieldPath.length > 0 ? `${finding.fieldPath.join('.')}: ` : ''}
                  {finding.defect} ({finding.rule})
                  {finding.quote && (
                    <span className={styles.quote}> &ldquo;{finding.quote}&rdquo;</span>
                  )}
                  {finding.correction && <span> Correction: {finding.correction}</span>}
                  {finding.counterexample && <span> Counterexample: {finding.counterexample}</span>}
                </li>
              ))}
            </ul>
          ) : (
            item.feedback.length > 0 && (
              <ul className={styles.findingList}>
                {item.feedback.map((line, idx) => (
                  <li key={idx}>{line}</li>
                ))}
              </ul>
            )
          )}
        </div>
      ))}
    </div>
  );
}

function renderStageDiagnostic(stage: FormattedStageDiagnostic, key: string) {
  return (
    <div key={key} className={styles.stageBlock}>
      {stage.stage && (
        <h3 className={styles.stageTitle}>
          Stage: {stage.stage} ({stage.category})
        </h3>
      )}
      {stage.subscriptionPause && (
        <p className={styles.recordMeta}>
          Subscription pause: {stage.subscriptionPause.reason}
          {stage.subscriptionPause.resetAt
            ? ` · resets ${new Date(stage.subscriptionPause.resetAt).toLocaleString('en-US')}`
            : ''}
        </p>
      )}
      {stage.reviews.map((review, idx) => renderReview(review, `${key}-review-${idx}`))}
      {stage.protocolEvidence.length > 0 && (
        <div className={styles.stageBlock}>
          <h4 className={styles.stageTitle}>Reviewer protocol failures</h4>
          <ul className={styles.findingList}>
            {stage.protocolEvidence.map((entry, idx) => (
              <li key={idx}>
                {entry.kind} / {entry.role}: {entry.reason} ({entry.pathCodes.join(', ')})
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function renderRecord(record: AdminPreparationFailureRecord) {
  const diagnosticJson = JSON.stringify(
    {
      operationId: record.operationId,
      courseId: record.courseId,
      course: record.courseLabel,
      level: record.level,
      model: `${record.aiProvider}:${record.aiModel}`,
      reviewMode: record.reviewMode,
      reviewEffort: record.reviewEffort,
      status: record.status,
      updatedAt: record.updatedAt,
      canResume: record.canResume,
      usage: record.usage,
      diagnostics: record.diagnostics,
    },
    null,
    2
  );

  return (
    <article key={record.operationId} className={styles.record}>
      <div className={styles.recordHeader}>
        <div>
          <h2 className={styles.recordTitle}>
            {record.courseLabel} · {record.level} ({record.learnerLabel})
          </h2>
          <div className={styles.recordMeta}>
            <span>
              Model: {record.aiProvider} ({record.aiModel})
            </span>
            <span>
              Review: {record.reviewMode}
              {record.reviewEffort ? ` (${record.reviewEffort} effort)` : ''}
            </span>
            <span>
              Calls: {record.usage.loggedCalls} (in {formatTokenCount(record.usage.inputTokens)} /
              out {formatTokenCount(record.usage.outputTokens)} tokens)
            </span>
            <span>Updated: {new Date(record.updatedAt).toLocaleString('en-US')}</span>
          </div>
        </div>
        <div className={styles.badges}>
          <span className={`${styles.badge} ${styles.badgeRejected}`}>
            {record.diagnostics?.category ?? record.failure ?? record.status}
          </span>
          {record.canResume && (
            <span className={`${styles.badge} ${styles.badgeResumable}`}>resumable</span>
          )}
        </div>
      </div>

      {record.failureReason && <p className={styles.summaryText}>{record.failureReason}</p>}
      {record.diagnosticError && (
        <p className={styles.recordMeta}>Diagnostic read notice: {record.diagnosticError}</p>
      )}

      {record.diagnostics &&
        (record.diagnostics.stages.length > 0
          ? record.diagnostics.stages.map((stage, idx) =>
              renderStageDiagnostic(stage, `${record.operationId}-stage-${idx}`)
            )
          : renderStageDiagnostic(record.diagnostics.primary, `${record.operationId}-primary`))}

      <details className={styles.detailsBlock}>
        <summary className={styles.detailsSummary}>Raw diagnostic JSON</summary>
        <div className={styles.rawToolbar}>
          <CopyButton text={diagnosticJson} />
        </div>
        <pre className={styles.rawJson}>{diagnosticJson}</pre>
      </details>
    </article>
  );
}

export default async function AdminPreparationFailuresPage({ searchParams }: PageProps) {
  if (!(await requireAdmin())) redirect('/dashboard');
  const params = await searchParams;
  const courseId = params.courseId?.trim() || undefined;
  const failures = await listAdminPreparationFailures({ courseId, limit: 25 });

  return (
    <div className={styles.root}>
      <div className={adminStyles.adminHead}>
        <div>
          <h1>Preparation failures</h1>
          <div className={adminStyles.ahSub}>
            Latest failed or unresolved class preparation per course, with stored verifier findings
          </div>
        </div>
      </div>

      <form className={styles.filterForm} action="/admin/preparations" method="get">
        <input
          type="text"
          name="courseId"
          placeholder="Filter by course ID..."
          defaultValue={courseId ?? ''}
          className={styles.filterInput}
          aria-label="Filter preparation failures by course ID"
        />
        <button type="submit" className={styles.filterButton}>
          Filter
        </button>
        {courseId && (
          <Link href="/admin/preparations" className={styles.clearLink}>
            Clear filter
          </Link>
        )}
      </form>

      {failures.length === 0 ? (
        <div className={styles.emptyState}>
          No failed or unresolved class preparations are currently stored.
        </div>
      ) : (
        <div className={styles.list}>{failures.map(renderRecord)}</div>
      )}
    </div>
  );
}
