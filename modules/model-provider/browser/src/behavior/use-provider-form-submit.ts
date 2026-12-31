import { describeError } from "@langwatch/browser-host/errors";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import {
  modelProviders,
  type ModelProviderEditorValue as MaybeStoredModelProvider,
  type CustomModelEntry,
  type ModelImportOutcome,
} from "@langwatch/model-provider-contract";
import { useCallback, useState } from "react";
import { ZodError, z } from "zod";
import { fromZodError } from "zod-validation-error";

import {
  hasUserEnteredNewApiKey,
  hasUserModifiedAnyCredential,
  hasUserModifiedNonApiKeyFields,
} from "../model/model-provider-helpers.ts";
import {
  clearedSecretsFor,
  headersForWire,
  keysForValidation,
  keysForWire,
  refusalsOfTypedValues,
} from "../model/provider-secret-write.ts";
import { api } from "./model-provider-api.ts";
import {
  useModelProviderToaster,
  useShowErrorToast,
  type ModelProviderToast,
} from "./model-provider-feedback.ts";
import type { ExtraHeader } from "./use-extra-headers.ts";

type ModelProviderUtils = Pick<ReturnType<typeof api.useUtils>, "modelProvider">;

/**
 * Every read whose freshness depends on the stored provider and default rows. The refetch
 * this starts lands in the focused tab, which broadcasts `{ key, version }` so other open
 * tabs mark the same reads stale (#5827).
 */
function invalidateModelProviderQueries(utils: ModelProviderUtils) {
  return Promise.all([
    utils.modelProvider.getAllForProject.invalidate(),
    utils.modelProvider.getAllForProjectForFrontend.invalidate(),
    utils.modelProvider.listAllForProjectForFrontend.invalidate(),
    utils.modelProvider.listAllForOrganizationForFrontend.invalidate(),
    utils.modelProvider.getResolvedDefault.invalidate(),
    utils.modelProvider.getDefaultModelsForProject.invalidate(),
  ]);
}

/** Snapshot of all form state needed at submission time. */
export type FormSnapshot = {
  provider: MaybeStoredModelProvider;
  /** Human-readable label the user typed (or the humanized default). */
  name: string;
  /**
   * The slug that addresses this instance in a gateway model string. Empty
   * means the operator wants no handle, which is a real choice: it releases
   * the name for another provider in the organization.
   */
  routingHandle: string;
  /**
   * Tenant anchor for the write. A provider belongs to an organization and reaches the scopes
   * attached to it, so the organization is always the answer and the project is the narrower
   * handle when there is one.
   */
  projectId: string | undefined;
  organizationId: string | undefined;
  isUsingEnvVars: boolean | undefined;
  customKeys: Record<string, string>;
  initialKeys: Record<string, unknown>;
  /** Stored secrets the user removed; nothing else ever removes one. */
  removedSecrets: string[];
  displayKeys: Record<string, unknown>;
  /** Azure moved between its direct endpoint and its API gateway since the drawer opened. */
  modeSwitched: boolean;
  providerKeysSchema: unknown;
  extraHeaders: ExtraHeader[];
  customModels: CustomModelEntry[];
  customEmbeddingsModels: CustomModelEntry[];
  useAsDefaultProvider: boolean;
  projectDefaultModel: string | null;
  projectTopicClusteringModel: string | null;
  projectEmbeddingsModel: string | null;
  /**
   * Multi-scope selection (iter 109). When present this is the
   * canonical shape the tRPC layer consumes; `scopeType`/`scopeId`
   * remain for transitional compat.
   */
  scopes?: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
  scopeType?: "ORGANIZATION" | "TEAM" | "PROJECT";
  scopeId?: string;
};

export type UseProviderFormSubmitState = {
  isSaving: boolean;
  errors: {
    customKeysRoot?: string;
  };
};

export type UseProviderFormSubmitActions = {
  submit: () => Promise<void>;
  reset: () => void;
  /** Drops the credential refusal shown beside the fields, once a credential changes. */
  clearErrors: () => void;
};

export type UseProviderFormSubmitReturn = UseProviderFormSubmitState & UseProviderFormSubmitActions;

/**
 * What the drawer's Advanced section adds to the update payload. `gateway`
 * is null when unrendered, so a save never clears rate limits the operator
 * can't see; skip-permissions is undefined when unrendered, empty when cleared.
 */
export type AdvancedGatewayPayload = {
  gateway: {
    rateLimitRpm: number | null;
    rateLimitTpm: number | null;
    rateLimitRpd: number | null;
    fallbackPriorityGlobal: number | null;
    providerConfig: Record<string, unknown> | null;
  } | null;
  langySkipPermissionsModels?: string[];
};

