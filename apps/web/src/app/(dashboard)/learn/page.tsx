import Image from 'next/image';
import Link from 'next/link';
import {
  ArrowRight,
  ChevronRight,
  AudioLines,
  BookOpen,
  ChevronDown,
  ClipboardCheck,
  Map as MapIcon,
  Plus,
} from 'lucide-react';
import { auth } from '@/lib/auth';
import { cefrRank } from '@/lib/cefr-levels';
import { prisma } from '@/lib/prisma';
import { dueVocabularyWhere, studyWordFilter } from '@/lib/learning/vocabulary/study-queue';
import { ActivityHeatmap } from '@/components/learn/activity/ActivityHeatmap';
import { getActivityData } from '@/lib/activity/heatmap';
import { readPracticeSeries } from '@/lib/practice/series';
import { classTitle, CourseClassHistory } from '@/components/learn/CourseClassHistory';
import { StartNextClass } from '@/components/learn/StartNextClass';
import { SourcedClassEntry } from '@/components/learn/SourcedClassEntry';
import { CefrDisclaimer } from '@/components/learn/CefrDisclaimer';
import { PedagogySelector } from '@/components/learn/PedagogySelector';
import { CourseNotesPanel } from '@/components/learn/CourseNotesPanel';
import {
  CourseReviewProvider,
  CourseReviewSettings,
  QuickReview,
} from '@/components/learn/vocabulary/study/QuickReview';
import { LANG_LABELS, langLabel } from '@/lib/languages';
import styles from './page.module.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Learn' };

const LEVEL_LABELS: Record<string, string> = {
  A1: 'Beginner',
  A2: 'Elementary',
  B1: 'Intermediate',
  B2: 'Upper-Intermediate',
  C1: 'Advanced',
  C2: 'Mastery',
};

const COURSE_TARGETS = Object.keys(LANG_LABELS).sort((a, b) =>
  langLabel(a).localeCompare(langLabel(b))
);

function CourseIllustration() {
  return (
    <Image
      className={styles.illustration}
      src="/illustrations/course-book.webp"
      alt=""
      width={800}
      height={400}
      sizes="(max-width: 600px) 120px, 320px"
    />
  );
}

