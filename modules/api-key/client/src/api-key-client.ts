/** The hooks the API keys contract generates, what each procedure takes and answers, its mounts. */

import type { apiKeyTrpc } from "@langwatch/api-key-contract";
import {
  type ContractApiMap,
  createModuleApi,
  type ModuleApi,
  type OutputsFromMap,
} from "@langwatch/api/web";
import { uiTokens } from "@langwatch/module";

type ApiKeyApiMap = ContractApiMap<typeof apiKeyTrpc>;

export const apiKeyClient: ModuleApi<ApiKeyApiMap> = createModuleApi<ApiKeyApiMap>();

type InputsOf<TNode> = TNode extends { query: { input: infer TIn } }
  ? TIn
  : TNode extends { mutation: { input: infer TIn } }
    ? TIn
    : TNode extends { subscription: { input: infer TIn } }
      ? TIn
      : { [K in keyof TNode]: InputsOf<TNode[K]> };

/** What each procedure takes, as the browser sends it. */
export type ApiKeyInputs = { [K in keyof ApiKeyApiMap]: InputsOf<ApiKeyApiMap[K]> };

/** What each procedure answers, as the browser receives it. */
export type ApiKeyOutputs = OutputsFromMap<ApiKeyApiMap>;

/**
 * What the keys panel needs from whoever mounts it: the project whose keys it manages, and
 * whether keys may be issued (false while Braids is off: list and revoke only).
 */
export type SigningKeysPanelProps = Readonly<{ projectId: string; canIssue?: boolean }>;

/** The Braids page writes `?signingKey=new`; the signing keys panel opens its create form on it. */
export const SIGNING_KEY_QUERY_KEY = "signingKey";

/** The keys page opens its create drawer on a personal key for the project this names. */
export const PERSONAL_KEY_FOR_QUERY_KEY = "personalKeyFor";

/** Where an old-key refusal notice's button leads from any page (project ADR-002). */
export function personalKeyAddress(projectId: string): string {
  return `/settings/api-keys?${PERSONAL_KEY_FOR_QUERY_KEY}=${encodeURIComponent(projectId)}`;
}

export const SigningKeysPanelToken =
  uiTokens("api-key").component<SigningKeysPanelProps>("signingKeysPanel");