type ProviderScope = { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string };

/** The router falls back to legacy scopeType/scopeId when the array is empty. */
function optionalScopes(scopes: ProviderScope[] | undefined): ProviderScope[] | undefined {
  return scopes && scopes.length > 0 ? scopes : undefined;
}

/** Empty is how the operator clears a name, and the server reads absence for that. */
/** Tells the user what the save imported; nothing when there is no listing or no new model. */
function modelImportToast({
  modelImport,
  providerName,
}: {
  modelImport: ModelImportOutcome | undefined;
  providerName: string;
}): ModelProviderToast | null {
  if (!modelImport) return null;
  if (modelImport.status === "failed") {
    return {
      title: "Could not list models from this provider",
      description: "The provider was saved. Add its models by hand.",
      type: "warning",
      duration: 6000,
    };
  }
  if (modelImport.status === "skipped") {
    return {
      title: "Models were not imported this time",
      description:
        "The provider was saved. Too many provider checks ran in the last minute. Save again in a minute to import its models.",
      type: "info",
      duration: 6000,
    };
  }
  if (modelImport.added === 0) return null;
  return {
    title: `Imported ${modelImport.added} ${modelImport.added === 1 ? "model" : "models"} from ${providerName}`,
    type: "success",
    duration: 4000,
  };
}

/** The save refusals about the base URL: the policy refused it, or it is not an http(s) URL. */
const BASE_URL_REFUSALS = new Set(["endpoint_not_allowed", "endpoint_invalid_url"]);

/** A save refused for its base URL or a missing key belongs beside the credential fields. */
function isCredentialRefusal(error: unknown): boolean {
  const handled = readHandledError(error);
  if (handled?.code === "model_provider_credentials_required") return true;
  if (handled?.code === "model_provider_key_required_for_new_endpoint") return true;
  if (handled?.code !== "model_provider_invalid") return false;
  return BASE_URL_REFUSALS.has(String(handled.meta?.reason));
}

/** A credential refusal is shown beside the credential fields; anything else is a toast. */
function reportSaveFailure({
  error,
  setErrors,
  showErrorToast,
}: {
  error: unknown;
  setErrors: (errors: { customKeysRoot?: string }) => void;
  showErrorToast: ReturnType<typeof useShowErrorToast>;
}): void {
  if (isCredentialRefusal(error)) {
    setErrors({
      customKeysRoot: describeError({ error, fallbackTitle: "That provider can't be saved" }),
    });
    return;
  }
  showErrorToast({ error, fallbackTitle: "Couldn't save the provider settings" });
}

function nameToSend(name: string | undefined): string | undefined {
  const trimmed = (name ?? "").trim();

  return trimmed === "" ? undefined : trimmed;
}

/** Non-API-key fields (a base URL, say) edited while the credentials come from the environment. */
function hasNonApiKeyEdits({
  customKeys,
  initialKeys,
  isUsingEnvVars,
}: {
  customKeys: Record<string, string>;
  initialKeys: Record<string, unknown>;
  isUsingEnvVars: boolean | undefined;
}): boolean {
  if (!isUsingEnvVars) return false;

  return hasUserModifiedNonApiKeyFields(customKeys, initialKeys);
}

/**
 * The credential refusal in the words zod chose, or null when the keys parse.
 * Environment-variable credentials skip the check unless a non-API-key field
 * (a base URL, say) was edited.
 */
function findCustomKeysRefusal({
  customKeys,
  hasNonApiKeyChanges,
  isUsingEnvVars,
  providerKeysSchema,
}: {
  customKeys: Record<string, string>;
  hasNonApiKeyChanges: boolean;
  isUsingEnvVars: boolean | undefined;
  providerKeysSchema: unknown;
}): string | null {
  const mustValidate = !isUsingEnvVars || hasNonApiKeyChanges;
  if (!mustValidate) return null;

  const managedOnly = z.object({ MANAGED: z.string() }).optional().nullable();
  const keysSchema = providerKeysSchema
    ? z
        .union([providerKeysSchema as z.ZodTypeAny, z.object({ MANAGED: z.string() })])
        .optional()
        .nullable()
    : managedOnly;
  const keysToValidate: Record<string, unknown> = { ...customKeys };
  const parsed = keysSchema.safeParse(keysToValidate);
  if (parsed.success) return null;

  const issues = refusalsOfTypedValues({ issues: parsed.error.issues, values: keysToValidate });
  return issues.length === 0 ? null : fromZodError(new ZodError(issues)).message;
}

