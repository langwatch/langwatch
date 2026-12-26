/**
 * Whether Default models may offer the hosted decision model LangWatch Instant (preview), as the
 * server answers it: released, or one switch away for a self-serve organization. Everywhere else
 * the column lists only the project's own decision models and an unset column reads "Not set".
 * @see specs/model-providers/instant-evals-decision-model.feature
 */
import {
  hostedDecisionModelUnavailableNote,
  isHostedDecisionModelOffered,
} from "../model/decision-model-options.ts";
import { modelProviderApi } from "./model-provider-api.ts";

/**
 * Whether the model is offered, and when it is not, why and how to turn it on (or null).
 * `isLoading` is true until the server has answered; `isOffered` reads true meanwhile, so a
 * released organization never sees the picker flicker.
 */
export function useHostedDecisionModelAccess({
  projectId,
  enabled = true,
}: {
  projectId: string | undefined;
  enabled?: boolean;
}): { isOffered: boolean; isLoading: boolean; unavailableNote: string | null } {
  const access = modelProviderApi.instantEval.access.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId && enabled, staleTime: 5 * 60 * 1000 },
  );
  return {
    isOffered: isHostedDecisionModelOffered(access.data),
    isLoading: access.isLoading,
    unavailableNote: hostedDecisionModelUnavailableNote(access.data),
  };
}
