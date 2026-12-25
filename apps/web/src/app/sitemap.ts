import { MetadataRoute } from 'next';
import { isSelfHosted } from '@/lib/self-hosted';
import { getAppBaseUrl } from '@/lib/urls';

// Only a running instance knows SELF_HOSTED. The image build does not set it.
export const dynamic = 'force-dynamic';

const PUBLIC_PAGES = ['/about', '/terms', '/privacy', '/support'];
/** A self-hosted instance sends anonymous visitors from these pages to /access. */
const SHOWCASE_PAGES = ['', '/download'];

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = getAppBaseUrl();
  const pages = isSelfHosted() ? PUBLIC_PAGES : [...SHOWCASE_PAGES, ...PUBLIC_PAGES];

  return pages.map((path) => ({
    url: `${baseUrl}${path}`,
    changeFrequency: 'weekly' as const,
    priority: path === '' ? 1.0 : 0.8,
  }));
}