/**
 * Roles whose picked model belongs to another provider. Saving those would
 * persist a contradiction: this provider becomes the default while the model
 * still points elsewhere. See #3785.
 */
function mismatchedDefaultModels({
  projectDefaultModel,
  projectTopicClusteringModel,
  providerKey,
  useAsDefaultProvider,
}: {
  projectDefaultModel: string | null;
  projectTopicClusteringModel: string | null;
  providerKey: string;
  useAsDefaultProvider: boolean;
}): string[] {
  if (!useAsDefaultProvider) return [];

  const prefix = `${providerKey}/`;
  const mismatched: string[] = [];
  if (projectDefaultModel && !projectDefaultModel.startsWith(prefix)) {
    mismatched.push("Default model");
  }
  if (projectTopicClusteringModel && !projectTopicClusteringModel.startsWith(prefix)) {
    mismatched.push("Topic clustering model");
  }

  return mismatched;
}

function mismatchToast({
  mismatched,
  providerKey,
}: {
  mismatched: string[];
  providerKey: string;
}): ModelProviderToast {
  const providerDisplayName =
    modelProviders[providerKey as keyof typeof modelProviders]?.name ?? providerKey;
  const isSingle = mismatched.length === 1;
  const azureHint = providerKey === "azure" ? " (or add a custom deployment)" : "";
  const verb = isSingle ? "belongs" : "belong";

  return {
    title: isSingle
      ? `Cannot save: ${mismatched[0]?.toLowerCase()} is invalid`
      : "Cannot save: default models are invalid",
    description: `${mismatched.join(" and ")} ${verb} to a different provider. Pick a model from ${providerDisplayName}${azureHint} before saving.`,
    type: "error",
    duration: 5000,
  };
}

/**
 * The keys a save sends, or none when nothing changed: public fields as shown, a secret only
 * when typed, so a stored secret never travels back (provider-configuration.feature).
 */
function customKeysToSendFor({
  customKeys,
  hasNonApiKeyChanges,
  initialKeys,
  isUsingEnvVars,
  clearing,
}: {
  customKeys: Record<string, string>;
  hasNonApiKeyChanges: boolean;
  initialKeys: Record<string, unknown>;
  isUsingEnvVars: boolean | undefined;
  clearing: boolean;
}): Record<string, unknown> | undefined {
  const changed = isUsingEnvVars
    ? hasUserEnteredNewApiKey(customKeys) || hasNonApiKeyChanges
    : hasUserModifiedAnyCredential({ customKeys, initialKeys });
  if (!changed && !clearing) return undefined;

  const keys = keysForWire(customKeys);
  return Object.keys(keys).length === 0 && !clearing ? undefined : keys;
}

/** The gateway and skip-permissions halves, each present only when its section rendered. */
function advancedFields(payload: AdvancedGatewayPayload | null): Record<string, unknown> {
  return {
    ...(payload?.gateway && {
      rateLimitRpm: payload.gateway.rateLimitRpm,
      rateLimitTpm: payload.gateway.rateLimitTpm,
      rateLimitRpd: payload.gateway.rateLimitRpd,
      fallbackPriorityGlobal: payload.gateway.fallbackPriorityGlobal,
      providerConfig: payload.gateway.providerConfig,
    }),
    ...(payload?.langySkipPermissionsModels !== undefined && {
      langySkipPermissionsModels: payload.langySkipPermissionsModels,
    }),
  };
}

/**
 * Malformed JSON in providerConfig raises here; the parent form already
 * surfaces the inline error, so the submit aborts on a refusal.
 */
function readAdvancedPayload(
  getAdvancedPayload: (() => AdvancedGatewayPayload | null) | undefined,
): { payload: AdvancedGatewayPayload | null; refusal?: unknown } {
  if (!getAdvancedPayload) return { payload: null };

  try {
    return { payload: getAdvancedPayload() };
  } catch (err) {
    return { payload: null, refusal: err };
  }
}

function replayTargetScopes({
  scopeId,
  scopeType,
  scopes,
}: {
  scopeId?: string;
  scopeType?: ProviderScope["scopeType"];
  scopes?: ProviderScope[];
}): ProviderScope[] {
  const explicit = optionalScopes(scopes);
  if (explicit) return explicit;
  if (scopeType && scopeId) return [{ scopeType, scopeId }];

  return [];
}

type RoleWrite = { label: string; promise: Promise<unknown> };