async function readCourses(userId: string) {
  const now = new Date();
  const eligible = await studyWordFilter(prisma, { userId, dueBy: now });
  return prisma.course.findMany({
    where: { userId },
    select: {
      id: true,
      nativeLang: true,
      targetLang: true,
      currentLevel: true,
      placementSource: true,
      activeClassId: true,
      pedagogy: true,
      vocabularySupport: true,
      _count: { select: { vocab: { where: { ...eligible, ...dueVocabularyWhere(now) } } } },
      curriculum: { select: { title: true } },
      classes: {
        orderBy: [{ createdAt: 'desc' }],
        select: {
          id: true,
          order: true,
          status: true,
          attempt: true,
          courseNotesOnly: true,
          sourceTitle: true,
          createdAt: true,
          submittedAt: true,
          passedAt: true,
          failedAt: true,
          lesson: { select: { title: true, level: true } },
          submission: { select: { overallScore: true, passed: true, submittedAt: true } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });
}

export default async function LearnPage() {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return null;

  const [activity, series, courses] = await Promise.all([
    getActivityData(userId),
    readPracticeSeries(prisma, userId),
    readCourses(userId),
  ]);
  const primaryNativeLang = courses[0]?.nativeLang ?? 'en';
  const existingTargets = new Set(
    courses
      .filter((course) => course.nativeLang === primaryNativeLang)
      .map((course) => course.targetLang)
  );
  const newCourseTargets = COURSE_TARGETS.filter((code) => code !== primaryNativeLang);

  const languages = (
    <div className={styles.languages}>
      <p>Choose a language to study from {langLabel(primaryNativeLang)}.</p>
      <ul className={styles.languageList} role="list">
        {newCourseTargets.map((target) => {
          const label = langLabel(target);
          return (
            <li key={target}>
              {existingTargets.has(target) ? (
                <span className={styles.currentLanguage}>
                  {label} <small>Current</small>
                </span>
              ) : (
                <Link
                  href={`/learn/placement?native=${primaryNativeLang}&target=${target}`}
                  className={styles.languageLink}
                >
                  {label}
                  <ArrowRight size={16} aria-hidden="true" />
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );

  if (courses.length === 0) {
    return (
      <main className={styles.root}>
        <section className={styles.empty}>
          <div>
            <h1 className={styles.title}>Start your first course</h1>
            <p>Take a short placement test to find your starting level.</p>
            <Link href="/learn/placement" className={styles.ctaButton}>
              Take placement test
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
          </div>
          <CourseIllustration />
        </section>
        {languages}
        <CefrDisclaimer variant="compact" />
      </main>
    );
  }

  return (
    <main className={styles.root}>
      <h1 className={styles.srOnly}>Your courses</h1>
      <ul className={styles.courseList} role="list">
        {courses.map((course, index) => {
          const isManualPlacement = course.placementSource === 'MANUAL';
          const courseTitle = course.curriculum?.title ?? langLabel(course.targetLang);
          const heading = (
            <h2 className={styles.courseName}>
              {courseTitle}
              {courses.length > 1 && <ChevronDown size={20} aria-hidden="true" />}
            </h2>
          );
          const descriptionId = `course-description-${course.id}`;
          const description = (
            <span className={styles.courseMeta} id={descriptionId}>
              <span>
                {langLabel(course.nativeLang)} → {langLabel(course.targetLang)}
              </span>
              <span className={styles.level}>
                <b>{course.currentLevel}</b> {LEVEL_LABELS[course.currentLevel]}
              </span>
            </span>
          );
          const placementHref = `/learn/placement?native=${course.nativeLang}&target=${course.targetLang}`;
          const query = new URLSearchParams({ course: course.id });
          const activeClass = course.classes.find(
            (cls) =>
              cls.id === course.activeClassId &&
              (cls.courseNotesOnly || cefrRank(cls.lesson.level) >= cefrRank(course.currentLevel))
          );
          const activeClassId = activeClass?.id ?? null;
          const due = course._count.vocab;

          return (
            <CourseReviewProvider
              key={JSON.stringify([userId, course.id, course.vocabularySupport])}
              courseId={course.id}
              profileId={userId}
              support={course.vocabularySupport}
            >
              <li className={styles.courseCard}>
                <header className={styles.courseInfo}>
                  <div className={styles.courseIdentity}>
                    {courses.length > 1 ? (
                      <details className={styles.switcher} name="course-navigation">
                        <summary
                          id={`course-${course.id}`}
                          aria-label={`Switch course from ${courseTitle}`}
                          aria-describedby={descriptionId}
                        >
                          {heading}
                          {description}
                        </summary>
                        <nav aria-label={`Other courses from ${courseTitle}`}>
                          {courses
                            .filter((other) => other.id !== course.id)
                            .map((other) => (
                              <a key={other.id} href={`#course-${other.id}`}>
                                {other.curriculum?.title ?? langLabel(other.targetLang)}
                                <span>{other.currentLevel}</span>
                              </a>
                            ))}
                        </nav>
                      </details>
                    ) : (
                      <>
                        {heading}
                        {description}
                      </>
                    )}
                  </div>
                  {index === 0 && (
                    <details className={styles.addCourse}>
                      <summary>
                        <Plus size={19} aria-hidden="true" />
                        <span>
                          Add<span> language</span>
                        </span>
                      </summary>
                      {languages}
                    </details>
                  )}
                  {isManualPlacement && (
                    <p className={styles.manualHint}>
                      You chose this level. <Link href={placementHref}>Confirm your level</Link>
                    </p>
                  )}
                </header>
                <StartNextClass
                  courseId={course.id}
                  profileId={userId}
                  activeClassId={activeClassId}
                  lesson={
                    <>
                      <Image
                        className={styles.scene}
                        alt=""
                        src="/illustrations/flight.webp"
                        width={1536}
                        height={1024}
                        sizes="(max-width: 768px) 90vw, 470px"
                        loading={index === 0 ? 'eager' : 'lazy'}
                      />
                      <div className={styles.lesson}>
                        <p>
                          {activeClass?.courseNotesOnly
                            ? 'Course notes'
                            : activeClass
                              ? `Class ${activeClass.order}`
                              : `${course.currentLevel} · ${langLabel(course.targetLang)}`}
                          {activeClass?.status === 'IN_PROGRESS' && ' · In progress'}
                        </p>
                        <h3>
                          {activeClass
                            ? classTitle(activeClass)
                            : course.classes.length
                              ? 'Your next class'
                              : 'Your first class'}
                        </h3>
                      </div>
                    </>
                  }
                >
                  <div className={styles.vocabulary}>
                    <Link href={`/learn/vocabulary?${query}`} className={styles.studyAction}>
                      <Image
                        className={styles.deck}
                        src="/illustrations/vocabulary.webp"
                        alt=""
                        width={200}
                        height={160}
                        sizes="(max-width: 600px) 84px, 124px"
                      />
                      <span>
                        Vocabulary
                        <small>
                          {due ? (
                            <>
                              <strong>{due}</strong> {due === 1 ? 'word' : 'words'} due
                              <span className={styles.srOnly}> for review</span>
                            </>
                          ) : (
                            'Swipe or practice recall'
                          )}
                        </small>
                      </span>
                      {!due && (
                        <ChevronRight className={styles.studyArrow} size={23} aria-hidden="true" />
                      )}
                    </Link>
                    {due > 0 && <QuickReview due={due} />}
                  </div>
                  <nav className={styles.courseActions} aria-label={`Study ${courseTitle}`}>
                    <Link href={`/learn/practice?${query}`} className={styles.practiceLink}>
                      <span>
                        <BookOpen size={24} aria-hidden="true" />
                      </span>
                      Practice
                    </Link>
                    <Link
                      href={`/learn/map?${query}`}
                      className={styles.practiceLink}
                      aria-label={`Learning map and level requirements for ${courseTitle}`}
                    >
                      <span>
                        <MapIcon size={24} aria-hidden="true" />
                      </span>
                      Learning map
                    </Link>
                    <Link
                      href={`/learn/live?${query}`}
                      className={styles.practiceLink}
                      aria-label={`Live conversation for ${courseTitle}`}
                    >
                      <span>
                        <AudioLines size={24} aria-hidden="true" />
                      </span>
                      Live
                    </Link>
                    <Link
                      href={`/learn/exams?${query}`}
                      className={styles.practiceLink}
                      aria-label={`Practice exam for ${courseTitle}`}
                    >
                      <span>
                        <ClipboardCheck size={24} aria-hidden="true" />
                      </span>
                      Exam
                    </Link>
                  </nav>
                  {index === 0 && <ActivityHeatmap data={activity} />}
                </StartNextClass>
                {series.get(course.id)?.map(({ name, lessons }) => (
                  <details key={name} className={styles.disclosure}>
                    <summary>
                      <span>Practice · {name}</span>
                      <span className={styles.count}>
                        {lessons.filter((lesson) => lesson.completed).length}/{lessons.length} done
                      </span>
                      <ChevronDown size={17} aria-hidden="true" />
                    </summary>
                    <ol className={styles.series}>
                      {lessons.map((lesson) => (
                        <li key={lesson.sessionId} value={lesson.number}>
                          <Link
                            href={`/learn/practice?${new URLSearchParams({ course: course.id, session: lesson.sessionId })}`}
                            prefetch={false}
                          >
                            <span className={styles.number}>#{lesson.number}</span>
                            <span>{lesson.title}</span>
                            <span className={styles.action}>
                              {lesson.completed ? 'Review' : 'Resume'}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ol>
                  </details>
                ))}
                <details className={styles.disclosure}>
                  <summary>
                    Materials, settings and class history
                    <ChevronDown size={17} aria-hidden="true" />
                  </summary>
                  <div className={styles.detailBody}>
                    <div className={styles.settingsLinks}>
                      <Link
                        href={placementHref}
                        aria-label={`${isManualPlacement ? 'Confirm' : 'Retake'} the placement test for ${courseTitle} (your level is never lowered)`}
                      >
                        {isManualPlacement ? 'Confirm level' : 'Retake placement'}
                      </Link>
                      <Link
                        href="/settings#course-mgmt-heading"
                        aria-label={`Manage or remove ${courseTitle}`}
                      >
                        Manage course
                      </Link>
                    </div>
                    <SourcedClassEntry courseId={course.id} activeClassId={activeClassId} />
                    <PedagogySelector courseId={course.id} current={course.pedagogy} />
                    <CourseReviewSettings />
                    <CourseNotesPanel
                      courseId={course.id}
                      nativeLang={course.nativeLang}
                      targetLang={course.targetLang}
                      activeClassId={activeClassId}
                      profileId={userId}
                    />
                    <CourseClassHistory classes={course.classes} courseTitle={courseTitle} />
                  </div>
                </details>
              </li>
            </CourseReviewProvider>
          );
        })}
      </ul>

      <CefrDisclaimer variant="compact" />
    </main>
  );
}
