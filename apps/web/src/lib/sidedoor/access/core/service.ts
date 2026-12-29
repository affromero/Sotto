import { AccessService, HouseholdProfileService } from 'thesidedoor-core/access';
import { AsyncLocalStorage } from 'node:async_hooks';
import { prismaUnfiltered } from '@/lib/prisma';
import {
  SottoAccessStore,
  sottoAccessStore,
  type SottoAccessStoreOptions,
} from '@/lib/sidedoor/access/core/access-store';
import { sottoDeviceService } from '@/lib/sidedoor/access/state/device-identity';
import type { AccessHttpOptions } from 'thesidedoor-core/access/http';
import { sottoTransaction } from '@/lib/sidedoor/access/state/transaction';
import { issueSottoPairing } from '@/lib/sidedoor/access/core/pairing';

export { SHARED_SESSION_COOKIE } from '@/lib/sidedoor/access/core/session-identity';

function createSharedDevices(
  options: SottoAccessStoreOptions
): NonNullable<AccessHttpOptions['devices']> {
  async function run<Result>(
    operation: Parameters<typeof sottoTransaction<Result>>[1]
  ): Promise<Result> {
    try {
      return await sottoTransaction(prismaUnfiltered, operation, { signal: options.signal });
    } catch (error) {
      options.onError?.(error);
      throw error;
    }
  }
  return {
    list: (token) =>
      run(async (database) => {
        const access = new AccessService({
          store: await sottoAccessStore(database),
        });
        return sottoDeviceService(access).list(token);
      }),
    issuePairing: (token, scopes, name, pairingOptions) =>
      run(async (database) => {
        const issued = await issueSottoPairing(database, token, name, {
          scopes,
          ...pairingOptions,
        });
        return issued.token;
      }),
    revoke: (token, id) =>
      run(async (database) => {
        const access = new AccessService({
          store: await sottoAccessStore(database),
        });
        const devices = sottoDeviceService(access);
        const exists = (await access.store.read()).deviceTokens.some((device) => device.id === id);
        await devices.revoke(token, id);
        if (!exists) return;
        await database.apiKey.updateMany({
          where: { keyHash: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }),
  };
}

// Sidedoor counts sign-ins per AccessService. Keep its identity stable while
// cancellation and error reporting belong to the individual request.
const requestContext = new AsyncLocalStorage<SottoAccessStoreOptions>();
const requestOptions: SottoAccessStoreOptions = {
  get signal() {
    return requestContext.getStore()?.signal;
  },
  onError(error) {
    requestContext.getStore()?.onError?.(error);
  },
};

export function withAccessRequest<Result>(
  options: SottoAccessStoreOptions,
  operation: () => Promise<Result>
): Promise<Result> {
  return requestContext.run(options, operation);
}

const sharedAccessStore = new SottoAccessStore(prismaUnfiltered, requestOptions);
export const sharedAccess = new AccessService({
  store: sharedAccessStore,
});
export const sharedProfiles = new HouseholdProfileService(sharedAccess);
export const sharedDevices = createSharedDevices(requestOptions);
