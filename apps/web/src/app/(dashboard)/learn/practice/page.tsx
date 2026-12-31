import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { auth } from '@/lib/auth';
import { langLabel } from '@/lib/languages';
import { prisma } from '@/lib/prisma';
import { PracticePanel } from '@/components/learn/PracticePanel';
import styles from './page.module.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Practice' };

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
        <Link href="/learn" className={styles.backLink}>
          <ArrowLeft size={18} aria-hidden="true" />
          Back to courses
        </Link>
      </header>

      {courses.length === 0 ? (
        <section className={styles.empty}>
          {params.course ? (
            <>
              <p>Course not found.</p>
              <Link href="/learn/practice" className={styles.ctaButton}>
                Choose another course
              </Link>
            </>
          ) : (
            <>
              <h2>Choose your first course</h2>
              <p>Find your level to start practicing.</p>
              <Link href="/learn/placement" className={styles.ctaButton}>
                Take placement test
              </Link>
            </>
          )}
        </section>
      ) : (
        <div className={styles.panels}>
          {fromSaved && !saved && (
            <p className={styles.alert} role="alert">
              Saved practice is unavailable. Choose another session below.
            </p>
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
    </main>
  );
}
