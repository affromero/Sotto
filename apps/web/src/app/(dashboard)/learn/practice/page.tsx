import Link from 'next/link';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { PracticePanel } from '@/components/learn/PracticePanel';
import styles from './page.module.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Practice' };

const LANG_LABELS: Record<string, string> = {
  en: 'English',
  de: 'German',
  es: 'Spanish',
  fr: 'French',
  pt: 'Portuguese',
  it: 'Italian',
  ja: 'Japanese',
  zh: 'Chinese',
  ko: 'Korean',
};

function langLabel(code: string): string {
  return LANG_LABELS[code.toLowerCase()] ?? code.toUpperCase();
}

interface PracticePageProps {
  searchParams?: Promise<{
    course?: string | string[];
    session?: string | string[];
    target?: string;
    auto?: string;
    kind?: string;
    scope?: string;
  }>;
}

export default async function PracticePage({ searchParams }: PracticePageProps) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return null;
  const params = (await searchParams) ?? {};
  const fromSaved = params.session !== undefined;

  const courses = Array.isArray(params.course)
    ? []
    : await prisma.course.findMany({
        where: { userId, ...(params.course ? { id: params.course } : {}) },
        select: { id: true, targetLang: true, curriculum: { select: { title: true } } },
        orderBy: { createdAt: 'desc' },
      });
  const selected = courses.find((course) => course.id === params.course);
  const saved =
    selected && typeof params.session === 'string' && /^[\w-]{1,200}$/.test(params.session)
      ? await prisma.practiceSession.findFirst({
          where: {
            id: params.session,
            courseId: selected.id,
            course: { userId },
            kind: 'FULL',
            status: { in: ['ACTIVE', 'COMPLETED'] },
          },
          select: { id: true },
        })
      : null;

  return (
    <main className={styles.root}>
      <header className={styles.header}>
        <h1 className={styles.title}>Practice</h1>
        <p className={styles.subtitle}>
          Sharpen a single skill on your own time. Practice is ungated and feeds your memory graph.
          It&rsquo;s separate from your classes gated by mastery.
        </p>
      </header>

      {courses.length === 0 ? (
        <section className={styles.empty}>
          <p className={styles.emptyText}>
            {params.course
              ? 'Course not found.'
              : 'You have no active courses yet. Take a placement test to get started.'}
          </p>
          <Link href="/learn/placement" className={styles.ctaButton}>
            Take Placement Test
          </Link>
        </section>
      ) : (
        <div className={styles.panels}>
          {fromSaved && !saved && (
            <p role="alert">Saved practice is unavailable. Choose another session below.</p>
          )}
          {courses.map((course) => (
            <PracticePanel
              key={`${course.id}:${saved?.id ?? 'menu'}`}
              courseId={course.id}
              courseName={course.curriculum?.title ?? langLabel(course.targetLang)}
              initialSessionId={selected?.id === course.id ? saved?.id : undefined}
              initialFocusTargetId={
                !fromSaved && selected?.id === course.id ? params.target : undefined
              }
              initialAutoMode={!fromSaved && selected?.id === course.id ? params.auto : undefined}
              initialKind={!fromSaved && selected?.id === course.id ? params.kind : undefined}
              initialCourseNotesOnly={
                !fromSaved &&
                params.scope === 'notes' &&
                (!params.course || params.course === course.id)
              }
            />
          ))}
        </div>
      )}

      <div className={styles.footerNav}>
        <Link href="/learn" className={styles.footerLink}>
          ← Back to courses
        </Link>
      </div>
    </main>
  );
}
