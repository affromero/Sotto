import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/v1/admin/model-pricing/route';

const { authenticateRequest, isUserAdmin } = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  isUserAdmin: vi.fn(),
}));
vi.mock('@/lib/api-keys', () => ({ authenticateRequest }));
vi.mock('@/lib/auth-guards', () => ({ isUserAdmin }));

describe('legacy model prices on paired devices', () => {
  const request = new NextRequest('http://localhost/api/v1/admin/model-pricing');

  it('requires an authenticated administrator', async () => {
    authenticateRequest.mockResolvedValue(null);
    expect((await GET(request)).status).toBe(401);
    authenticateRequest.mockResolvedValue({ kind: 'content' });
    isUserAdmin.mockResolvedValue(false);
    expect((await GET(request)).status).toBe(403);
  });

  it('returns an empty list for paired administrators', async () => {
    authenticateRequest.mockResolvedValue({ kind: 'content' });
    isUserAdmin.mockResolvedValue(true);
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });
});
