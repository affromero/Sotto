import { logger } from '@/lib/logger';
import { CLASS_PREPARATION_WRITE_TIMEOUT_MS, type ClassPreparation } from './preparation-state';
import { currentClassPreparationStage, currentListeningStep } from './preparation/usage';
import { validateClassPreparation } from './preparation';
import { classPreparationGrant } from './preparation-grant';
import { learningPreparationProviderRequest } from '../learning/preparation/preparation-provider';

export function preparationProviderRequest(
  operation: ClassPreparation,
  signal: AbortSignal,
  unresolved: () => void
) {
  const send = learningPreparationProviderRequest(
    {
      selection: operation.selection,
      settlementTimeoutMs: CLASS_PREPARATION_WRITE_TIMEOUT_MS,
      admit: async (database, attempt) => {
        const current = await validateClassPreparation(database, operation.courseId, operation.id);
        return classPreparationGrant(database, current).admit(current.grant, attempt);
      },
      settle: async (database, attempt, outcome) => {
        const current = await validateClassPreparation(
          database,
          operation.courseId,
          operation.id,
          true
        );
        return classPreparationGrant(database, current).settle(current.grant, attempt, outcome);
      },
    },
    signal,
    unresolved
  );
  // A later attempt may succeed. Only log the settled HTTP status, never the response body.
  const observe: typeof send = async (request, dispatch) => {
    const response = await send(request, dispatch);
    if (!response.ok)
      logger.warn('Class preparation HTTP attempt failed', {
        operationId: operation.id,
        stage: currentClassPreparationStage(),
        step: currentListeningStep(),
        status: response.status,
      });
    return response;
  };
  return observe;
}
