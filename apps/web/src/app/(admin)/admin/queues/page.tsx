import { redirect } from 'next/navigation';
import { requireAdmin } from '@/lib/auth-guards';
import { QueueDashboard } from './QueueDashboard';

export const metadata = { title: 'Queues. Sotto Admin' };

export default async function QueuesPage() {
  if (!(await requireAdmin())) redirect('/dashboard');
  return <QueueDashboard />;
}