/**
 * The onboarding picks replayed into ModelDefault. The additive seed in
 * `updateModelProvider` already wrote the registry flagship for each role at
 * every scope this provider covers; the picks made on this drawer must win.
 */
function roleWrites({
  assign,
  projectDefaultModel,
  projectEmbeddingsModel,
  projectTopicClusteringModel,
  targetScopes,
}: {
  assign: (input: {
    scopeType: ProviderScope["scopeType"];
    scopeId: string;
    role: "DEFAULT" | "FAST" | "EMBEDDINGS";
    model: string;
  }) => Promise<unknown>;
  projectDefaultModel: string | null;
  projectEmbeddingsModel: string | null;
  projectTopicClusteringModel: string | null;
  targetScopes: ProviderScope[];
}): RoleWrite[] {
  const roles: {
    label: string;
    model: string | null;
    role: "DEFAULT" | "FAST" | "EMBEDDINGS";
  }[] = [
    { label: "Default", model: projectDefaultModel, role: "DEFAULT" },
    { label: "Fast", model: projectTopicClusteringModel, role: "FAST" },
    { label: "Embeddings", model: projectEmbeddingsModel, role: "EMBEDDINGS" },
  ];

  const writes: RoleWrite[] = [];
  for (const scope of targetScopes) {
    for (const { label, model, role } of roles) {
      if (!model) continue;

      writes.push({
        label: `${label} at ${scope.scopeType.toLowerCase()}`,
        promise: assign({ scopeType: scope.scopeType, scopeId: scope.scopeId, role, model }),
      });
    }
  }

  return writes;
}

/**
 * Best-effort: one failed scope must not kill a submit whose row already landed. A
 * silent allSettled would hide all three failing behind a false success toast;
 * since a tRPC message is just the code slug, `describeError` supplies the copy.
 */
async function reportRoleWriteFailures(writes: RoleWrite[]): Promise<ModelProviderToast | null> {
  const results = await Promise.allSettled(writes.map((w) => w.promise));
  const failed = results
    .map((r, i) => ({ r, label: writes[i]!.label }))
    .filter((x): x is { r: PromiseRejectedResult; label: string } => x.r.status === "rejected");
  if (failed.length === 0) return null;

  const reasons = failed
    .map(
      (f) =>
        `${f.label}: ${describeError({
          error: f.r.reason,
          fallbackTitle: "Couldn't save this default",
        })}`,
    )
    .join("; ");

  return {
    title:
      failed.length === writes.length
        ? "Default model assignments failed"
        : "Some default model assignments failed",
    description: reasons,
    type: "warning",
    duration: 8000,
  };
}

/** The secret half of a save: typed secrets, the stored ones removed by name, and the headers. */
function secretsToSend({
  snapshot,
  storedKeys,
  hasNonApiKeyChanges,
}: {
  snapshot: FormSnapshot;
  storedKeys: Record<string, unknown> | null | undefined;
  hasNonApiKeyChanges: boolean;
}) {
  const { customKeys, initialKeys, isUsingEnvVars, removedSecrets, displayKeys, modeSwitched } =
    snapshot;
  const clearedSecrets = clearedSecretsFor({
    storedKeys,
    customKeys,
    removed: removedSecrets,
    displayKeys,
    modeSwitched,
  });
  return {
    customKeys: customKeysToSendFor({
      customKeys,
      hasNonApiKeyChanges,
      initialKeys,
      isUsingEnvVars,
      clearing: clearedSecrets.length > 0,
    }),
    ...(clearedSecrets.length > 0 && { clearedSecrets }),
    extraHeaders: headersForWire(snapshot.extraHeaders ?? []),
  };
}

