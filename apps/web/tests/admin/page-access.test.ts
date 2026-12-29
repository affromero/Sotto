// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { resolveSession } from '@/lib/auth';
import {
  createSharedTestInstance,
  type SharedTestIdentity,
  type SharedTestInstance,
} from '../helpers/setup/shared-instance';

const boundary = vi.hoisted(() => ({ database: null as PrismaClient | null, token: '' }));
vi.mock('@/lib/prisma', async () => {
  const { prismaTestBoundary } = await import('../helpers/setup/shared-instance');
  const database = prismaTestBoundary(boundary);
  return { prisma: database, prismaUnfiltered: database };
});
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (boundary.token ? { value: boundary.token } : undefined) }),
}));

type Page = (props: { searchParams: Promise<Record<string, string>> }) => unknown;
const root = resolve('src/app/(admin)');
const pages = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
  (file) =>
    file.endsWith('page.tsx') &&
    !readFileSync(resolve(root, file), 'utf8').startsWith("'use client'")
);
async function open(file: string, token: string) {
  boundary.token = token;
  const page = (await import(/* @vite-ignore */ resolve(root, file))) as { default: Page };
  return page.default({ searchParams: Promise.resolve({}) });
}

const suite = process.env.SIDEDOOR_TEST_DATABASE_URL ? describe : describe.skip;
suite('admin pages without their shared layout', () => {
  let instance: SharedTestInstance;
  let identity: SharedTestIdentity;
  let learner: string;
  beforeAll(async () => {
    instance = await createSharedTestInstance('admin_pages');
    boundary.database = instance.database;
    identity = await instance.reset();
    learner = (await identity.household('Marigold')).token;
  });
  afterAll(async () => {
    boundary.database = null;
    await instance?.close();
  });

  it('knows the learner', async () => {
    boundary.token = learner;
    expect(await resolveSession()).toMatchObject({ isOwner: false, user: { name: 'Marigold' } });
  });

  it.each(pages)('sends a learner from %s to the dashboard', async (file) => {
    await expect(open(file, learner)).rejects.toMatchObject({
      digest: expect.stringContaining(';/dashboard;'),
    });
  });

  it('shows the owner the people of the instance', async () => {
    const page = JSON.stringify(await open('admin/users/page.tsx', identity.ownerToken));
    expect(page).toContain('Marigold');
  });
});
