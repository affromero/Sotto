'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, ListOrdered } from 'lucide-react';
import type { PlanKind, PracticePlan as Plan } from '@/lib/practice/plan/steps';
import styles from './PracticePlan.module.css';

interface PracticePlanProps {
  courseId: string;
  start: (kind: PlanKind) => void;
}

const purposes = {
  READING: 'Follow a short passage.',
  LISTENING: 'Listen for the main idea.',
  WRITING: 'Put an idea into your own words.',
  SPEAKING: 'Work on pronunciation.',
  GRAMMAR: 'Check a pattern in context.',
  VOCAB: 'Recall words from memory.',
};

function Suggestions({ courseId, start }: PracticePlanProps) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [failed, setFailed] = useState(false);
  const [length, setLength] = useState(2);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const response = await fetch(`/api/v1/courses/${courseId}/practice?view=plan`, { signal });
        if (!response.ok) throw new Error('Plan unavailable');
        const next: Plan = await response.json();
        if (!signal.aborted) setPlan(next);
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    })();
    return () => controller.abort();
  }, [courseId]);

  if (failed) return <p role="alert">Couldn’t load your plan. Reopen it to try again.</p>;
  if (!plan) return <p role="status">Checking recent practice…</p>;

  return (
    <div className={styles.body}>
      {plan.days ? (
        <div>
          <p>
            Your last {plan.days === 1 ? 'active day' : `${plan.days} active days`} of single-skill
            practice
          </p>
          <dl className={styles.balance}>
            <div>
              <dt>Comprehension</dt>
              <dd>{plan.input}</dd>
            </div>
            <div>
              <dt>Expression</dt>
              <dd>{plan.output}</dd>
            </div>
            <div>
              <dt>Language form</dt>
              <dd>{plan.focus}</dd>
            </div>
          </dl>
        </div>
      ) : (
        <p>Finish a single-skill practice to see your recent activity here.</p>
      )}
      <p>Start with reviews, then try a less familiar skill.</p>
      <div className={styles.length} role="group" aria-label="Plan length">
        <span>Activities</span>
        {plan.steps.map(({ kind }, index) => (
          <button
            key={kind}
            type="button"
            aria-label={index === 0 ? '1 activity' : `${index + 1} activities`}
            aria-pressed={length === index + 1}
            onClick={() => setLength(index + 1)}
          >
            {index + 1}
          </button>
        ))}
      </div>
      <ol className={styles.steps} aria-label="Suggested activities">
        {plan.steps.slice(0, length).map(({ kind, due }) => (
          <li key={kind}>
            <button type="button" onClick={() => start(kind)}>
              {kind === 'VOCAB' ? 'Open vocabulary' : `Start ${kind.toLowerCase()}`}
            </button>
            <span>
              {due ? `${due} suggested ${due === 1 ? 'review' : 'reviews'}` : purposes[kind]}
            </span>
          </li>
        ))}
      </ol>
      {plan.passage && (
        <details className={styles.passage}>
          <summary>
            Read a familiar passage aloud
            <ChevronDown size={18} aria-hidden="true" />
          </summary>
          <p>
            If the words feel easy, read the passage twice. Try to pause less the second time. This
            is ungraded.
          </p>
          <blockquote lang={plan.targetLang} dir="auto">
            {plan.passage}
          </blockquote>
        </details>
      )}
    </div>
  );
}

export function PracticePlan(props: PracticePlanProps) {
  const [open, setOpen] = useState(false);
  return (
    <details className={styles.plan} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <ListOrdered size={20} aria-hidden="true" />
        Plan a short practice
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      {open && <Suggestions key={props.courseId} {...props} />}
    </details>
  );
}
