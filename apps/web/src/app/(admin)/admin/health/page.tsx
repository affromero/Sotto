import { redirect } from 'next/navigation';
import { requireAdmin } from '@/lib/auth-guards';
import { getHealthData } from '@/lib/health';
import { HealthDashboard } from './HealthDashboard';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'System Health. Sotto Admin' };

export default async function HealthPage() {
  if (!(await requireAdmin())) redirect('/dashboard');
  const data = await getHealthData(true);
  return <HealthDashboard initialData={data} />;
}
