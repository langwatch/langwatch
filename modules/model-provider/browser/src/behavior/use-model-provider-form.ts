import {
  modelProviders as modelProvidersRegistry,
  type ModelProviderEditorValue as MaybeStoredModelProvider,
  type CustomModelEntry,
} from "@langwatch/model-provider-contract";
import { useCallback, useEffect, useMemo, useState } from "react";

import { hasUserModifiedAnyCredential, headerSignature } from "../model/model-provider-helpers.ts";

// Mirrors the server's deriveDefaultName. Kept here so the drawer can
// pre-fill the input on open without an extra tRPC round trip.
function humanizeProviderName(providerKey: string): string {
  const def = modelProvidersRegistry[providerKey as keyof typeof modelProvidersRegistry];
  if (def?.name) return def.name;
  return providerKey.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

import { computeInitialUseApiGateway, useCredentialKeys } from "./use-credential-keys.ts";
import { useCustomModels } from "./use-custom-models.ts";
import { useDefaultProviderSelection } from "./use-default-provider-selection.ts";
import { type ExtraHeader, useExtraHeaders } from "./use-extra-headers.ts";
import {
  type AdvancedGatewayPayload,
  type FormSnapshot,
  useProviderFormSubmit,
} from "./use-provider-form-submit.ts";

export type ModelProviderScopeType = "ORGANIZATION" | "TEAM" | "PROJECT";

export type ScopeSelection = {
  scopeType: ModelProviderScopeType;
  scopeId: string;
};

export type UseModelProviderFormParams = {
  provider: MaybeStoredModelProvider;
  projectId: string | undefined;
  enabledProvidersCount: number;
  isUsingEnvVars?: boolean;
  // Principal-style scope context (iter 108). The team+org IDs come from
  // useOrganizationTeamProject so the form can render the picker and derive
  // the scopeId for ORGANIZATION/TEAM selections. Legacy PROJECT scope
  // keeps working when these are undefined.
  teamId?: string;
  organizationId?: string;
  /**
   * Decide the default scope for a brand-new provider: the widest the user
   * can manage — ORGANIZATION, else TEAM, else PROJECT. Wired from
   * useOrganizationTeamProject's hasPermission helper.
   */
  canManageOrganization?: boolean;
  canManageTeam?: boolean;
  /**
   * Optional advanced-gateway payload for the unified Save, wired by the
   * drawer when the AI Gateway flag is on. Throwing (malformed JSON) aborts
   * submit so the parent can render the inline parse error.
   */
  getAdvancedPayload?: () => AdvancedGatewayPayload | null;
  onSuccess?: () => void;
  onError?: (error: unknown) => void;
};

export type UseModelProviderFormState = {
  /**
   * User-facing name, defaulting to the humanized provider string
   * ("openai" → "OpenAI"). Operators override it when running multiple
   * instances of one provider, so lists and model-selector groups stay distinguishable.
   */
  name: string;
  /**
   * The slug that addresses this instance in a gateway model string
   * ("eu/claude-sonnet-5"). Empty when the operator set none, in which case
   * the provider is reached by its family prefix like any other.
   */
  routingHandle: string;
  useApiGateway: boolean;
  customKeys: Record<string, string>;
  displayKeys: Record<string, unknown>;
  initialKeys: Record<string, unknown>;
  /** Stored secrets the user chose to remove on save. */
  removedSecrets: string[];
  extraHeaders: ExtraHeader[];
  customModels: CustomModelEntry[];
  customEmbeddingsModels: CustomModelEntry[];
  useAsDefaultProvider: boolean;
  projectDefaultModel: string | null;
  projectTopicClusteringModel: string | null;
  projectEmbeddingsModel: string | null;
  /**
   * Multi-scope selection. Every write sends this array to the tRPC layer,
   * which fail-closes the whole write if any scope is unmanageable by the
   * caller. `scopeType` still exposes the narrowest entry's tier, for reads.
   */
  scopes: ScopeSelection[];
  /** Narrowest scope tier from `scopes` — kept for the legacy picker. */
  scopeType: ModelProviderScopeType;
  isSaving: boolean;
  errors: {
    customKeysRoot?: string;
  };
  /**
   * True when a form field differs from the loaded values. Drives Save's
   * disabled state, so a no-op save never fires a misleading "Updated" toast.
   * Advanced fields live outside this hook; the parent ORs in its own signal.
   */
  isDirty: boolean;
};

export type UseModelProviderFormActions = {
  setName: (name: string) => void;
  setRoutingHandle: (routingHandle: string) => void;
  setScopes: (scopes: ScopeSelection[]) => void;
  setScopeType: (scope: ModelProviderScopeType) => void;
  setUseApiGateway: (use: boolean) => void;
  setCustomKey: (key: string, value: string) => void;
  addExtraHeader: () => void;
  removeExtraHeader: (index: number) => void;
  toggleExtraHeaderConcealed: (index: number) => void;
  setExtraHeaderKey: (index: number, key: string) => void;
  setExtraHeaderValue: (index: number, value: string) => void;
  addCustomModel: (entry: CustomModelEntry) => void;
  removeCustomModel: (modelId: string) => void;
  setCustomModels: (models: CustomModelEntry[]) => void;
  addCustomEmbeddingsModel: (entry: CustomModelEntry) => void;
  removeCustomEmbeddingsModel: (modelId: string) => void;
  setUseAsDefaultProvider: (use: boolean) => void;
  setProjectDefaultModel: (model: string | null) => void;
  setProjectTopicClusteringModel: (model: string | null) => void;
  setProjectEmbeddingsModel: (model: string | null) => void;
  setManaged: (managed: boolean) => void;
  /** Removes a stored secret on save; an emptied field keeps it. */
  removeSecret: (key: string) => void;
  keepSecret: (key: string) => void;
  submit: () => Promise<void>;
};

/**
 * A brand-new provider opens at the widest scope the user can manage
 * (organization > team > project), so an admin lands on the most useful
 * default instead of flipping from PROJECT every time.
 */
function widestManageableScope({
  canManageOrganization,
  canManageTeam,
  organizationId,
  projectId,
  teamId,
}: {
  canManageOrganization?: boolean;
  canManageTeam?: boolean;
  organizationId?: string;
  projectId?: string;
  teamId?: string;
}): { scopeType: ModelProviderScopeType; scopeId: string | undefined } {
  if (canManageOrganization && organizationId) {
    return { scopeType: "ORGANIZATION", scopeId: organizationId };
  }
  if (canManageTeam && teamId) return { scopeType: "TEAM", scopeId: teamId };

  return { scopeType: "PROJECT", scopeId: projectId };
}

function scopeIdForTier(
  tier: ModelProviderScopeType,
  handles: { organizationId?: string; projectId?: string; teamId?: string },
): string | undefined {
  if (tier === "ORGANIZATION") return handles.organizationId;
  if (tier === "TEAM") return handles.teamId;

  return handles.projectId;
}

/** The scopes stored on the provider, in the array shape iter 109 made canonical. */
function storedScopesOf(provider: MaybeStoredModelProvider): ScopeSelection[] {
  const stored = provider.scopes;
  if (stored && stored.length > 0) {
    return stored.map((s) => ({ scopeType: s.scopeType, scopeId: s.scopeId }));
  }

  const { scopeId, scopeType } = provider;
  if (scopeType && scopeId) return [{ scopeType, scopeId }];

  return [];
}

function initialScopesFor({
  defaultScope,
  provider,
}: {
  defaultScope: { scopeType: ModelProviderScopeType; scopeId: string | undefined };
  provider: MaybeStoredModelProvider;
}): ScopeSelection[] {
  const stored = storedScopesOf(provider);
  if (stored.length > 0) return stored;
  if (!defaultScope.scopeId) return [];

  return [{ scopeType: defaultScope.scopeType, scopeId: defaultScope.scopeId }];
}

/**
 * Narrowest tier (PROJECT > TEAM > ORGANIZATION): legacy consumers that
 * expected a single `scopeType` pick the most specific one.
 */
function narrowestScopeType(
  scopes: ScopeSelection[],
  fallback: ModelProviderScopeType,
): ModelProviderScopeType {
  const tiers: ModelProviderScopeType[] = ["PROJECT", "TEAM"];
  const found = tiers.find((tier) => scopes.some((s) => s.scopeType === tier));

  return found ?? scopes[0]?.scopeType ?? fallback;
}

/** Order-insensitive: two scopes added in a different order are not a change. */
function scopeSignature(scopes: { scopeType: string; scopeId: string }[]): string {
  return scopes
    .map((s) => `${s.scopeType}|${s.scopeId}`)
    .toSorted()
    .join(",");
}

function jsonSignature(value: unknown): string {
  return JSON.stringify(value ?? []);
}

/**
 * Compared per-field: a naive JSON.stringify of customKeys always looks
 * dirty, since the form shows a masked sentinel while the stored value is
 * real. Headers skip the form-only `concealed` flag the stored side lacks.
 */
function hasUnsavedChanges({
  customEmbeddingsModels,
  customKeys,
  customModels,
  extraHeaders,
  initialKeys,
  name,
  provider,
  removedSecrets,
  routingHandle,
  scopes,
  useApiGateway,
}: {
  customEmbeddingsModels: CustomModelEntry[];
  customKeys: Record<string, string>;
  customModels: CustomModelEntry[];
  extraHeaders: ExtraHeader[];
  initialKeys: Record<string, unknown>;
  name: string;
  provider: MaybeStoredModelProvider;
  removedSecrets: string[];
  routingHandle: string;
  scopes: ScopeSelection[];
  useApiGateway: boolean;
}): boolean {
  const storedName =
    (provider as { name?: string }).name ?? humanizeProviderName(provider.provider);
  const nameChanged = name.trim() !== storedName.trim();
  if (nameChanged) return true;

  const storedHandle = (provider as { routingHandle?: string | null }).routingHandle ?? "";
  const handleChanged = routingHandle.trim().toLowerCase() !== storedHandle;
  if (handleChanged) return true;

  // The same helper the submit path uses to decide whether to send
  // credentials at all, so the button and the payload cannot disagree.
  // Emptying a key field is a change too: reading only "a new api key was
  // typed" left removing a credential impossible.
  const credentialsEdited = hasUserModifiedAnyCredential({ customKeys, initialKeys });
  if (credentialsEdited || removedSecrets.length > 0) return true;
  if (useApiGateway !== computeInitialUseApiGateway(provider)) return true;

  const scopesChanged = scopeSignature(scopes) !== scopeSignature(storedScopesOf(provider));
  if (scopesChanged) return true;

  // Headers and models: order-sensitive compare. Reordering a list counts as
  // dirty, which matches user intent — the user dragged them on purpose.
  const headersChanged = headerSignature(extraHeaders) !== headerSignature(provider.extraHeaders);
  if (headersChanged) return true;

  const stored = provider as { customModels?: unknown; customEmbeddingsModels?: unknown };
  const modelsChanged = jsonSignature(customModels) !== jsonSignature(stored.customModels);
  if (modelsChanged) return true;

  return jsonSignature(customEmbeddingsModels) !== jsonSignature(stored.customEmbeddingsModels);
}

export function useModelProviderForm(
  params: UseModelProviderFormParams,
): [UseModelProviderFormState, UseModelProviderFormActions] {
  const {
    provider,
    projectId,
    enabledProvidersCount,
    isUsingEnvVars,
    teamId,
    organizationId,
    canManageOrganization,
    canManageTeam,
    getAdvancedPayload,
    onSuccess,
    onError,
  } = params;

  // Name state — editing an existing row shows the stored name, new
  // rows pre-fill with the humanized provider default so the input
  // never looks empty.
  const initialName =
    (provider as { name?: string }).name ?? humanizeProviderName(provider.provider);
  const [name, setName] = useState<string>(initialName);

  // Routing handle — stored lowercased, so the input shows what the gateway
  // will actually answer to rather than what was typed.
  const initialRoutingHandle = (provider as { routingHandle?: string | null }).routingHandle ?? "";
  const [routingHandle, setRoutingHandle] = useState<string>(initialRoutingHandle);

  // Scope state — defaults to the stored provider's scope set when editing.
  // Iter 109 made this an array; callers that expect a single tier still work
  // through the derived `scopeType`.
  const defaultScope = widestManageableScope({
    canManageOrganization,
    canManageTeam,
    organizationId,
    projectId,
    teamId,
  });

  const [scopes, setScopes] = useState<ScopeSelection[]>(() =>
    initialScopesFor({ defaultScope, provider }),
  );

  const scopeType = narrowestScopeType(scopes, defaultScope.scopeType);
  const scopeId = scopes.find((s) => s.scopeType === scopeType)?.scopeId ?? undefined;

  const setScopeType = useCallback(
    (next: ModelProviderScopeType) => {
      const nextId = scopeIdForTier(next, { organizationId, projectId, teamId });
      if (!nextId) return;
      setScopes([{ scopeType: next, scopeId: nextId }]);
    },
    [organizationId, teamId, projectId],
  );

  // --- Sub-hooks ---
  const credentialKeysHook = useCredentialKeys({ provider });
  const extraHeadersHook = useExtraHeaders({ provider });
  const customModelsHook = useCustomModels({ provider });
  const defaultProviderHook = useDefaultProviderSelection({
    provider,
    enabledProvidersCount,
  });

  // Build snapshot callback for submit (avoids stale closures)
  const getFormSnapshot = useCallback(
    (): FormSnapshot => ({
      provider,
      projectId,
      organizationId,
      isUsingEnvVars,
      customKeys: credentialKeysHook.customKeys,
      initialKeys: credentialKeysHook.originalStoredKeysRef.current,
      removedSecrets: credentialKeysHook.removedSecrets,
      displayKeys: credentialKeysHook.displayKeys,
      modeSwitched: credentialKeysHook.useApiGateway !== computeInitialUseApiGateway(provider),
      providerKeysSchema: credentialKeysHook.providerDefinition?.keysSchema,
      extraHeaders: extraHeadersHook.extraHeaders,
      customModels: customModelsHook.customModels,
      customEmbeddingsModels: customModelsHook.customEmbeddingsModels,
      useAsDefaultProvider: defaultProviderHook.useAsDefaultProvider,
      projectDefaultModel: defaultProviderHook.projectDefaultModel,
      projectTopicClusteringModel: defaultProviderHook.projectTopicClusteringModel,
      projectEmbeddingsModel: defaultProviderHook.projectEmbeddingsModel,
      name,
      routingHandle,
      scopes,
      scopeType,
      scopeId,
    }),
    [
      provider,
      projectId,
      organizationId,
      isUsingEnvVars,
      credentialKeysHook.customKeys,
      credentialKeysHook.originalStoredKeysRef,
      credentialKeysHook.removedSecrets,
      credentialKeysHook.displayKeys,
      credentialKeysHook.useApiGateway,
      credentialKeysHook.providerDefinition?.keysSchema,
      extraHeadersHook.extraHeaders,
      customModelsHook.customModels,
      customModelsHook.customEmbeddingsModels,
      defaultProviderHook.useAsDefaultProvider,
      defaultProviderHook.projectDefaultModel,
      defaultProviderHook.projectTopicClusteringModel,
      defaultProviderHook.projectEmbeddingsModel,
      name,
      routingHandle,
      scopes,
      scopeType,
      scopeId,
    ],
  );

  const formSubmitHook = useProviderFormSubmit({
    getFormSnapshot,
    getAdvancedPayload,
    onSuccess,
    onError,
  });

  const { setCustomKey: storeCustomKey } = credentialKeysHook;
  const { clearErrors: clearSubmitErrors } = formSubmitHook;
  const setCustomKey = useCallback(
    (key: string, value: string) => {
      storeCustomKey(key, value);
      clearSubmitErrors();
    },
    [storeCustomKey, clearSubmitErrors],
  );

  const isDirty = useMemo(
    () =>
      hasUnsavedChanges({
        customEmbeddingsModels: customModelsHook.customEmbeddingsModels,
        customKeys: credentialKeysHook.customKeys,
        customModels: customModelsHook.customModels,
        extraHeaders: extraHeadersHook.extraHeaders,
        initialKeys: credentialKeysHook.originalStoredKeysRef.current as Record<string, unknown>,
        name,
        provider,
        removedSecrets: credentialKeysHook.removedSecrets,
        routingHandle,
        scopes,
        useApiGateway: credentialKeysHook.useApiGateway,
      }),
    [
      provider,
      name,
      routingHandle,
      credentialKeysHook.customKeys,
      credentialKeysHook.originalStoredKeysRef,
      credentialKeysHook.useApiGateway,
      credentialKeysHook.removedSecrets,
      scopes,
      extraHeadersHook.extraHeaders,
      customModelsHook.customModels,
      customModelsHook.customEmbeddingsModels,
    ],
  );

  // --- Cross-hook coordination: gateway toggle wires credential keys → extra headers ---
  const { ensureApiKeyHeader } = extraHeadersHook;
  const handleGatewayToggle = useCallback(
    (useGateway: boolean) => {
      const needsApiKeyHeader = provider.provider === "azure" && useGateway;
      if (needsApiKeyHeader) ensureApiKeyHeader();
    },
    [provider.provider, ensureApiKeyHeader],
  );

  const { setUseApiGateway: setCredentialsUseApiGateway } = credentialKeysHook;
  const setUseApiGateway = useCallback(
    (use: boolean) => {
      setCredentialsUseApiGateway(use, handleGatewayToggle);
    },
    [setCredentialsUseApiGateway, handleGatewayToggle],
  );

  // --- Single reset effect ---
  // `provider` is memoized at its source (model-provider-form.tsx), so its
  // identity changes only when the edited row or the provider key does.
  const { reset: resetCredentialKeys } = credentialKeysHook;
  const { reset: resetExtraHeaders } = extraHeadersHook;
  const { reset: resetCustomModels } = customModelsHook;
  const { reset: resetDefaultProvider } = defaultProviderHook;
  const { reset: resetFormSubmit } = formSubmitHook;
  useEffect(() => {
    const nextUseApiGateway = resetCredentialKeys(provider);
    resetExtraHeaders(provider, nextUseApiGateway);
    resetCustomModels(provider);
    resetDefaultProvider(provider, enabledProvidersCount);
    resetFormSubmit();
    setName((provider as { name?: string }).name ?? humanizeProviderName(provider.provider));
    setRoutingHandle((provider as { routingHandle?: string | null }).routingHandle ?? "");
  }, [
    provider,
    enabledProvidersCount,
    resetCredentialKeys,
    resetExtraHeaders,
    resetCustomModels,
    resetDefaultProvider,
    resetFormSubmit,
  ]);

  // --- Assemble public interface ---
  return [
    {
      useApiGateway: credentialKeysHook.useApiGateway,
      customKeys: credentialKeysHook.customKeys,
      displayKeys: credentialKeysHook.displayKeys,
      initialKeys: credentialKeysHook.initialKeys,
      removedSecrets: credentialKeysHook.removedSecrets,
      extraHeaders: extraHeadersHook.extraHeaders,
      customModels: customModelsHook.customModels,
      customEmbeddingsModels: customModelsHook.customEmbeddingsModels,
      useAsDefaultProvider: defaultProviderHook.useAsDefaultProvider,
      projectDefaultModel: defaultProviderHook.projectDefaultModel,
      projectTopicClusteringModel: defaultProviderHook.projectTopicClusteringModel,
      projectEmbeddingsModel: defaultProviderHook.projectEmbeddingsModel,
      name,
      routingHandle,
      scopes,
      scopeType,
      isSaving: formSubmitHook.isSaving,
      errors: formSubmitHook.errors,
      isDirty,
    },
    {
      setName,
      setRoutingHandle,
      setScopes,
      setScopeType,
      setUseApiGateway,
      setCustomKey,
      addExtraHeader: extraHeadersHook.addExtraHeader,
      removeExtraHeader: extraHeadersHook.removeExtraHeader,
      toggleExtraHeaderConcealed: extraHeadersHook.toggleExtraHeaderConcealed,
      setExtraHeaderKey: extraHeadersHook.setExtraHeaderKey,
      setExtraHeaderValue: extraHeadersHook.setExtraHeaderValue,
      addCustomModel: customModelsHook.addCustomModel,
      removeCustomModel: customModelsHook.removeCustomModel,
      setCustomModels: customModelsHook.setCustomModels,
      addCustomEmbeddingsModel: customModelsHook.addCustomEmbeddingsModel,
      removeCustomEmbeddingsModel: customModelsHook.removeCustomEmbeddingsModel,
      setUseAsDefaultProvider: defaultProviderHook.setUseAsDefaultProvider,
      setProjectDefaultModel: defaultProviderHook.setProjectDefaultModel,
      setProjectTopicClusteringModel: defaultProviderHook.setProjectTopicClusteringModel,
      setProjectEmbeddingsModel: defaultProviderHook.setProjectEmbeddingsModel,
      setManaged: credentialKeysHook.setManaged,
      removeSecret: credentialKeysHook.removeSecret,
      keepSecret: credentialKeysHook.keepSecret,
      submit: formSubmitHook.submit,
    },
  ];
}
