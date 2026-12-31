import Link from 'next/link';
import { ArrowLeft, ChevronDown } from 'lucide-react';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { VocabularyStudio } from '@/components/learn/vocabulary/VocabularyStudio';
import styles from './page.module.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Vocabulary' };

const vocabularyLink = z.object({
  course: z.string().min(1).max(200).optional(),
  session: z.uuid().optional(),
  scope: z.literal('notes').optional(),
  word: z.string().min(1).max(200).optional(),
});

export default async function VocabularyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const userId = (await auth())?.user?.id;
  if (!userId) return null;
  const link = vocabularyLink.safeParse(await searchParams);
  if (!link.success)
    return (
      <main className={styles.empty}>
        <h1>Vocabulary</h1>
        <p>This vocabulary link is invalid.</p>
        <Link href="/learn/vocabulary">Open vocabulary</Link>
      </main>
    );
  const params = link.data;
  const courses = await prisma.course.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      targetLang: true,
      currentLevel: true,
      vocabularySupport: true,
      curriculum: { select: { title: true } },
    },
  });
  const course = params.course ? courses.find((item) => item.id === params.course) : courses[0];
  if (!course)
    return (
      <main className={styles.empty}>
        <h1>Vocabulary</h1>
        <p>
          {params.course
            ? 'This course is unavailable.'
            : 'Start a course to build your dictionary.'}
        </p>
        <Link href="/learn">
          <ArrowLeft size={17} aria-hidden="true" />
          Back to courses
        </Link>
      </main>
    );
  const title = course.curriculum.title || course.targetLang;
  const wordId = !params.session && params.scope !== 'notes' ? params.word : undefined;
  const word =
    wordId && params.course
      ? await prisma.learnerVocab.findFirst({
          where: { id: wordId, courseId: course.id, course: { userId } },
          select: { id: true, lemma: true, translation: true, acceptedMeanings: true },
        })
      : null;
  if (wordId && !word)
    return (
      <main className={styles.empty}>
        <h1>Vocabulary</h1>
        <p>This word is unavailable in this course.</p>
        <Link href={`/learn/vocabulary?${new URLSearchParams({ course: course.id })}`}>
          Open dictionary
        </Link>
      </main>
    );
  return (
    <main>
      <VocabularyStudio
        key={course.id}
        courseId={course.id}
        courseName={title}
        coursePicker={
          courses.length > 1 ? (
            <details className={styles.courses}>
              <summary>
                {title} <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <nav aria-label="Other vocabulary courses">
                {courses
                  .filter((item) => item.id !== course.id)
                  .map((item) => (
                    <Link
                      key={item.id}
                      href={`/learn/vocabulary?${new URLSearchParams({ course: item.id })}`}
                      prefetch={false}
                    >
                      {item.curriculum.title || item.targetLang} <span>{item.currentLevel}</span>
                    </Link>
                  ))}
              </nav>
            </details>
          ) : undefined
        }
        support={course.vocabularySupport}
        initialWord={word ?? undefined}
        profileId={userId}
        sessionId={params.session}
        initialCourseNotesOnly={params.scope === 'notes'}
      />
    </main>
  );
}
