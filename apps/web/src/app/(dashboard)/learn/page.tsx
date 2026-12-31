import Image from 'next/image';
import Link from 'next/link';
import {
  ArrowRight,
  AudioLines,
  BookOpen,
  ChevronDown,
  ClipboardCheck,
  Layers,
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
import { VocabularySupportSettings } from '@/components/learn/vocabulary/VocabularySupportSettings';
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
      <header className={styles.header}>
        <h1 className={styles.title}>Your courses</h1>
        <details className={styles.addCourse}>
          <summary>
            <Plus size={19} aria-hidden="true" />
            Add language
          </summary>
          {languages}
        </details>
      </header>
      <ul className={styles.courseList} role="list">
        {courses.map((course, index) => {
          const isManualPlacement = course.placementSource === 'MANUAL';
          const courseTitle = course.curriculum?.title ?? langLabel(course.targetLang);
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
            <li key={course.id} className={styles.courseCard}>
              <div className={styles.courseInfo}>
                <div>
                  <p className={styles.courseMeta}>
                    <span>
                      {langLabel(course.nativeLang)} → {langLabel(course.targetLang)}
                    </span>
                    <span className={styles.level}>
                      <b>{course.currentLevel}</b> {LEVEL_LABELS[course.currentLevel]}
                    </span>
                  </p>
                  <h2 className={styles.courseName}>{courseTitle}</h2>
                  {activeClass && (
                    <p className={styles.lesson}>
                      {!activeClass.courseNotesOnly && <span>Class {activeClass.order} · </span>}
                      {classTitle(activeClass)}
                    </p>
                  )}
                  {isManualPlacement && (
                    <p className={styles.manualHint}>
                      You chose this level. <Link href={placementHref}>Confirm your level</Link>
                    </p>
                  )}
                </div>
                {index === 0 && <CourseIllustration />}
              </div>
              <StartNextClass courseId={course.id} profileId={userId} activeClassId={activeClassId}>
                <nav className={styles.courseActions} aria-label={`Study ${courseTitle}`}>
                  <Link href={`/learn/vocabulary?${query}`} className={styles.studyAction}>
                    <Layers size={23} aria-hidden="true" />
                    <span>
                      Vocabulary
                      <small>
                        {due
                          ? `${due} ${due === 1 ? 'word' : 'words'} due for review`
                          : 'Swipe or practice recall'}
                      </small>
                    </span>
                    <ArrowRight size={18} aria-hidden="true" />
                  </Link>
                  <Link href={`/learn/practice?${query}`} className={styles.practiceLink}>
                    <BookOpen size={20} aria-hidden="true" />
                    Practice
                  </Link>
                  <Link
                    href={`/learn/map?${query}`}
                    className={styles.practiceLink}
                    aria-label={`Learning map and level requirements for ${courseTitle}`}
                  >
                    <MapIcon size={18} aria-hidden="true" />
                    Learning map
                  </Link>
                  <Link
                    href={`/learn/live?${query}`}
                    className={styles.practiceLink}
                    aria-label={`Live conversation for ${courseTitle}`}
                  >
                    <AudioLines size={18} aria-hidden="true" />
                    Live
                  </Link>
                  <Link
                    href={`/learn/exams?${query}`}
                    className={styles.practiceLink}
                    aria-label={`Practice exam for ${courseTitle}`}
                  >
                    <ClipboardCheck size={18} aria-hidden="true" />
                    Exam
                  </Link>
                </nav>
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
                  <VocabularySupportSettings
                    courseId={course.id}
                    current={course.vocabularySupport}
                  />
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
          );
        })}
      </ul>

      <CefrDisclaimer variant="compact" />
      <ActivityHeatmap data={activity} />
    </main>
  );
}