export function useProviderFormSubmit({
  getFormSnapshot,
  getAdvancedPayload,
  onSuccess,
  onError,
}: {
  getFormSnapshot: () => FormSnapshot;
  /**
   * Returns the parsed advanced (gateway) fields to send in the same `update` round-trip, or
   * `null` to skip.
   */
  getAdvancedPayload?: () => AdvancedGatewayPayload | null;
  onSuccess?: () => void;
  onError?: (error: unknown) => void;
}): UseProviderFormSubmitReturn {
  const utils = api.useUtils();
  const toaster = useModelProviderToaster();
  const showErrorToast = useShowErrorToast();
  const updateMutation = api.modelProvider.update.useMutation();
  // B3 redesign: the user's onboarding picks for the three role models need to win over the
  // additive seed (which fills in the registry flagship). After the provider create lands, we
  // replay those picks through `setRoleAssignmentForScope` at every scope the provider covers
  // so the new ModelDefault table reflects what the user chose rather than what the seed
  // defaulted to.
  const setRoleAssignmentMutation = api.modelProvider.setRoleAssignmentForScope.useMutation();

  const [isSaving, setIsSaving] = useState(false);
  const [errors, setErrors] = useState<{ customKeysRoot?: string }>({});

  const submit = useCallback(async () => {
    setIsSaving(true);
    setErrors({});

    const snapshot = getFormSnapshot();
    const {
      provider,
      projectId,
      organizationId,
      isUsingEnvVars,
      customKeys,
      initialKeys,
      removedSecrets,
      providerKeysSchema,
      customModels,
      customEmbeddingsModels,
      useAsDefaultProvider,
      projectDefaultModel,
      projectTopicClusteringModel,
      projectEmbeddingsModel,
      name,
      routingHandle,
      scopes,
      scopeType,
      scopeId,
    } = snapshot;

    try {
      const hasNonApiKeyChanges = hasNonApiKeyEdits({ customKeys, initialKeys, isUsingEnvVars });

      const storedKeys = provider.customKeys as Record<string, unknown> | null | undefined;
      const keysRefusal = findCustomKeysRefusal({
        customKeys: keysForValidation({ customKeys, storedKeys, removed: removedSecrets }),
        hasNonApiKeyChanges,
        isUsingEnvVars,
        providerKeysSchema,
      });
      if (keysRefusal) {
        setErrors({ customKeysRoot: keysRefusal });
        setIsSaving(false);
        return;
      }

      const mismatched = mismatchedDefaultModels({
        projectDefaultModel,
        projectTopicClusteringModel,
        providerKey: provider.provider,
        useAsDefaultProvider,
      });
      if (mismatched.length > 0) {
        toaster.create(mismatchToast({ mismatched, providerKey: provider.provider }));
        setIsSaving(false);
        return;
      }

      const advanced = readAdvancedPayload(getAdvancedPayload);
      if (advanced.refusal) {
        setIsSaving(false);
        onError?.(advanced.refusal);
        return;
      }

      const saved = await updateMutation.mutateAsync({
        id: provider.id,
        projectId,
        organizationId,
        provider: provider.provider,
        name: nameToSend(name),
        // Always sent, because an empty string is how the operator clears the
        // handle. Leaving it out on a clear would keep the old one.
        routingHandle: (routingHandle ?? "").trim(),
        enabled: true,
        ...secretsToSend({ snapshot, storedKeys, hasNonApiKeyChanges }),
        customModels,
        customEmbeddingsModels,
        scopes: optionalScopes(scopes),
        scopeType,
        scopeId,
        ...advancedFields(advanced.payload),
      });

      // Project default models are no longer written from the provider
      // drawer — the redesigned DefaultModelsSection on the model-providers
      // settings page owns hierarchical default-model writes per scope.
      // See specs/model-providers/hierarchical-default-models.feature.
      if (useAsDefaultProvider) {
        const failureToast = await reportRoleWriteFailures(
          roleWrites({
            assign: (input) => setRoleAssignmentMutation.mutateAsync(input),
            projectDefaultModel,
            projectEmbeddingsModel,
            projectTopicClusteringModel,
            targetScopes: replayTargetScopes({ scopeId, scopeType, scopes }),
          }),
        );
        if (failureToast) toaster.create(failureToast);
      }

      // Invalidate every cached provider/resolved-default query so the prompts page, evaluation
      // wizard, and any other surface that gates UI on "are there enabled providers?" picks up
      // the new state without needing a window-focus refetch.
      await invalidateModelProviderQueries(utils);

      toaster.create({
        title: "Model Provider Updated",
        type: "success",
        duration: 3000,
      });
      const importToast = modelImportToast({
        modelImport: saved?.modelImport,
        providerName:
          nameToSend(name) ??
          modelProviders[provider.provider as keyof typeof modelProviders]?.name ??
          provider.provider,
      });
      if (importToast) toaster.create(importToast);
      onSuccess?.();
    } catch (err) {
      onError?.(err);
      reportSaveFailure({ error: err, setErrors, showErrorToast });
    } finally {
      setIsSaving(false);
    }
  }, [
    getFormSnapshot,
    getAdvancedPayload,
    onSuccess,
    onError,
    updateMutation,
    setRoleAssignmentMutation,
    utils,
    toaster,
    showErrorToast,
  ]);

  const reset = useCallback(() => {
    setErrors({});
    setIsSaving(false);
  }, []);

  const clearErrors = useCallback(() => setErrors({}), []);

  return {
    isSaving,
    errors,
    submit,
    reset,
    clearErrors,
  };
}
