// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { AccessService, hashConfiguredPassword, initializeAccess } from 'thesidedoor-core/access';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient, type Prisma } from '@/generated/prisma/client';
import { SottoAccessStore } from '@/lib/sidedoor/access/core/access-store';
import { sidedoorStateStore } from '@/lib/sidedoor/access/state/store';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';

const databaseUrl = process.env.SIDEDOOR_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

suite('canonical Sotto state with PostgreSQL', () => {
  let database: PrismaClient;
  const schema = `sotto_test_${randomUUID().replaceAll('-', '')}`;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/sidedoor_test')
      throw new Error('Shared-state tests require the isolated local sidedoor_test database');
    database = new PrismaClient({
      adapter: new PrismaPg(
        { connectionString: databaseUrl, max: 4, options: `-c search_path=${schema}` },
        { schema }
      ),
    });
    await database.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    await transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        await readFile('prisma/migrations/20260911222000_sidedoor_state/migration.sql', 'utf8')
      );
      await tx.$executeRawUnsafe(
        'CREATE TABLE "User" ("id" TEXT PRIMARY KEY, "name" TEXT, "email" TEXT NOT NULL, "role" TEXT NOT NULL DEFAULT \'USER\', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)'
      );
      await tx.$executeRawUnsafe(
        'CREATE TABLE "PrivateFixture" ("id" TEXT PRIMARY KEY, "content" TEXT NOT NULL)'
      );
      await tx.$executeRawUnsafe(
        'INSERT INTO "PrivateFixture" VALUES ($1, $2)',
        'reader',
        'private-course'
      );
    });
  });

  beforeEach(async () => {
    await transaction((tx) => tx.$executeRawUnsafe('DELETE FROM "SidedoorState"'));
    await transaction((tx) =>
      tx.$executeRawUnsafe('UPDATE "PrivateFixture" SET "content" = $1', 'private-course')
    );
  });

  afterAll(async () => {
    if (!database) return;
    await database.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await database.$disconnect();
  });

  function transaction<Result>(
    operation: (tx: Prisma.TransactionClient) => Promise<Result>,
    serializable = false
  ) {
    const run = async (tx: Prisma.TransactionClient) => {
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      return operation(tx);
    };
    return serializable ? sottoTransaction(database, run) : database.$transaction(run);
  }

  it('reads empty canonical authority without persisting implicit state', async () => {
    await expect(new SottoAccessStore(database).read()).resolves.toMatchObject({
      principals: [],
      sessions: [],
    });
    await transaction(async (tx) => {
      expect((await sidedoorStateStore(tx).read()).version).toBe(2);
      expect(await tx.$queryRawUnsafe('SELECT * FROM "SidedoorState"')).toEqual([]);
      expect(await tx.$queryRawUnsafe('SELECT * FROM "PrivateFixture"')).toEqual([
        { id: 'reader', content: 'private-course' },
      ]);
    });
  });

  it('keeps both household limits and existing sessions when the service restarts', async () => {
    let now = Date.now();
    const start = () =>
      new AccessService({ store: new SottoAccessStore(database), now: () => now });
    const first = start();
    const password = 'owner password phrase';
    await initializeAccess(first.store, 'household', {
      mode: 'household',
      principals: [],
      householdPasswordHash: await hashConfiguredPassword(password),
    });
    const session = await first.enterHousehold(password);
    const network = '2001:db8:9::1';
    const other = '198.51.100.17';
    for (let i = 0; i < 5; i++) {
      await expect(
        first.enterHousehold('wrong', 'Browser', undefined, network)
      ).rejects.toMatchObject({ code: 'unauthorized' });
    }
    const restarted = start();
    await expect(
      restarted.enterHousehold(password, 'Browser', undefined, '2001:db8:9::2')
    ).rejects.toMatchObject({ code: 'rate_limited', retryAfter: 900 });
    await expect(restarted.enterHousehold(password, 'Browser', undefined, other)).resolves.toEqual(
      expect.any(String)
    );
    for (let i = 0; i < 4; i++) {
      await expect(
        restarted.enterHousehold('wrong', 'Browser', undefined, other)
      ).rejects.toMatchObject({ code: 'unauthorized' });
    }
    // Two processes compete for the last available household attempt.
    const race = await Promise.allSettled([
      restarted.enterHousehold('wrong', 'Browser', undefined, other),
      start().enterHousehold('wrong', 'Browser', undefined, '192.0.2.25'),
    ]);
    expect(race).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: 'rejected',
          reason: expect.objectContaining({ code: 'unauthorized' }),
        }),
        expect.objectContaining({
          status: 'rejected',
          reason: expect.objectContaining({ code: 'rate_limited' }),
        }),
      ])
    );
    const stored = await transaction((tx) => sidedoorStateStore(tx).read());
    expect(stored.access.failures).toMatchObject([{ count: 10, expiresAt: now + 900_000 }]);
    const attempts = JSON.stringify(stored.access.failures);
    expect(attempts).not.toContain(network);
    expect(attempts).not.toContain(other);

    now += 900_000 - 1;
    const again = start();
    await expect(again.authenticate(session)).resolves.toMatchObject({ principal: null });
    await expect(
      again.enterHousehold(password, 'Browser', undefined, '192.0.2.25')
    ).rejects.toMatchObject({ code: 'rate_limited', retryAfter: 1 });
    now += 1;
    await expect(again.enterHousehold(password, 'Browser', undefined, network)).resolves.toEqual(
      expect.any(String)
    );
    expect((await again.store.read()).failures).toHaveLength(0);
  });

  it('rolls back shared authority and application changes together', async () => {
    await expect(
      transaction(async (tx) => {
        await sidedoorStateStore(tx).transact((state) => {
          state.revision++;
        });
        await tx.$executeRawUnsafe('UPDATE "PrivateFixture" SET "content" = $1', 'changed');
        throw new Error('Abort combined mutation');
      })
    ).rejects.toThrow('Abort combined mutation');
    await transaction(async (tx) => {
      expect((await sidedoorStateStore(tx).read()).revision).toBe(0);
      expect(await tx.$queryRawUnsafe('SELECT "content" FROM "PrivateFixture"')).toEqual([
        { content: 'private-course' },
      ]);
    });
  });

  it('retries concurrent transactions without losing application or state changes', async () => {
    let entered = 0;
    let release!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      release = resolve;
    });
    await Promise.all(
      ['first', 'second'].map((value) =>
        transaction(async (tx) => {
          await tx.$queryRawUnsafe('SELECT "content" FROM "PrivateFixture"');
          entered++;
          if (entered === 2) release();
          if (entered <= 2) await bothStarted;
          await tx.$executeRawUnsafe(
            'UPDATE "PrivateFixture" SET "content" = "content" || $1',
            `,${value}`
          );
          await sidedoorStateStore(tx).transact((state) => {
            state.revision++;
          });
        }, true)
      )
    );
    await transaction(async (tx) => {
      expect((await sidedoorStateStore(tx).read()).revision).toBe(2);
      const rows = await tx.$queryRawUnsafe<{ content: string }[]>(
        'SELECT "content" FROM "PrivateFixture"'
      );
      expect(rows[0]!.content.split(',').sort()).toEqual(['first', 'private-course', 'second']);
    });
  });
});
