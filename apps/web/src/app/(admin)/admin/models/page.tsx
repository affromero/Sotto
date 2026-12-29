import { redirect } from 'next/navigation';
import { requireAdmin } from '@/lib/auth-guards';
import { getTestableProviders } from '@/lib/admin/testable-providers';
import { ModelTestPanel } from './ModelTestPanel';
import styles from './page.module.css';

export default async function AdminModelsPage() {
  const userId = await requireAdmin();
  if (!userId) redirect('/dashboard');
  const { ai, tts, stt } = await getTestableProviders(userId);

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>Model Tester</h1>
        <p className={styles.subtitle}>
          Smoke-test all provider models. Shows only providers with configured keys.
        </p>
      </div>

      <ModelTestPanel aiProviders={ai} ttsProviders={tts} sttProviders={stt} />
    </div>
  );
}
