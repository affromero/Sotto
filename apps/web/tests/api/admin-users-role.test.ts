import { describe, expect, it, vi } from 'vitest';

const { mockAuth } = vi.hoisted(() => ({ mockAuth: vi.fn() }));
vi.mock('@/lib/auth', () => ({ auth: mockAuth }));

import { PATCH } from '@/app/api/v1/admin/users/[userId]/role/route';

describe('PATCH /api/v1/admin/users/[userId]/role', () => {
  it('requires authentication', async () => {
    mockAuth.mockResolvedValue(null);

    expect((await PATCH()).status).toBe(401);
  });

  it('refuses a learner even when a legacy role suggests admin access', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'learner', role: 'ADMIN' }, isOwner: false });

    expect((await PATCH()).status).toBe(403);
  });

  it('reports that role updates are retired to the canonical owner', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'owner', role: 'ADMIN' }, isOwner: true });

    const response = await PATCH();

    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({
      error: 'User role updates are no longer supported',
    });
  });
});
