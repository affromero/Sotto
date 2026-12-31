'use client';

import { useRouter } from 'next/navigation';
import { createContext, useContext, useState, useTransition, type ReactNode } from 'react';
import type { VocabularySupport } from '@sotto/shared';
import { recommendedVocabularyMode } from '@/lib/vocabulary/study-state';
import { VocabularySupportSettings } from '../VocabularySupportSettings';
import { useStudyAdmission, vocabularyHref } from './useStudyAdmission';
import styles from './QuickReview.module.css';

interface CoursePreferences {
  courseId: string;
  profileId: string;
  support: VocabularySupport | null;
}

const ReviewContext = createContext<
  (CoursePreferences & { onSaved: (support: VocabularySupport | null) => void }) | null
>(null);

export function CourseReviewProvider({
  children,
  courseId,
  profileId,
  support: initial,
}: CoursePreferences & { children: ReactNode }) {
  const [support, onSaved] = useState(initial);
  return (
    <ReviewContext value={{ courseId, profileId, support, onSaved }}>{children}</ReviewContext>
  );
}

function useCourseReview() {
  const course = useContext(ReviewContext);
  if (!course) throw new Error('Course review requires a course.');
  return course;
}

export function CourseReviewSettings() {
  const { courseId, profileId, support, onSaved } = useCourseReview();
  return (
    <VocabularySupportSettings
      courseId={courseId}
      profileId={profileId}
      current={support}
      onSaved={onSaved}
    />
  );
}

export function QuickReview({ due }: { due: number }) {
  const { courseId, profileId, support } = useCourseReview();
  const router = useRouter();
  const [navigating, navigate] = useTransition();
  const { begin, busy, error } = useStudyAdmission({ courseId, profileId }, (session) => {
    navigate(() => router.push(vocabularyHref(courseId, session.sessionId)));
  });
  const opening = busy || navigating;
  const size = Math.min(due, 8);

  return (
    <div className={styles.root}>
      <button
        type="button"
        className={styles.review}
        disabled={opening}
        onClick={() => void begin({ mode: recommendedVocabularyMode(support), focus: 'DUE' })}
      >
        {opening ? 'Opening…' : error ? 'Try again' : 'Review'}
        {!opening && !error && (
          <span>
            {' '}
            {size} {size === 1 ? 'word' : 'words'}
          </span>
        )}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
