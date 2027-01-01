import { useDrawer } from "@langwatch/browser-host/drawer";
import {
  Box,
  Button,
  Field,
  HStack,
  Input,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SmallLabel } from "@langwatch/design-system/small-label";
import { Switch } from "@langwatch/design-system/switch";
import { useFeatureFlag } from "@langwatch/feature-flag-client";
import { FrontendFlags, NOT_TARGETED } from "@langwatch/feature-flag-contract";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import {
  type EditModelProviderFormProps,
  useModelProvidersSettings,
} from "@langwatch/model-provider-client";
import {
  lookUpMappedDeployment,
  skipListToInput,
  type ModelProviderEditorValue,
  modelProviders as modelProvidersRegistry,
} from "@langwatch/model-provider-contract";
import type { TimeInput } from "@langwatch/time";
import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import { z } from "zod";

import { useCodexCodingDefaultsAskStore } from "../../behavior/codex-coding-defaults-ask.store.ts";
import { useModelProviderToaster } from "../../behavior/model-provider-feedback.ts";
import {
  findModelProviderById,
  findModelProvidersOfType,
  isResolvableProviderId,
  useAllModelProvidersList,
} from "../../behavior/use-all-model-providers-list.ts";
import { useCredentialProbeGate } from "../../behavior/use-credential-probe-gate.ts";
import { useApplyGuidedModel, useGuidedSave } from "../../behavior/use-guided-save.ts";
import { useModelProviderApiKeyValidation } from "../../behavior/use-model-provider-api-key-validation.ts";
import { useModelProviderForm } from "../../behavior/use-model-provider-form.ts";
import { useOrganizationTeamProject } from "../../behavior/use-organization-team-project.ts";
import type { AdvancedGatewayPayload } from "../../behavior/use-provider-form-submit.ts";
import { useRequiredCredentialKeys } from "../../behavior/use-required-credential-keys.ts";
// DefaultProviderSection has been moved out of this drawer to a page-level
// section on the model-providers settings page (DefaultModelsSection). See
// specs/model-providers/hierarchical-default-models.feature.
import { embeddedProviderLabel } from "../../model/embedded-provider-setup.ts";
import {
  getEmptyRequiredCredentialKeys,
  hasUserEnteredNewApiKey,
  hasUserModifiedNonApiKeyFields,
} from "../../model/model-provider-helpers.ts";
import { useModelProviderHost } from "../../model/model-provider-host.ts";
import { keysForValidation, refusalsOfTypedValues } from "../../model/provider-secret-write.ts";
import { parseZodFieldErrors, type ZodErrorStructure } from "../../model/zod-field-errors.ts";
import { CodexSignIn } from "./codex-sign-in.tsx";
import { EmbeddedProviderForm } from "./embedded-provider-form.tsx";
import { GuidedProviderForm } from "./guided-provider-form.tsx";
import {
  ADVANCED_ACCORDION_VALUE,
  draftFromProvider,
  EMPTY_ADVANCED_DRAFT,
  type ModelProviderAdvancedDraft,
  ModelProviderAdvancedSection,
  parseAdvancedDraft,
  parseSkipPermissionsDraft,
} from "./model-provider-advanced-section.tsx";
import { CredentialsSection } from "./model-provider-credentials-section.tsx";
import { CustomModelInputSection } from "./model-provider-custom-model-input.tsx";
import { ExtraHeadersSection } from "./model-provider-extra-headers-section.tsx";
import { ModelProviderRoutingSection } from "./model-provider-routing-section.tsx";
import { ProviderScopeSection } from "./model-provider-scope-section.tsx";

/**
 * The message the server attached to the skip-permissions field, or null when
 * the failure was about something else. `meta.fieldErrors` comes off the wire,
 * so nothing about its shape is trusted.
 */
function readSkipPermissionsFieldError(fieldErrors: unknown): string | null {
  if (!fieldErrors || typeof fieldErrors !== "object") return null;
  const entry = (fieldErrors as Record<string, unknown>).langySkipPermissionsModels;
  const message = Array.isArray(entry) ? entry[0] : entry;
  return typeof message === "string" && message !== "" ? message : null;
}

/**
 * The current provider counts as enabled: it will be when the form saves.
 * Nothing loaded yet means one, for the same reason.
 */
function countEnabledProviders({
  providerKey,
  providers,
}: {
  providerKey: string;
  providers: Record<string, { enabled?: boolean }> | undefined;
}): number {
  if (!providers) return 1;

  const currentlyEnabled = Object.values(providers).filter((candidate) => candidate.enabled).length;
  const alreadyEnabled = providers[providerKey]?.enabled ?? false;

  return alreadyEnabled ? currentlyEnabled : currentlyEnabled + 1;
}

/** Enabled with no stored credentials means the environment supplies them. */
/** A stored deployment mapping wins, read the same way execution reads it. */
function mappedDeployment({
  provider,
  model,
}: {
  provider: ModelProviderEditorValue;
  model: string;
}): string {
  const mapped = lookUpMappedDeployment({
    deploymentMapping: provider.deploymentMapping,
    qualifiedModel: `${provider.provider}/${model}`,
  });
  return mapped.kind === "mapped" ? mapped.deployment : model;
}

function readsCredentialsFromEnvironment(provider: ModelProviderEditorValue): boolean {
  if (!provider.enabled) return false;

  const stored = provider.customKeys as Record<string, unknown> | null;

  return !stored || Object.keys(stored).length === 0;
}

/**
 * The draft the drawer opens with. Skip-permissions is always seeded,
 * since it doesn't belong to the gateway; gateway knobs seed only when
 * their section renders, so toggling the flag has no payload-shape effects.
 */
function initialDraftFor({
  gatewayMenuEnabled,
  provider,
}: {
  gatewayMenuEnabled: boolean;
  provider: ModelProviderEditorValue;
}): ModelProviderAdvancedDraft {
  const seeded = draftFromProvider({
    rateLimitRpm: provider.rateLimitRpm ?? null,
    rateLimitTpm: provider.rateLimitTpm ?? null,
    rateLimitRpd: provider.rateLimitRpd ?? null,
    fallbackPriorityGlobal: provider.fallbackPriorityGlobal ?? null,
    providerConfig: provider.providerConfig,
    langySkipPermissionsModels: provider.langySkipPermissionsModels ?? null,
  });
  if (gatewayMenuEnabled) return seeded;

  return { ...EMPTY_ADVANCED_DRAFT, skipPermissionsModels: seeded.skipPermissionsModels };
}

/**
 * The advanced half of the payload. A malformed providerConfig raises, after
 * reporting itself on the field it came from.
 */
function buildAdvancedPayload({
  advancedDraft,
  gatewayMenuEnabled,
  onJsonError,
  onJsonParsed,
  showSkipPermissionsField,
}: {
  advancedDraft: ModelProviderAdvancedDraft;
  gatewayMenuEnabled: boolean;
  onJsonError: (error: unknown) => void;
  onJsonParsed: () => void;
  showSkipPermissionsField: boolean;
}): AdvancedGatewayPayload | null {
  const langySkipPermissionsModels = showSkipPermissionsField
    ? parseSkipPermissionsDraft(advancedDraft)
    : undefined;
  if (!gatewayMenuEnabled) {
    if (langySkipPermissionsModels === undefined) return null;

    return { gateway: null, langySkipPermissionsModels };
  }

  try {
    const gateway = parseAdvancedDraft(advancedDraft);
    onJsonParsed();

    return { gateway, langySkipPermissionsModels };
  } catch (e) {
    onJsonError(e);
    throw e;
  }
}

/**
 * A rule that spans several credentials (an API key, or a base URL instead)
 * names no single field, so it has no path to land on and would leave Save
 * doing nothing visible. It anchors on a required field left empty.
 */
function anchorSchemaWideMessage({
  displayKeys,
  fieldErrors,
  requiredKeys,
  values,
  zodError,
}: {
  displayKeys: Record<string, unknown>;
  fieldErrors: Record<string, string>;
  requiredKeys: Set<string>;
  values: Record<string, string>;
  zodError: ZodErrorStructure;
}): void {
  const schemaWideMessage = zodError.issues.find((issue) => !issue.path?.length)?.message;
  if (!schemaWideMessage) return;

  const anchorKey =
    getEmptyRequiredCredentialKeys({ requiredKeys, values })[0] ?? Object.keys(displayKeys)[0];
  if (!anchorKey || fieldErrors[anchorKey]) return;

  fieldErrors[anchorKey] = schemaWideMessage;
}

/**
 * The credential refusals keyed by field, or null when the keys parse.
 * oauth-device providers skip the check entirely — the user never types
 * credentials here, so a name-only or scope-only save can't trip the token schema.
 */
function findCredentialFieldErrors({
  displayKeys,
  hasNonApiKeyChanges,
  isOAuthDeviceProvider,
  isUsingEnvVars,
  keysSchema,
  requiredKeys,
  values,
}: {
  displayKeys: Record<string, unknown>;
  hasNonApiKeyChanges: boolean;
  isOAuthDeviceProvider: boolean;
  isUsingEnvVars: boolean;
  keysSchema: z.ZodTypeAny | undefined;
  requiredKeys: Set<string>;
  values: Record<string, string>;
}): Record<string, string> | null {
  const mustValidate = !isUsingEnvVars || hasNonApiKeyChanges;
  if (!keysSchema || isOAuthDeviceProvider || !mustValidate) return null;

  const schema = z.union([keysSchema, z.object({ MANAGED: z.string() })]);
  const result = schema.safeParse({ ...values });
  if (result.success) return null;

  const { issues } = result.error as ZodErrorStructure;
  const zodError = { issues: refusalsOfTypedValues({ issues, values }) };
  if (zodError.issues.length === 0) return null;

  const fieldErrors = parseZodFieldErrors(zodError);
  anchorSchemaWideMessage({ displayKeys, fieldErrors, requiredKeys, values, zodError });

  return fieldErrors;
}

/** Whether the save may proceed: a refused credential stops it here. */
async function probeCredential({
  clearRefusal,
  recordRefusal,
  validateApiKey,
}: {
  clearRefusal: () => void;
  recordRefusal: () => void;
  validateApiKey: () => Promise<boolean>;
}): Promise<boolean> {
  const isValid = await validateApiKey();
  if (!isValid) {
    recordRefusal();

    return false;
  }
  clearRefusal();

  return true;
}

/** Only probe the upstream provider when the user entered a new API key. */
async function saveIsBlockedByProbe({
  shouldProbe,
  ...probe
}: {
  shouldProbe: boolean;
  clearRefusal: () => void;
  recordRefusal: () => void;
  validateApiKey: () => Promise<boolean>;
}): Promise<boolean> {
  return shouldProbe && !(await probeCredential(probe));
}

function finishSave({
  closeDrawer,
  onSaved,
}: {
  closeDrawer: () => void;
  onSaved?: () => void;
}): void {
  if (onSaved) {
    onSaved();

    return;
  }
  closeDrawer();
}

/**
 * Credentials, or the provider's own sign-in flow. oauth-device (codex)
 * persists via that flow's poll, so Save has nothing left to do; the
 * coding-defaults ask queues to the page host, since a dialog here would unmount on open.
 */
function ProviderCredentialsArea({
  actions,
  apiKeyValidationError,
  clearApiKeyError,
  closeDrawer,
  fieldErrors,
  isOAuthDeviceProvider,
  onFailed,
  onSaved,
  organizationId,
  projectId,
  provider,
  setFieldErrors,
  state,
  toaster,
}: {
  actions: ReturnType<typeof useModelProviderForm>[1];
  apiKeyValidationError: string | undefined;
  clearApiKeyError: () => void;
  closeDrawer: () => void;
  fieldErrors: Record<string, string>;
  isOAuthDeviceProvider: boolean;
  onFailed?: EditModelProviderFormProps["onFailed"];
  onSaved?: () => void;
  organizationId?: string;
  projectId: string;
  provider: ModelProviderEditorValue;
  setFieldErrors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  state: ReturnType<typeof useModelProviderForm>[0];
  toaster: ReturnType<typeof useModelProviderToaster>;
}) {
  if (!isOAuthDeviceProvider) {
    return (
      <CredentialsSection
        state={state}
        actions={actions}
        provider={provider}
        fieldErrors={fieldErrors}
        setFieldErrors={setFieldErrors}
        organizationId={organizationId}
        apiKeyValidationError={apiKeyValidationError}
        onApiKeyValidationClear={clearApiKeyError}
      />
    );
  }

  return (
    <CodexSignIn
      onFailed={(code) => onFailed?.({ provider: provider.provider, code })}
      modelProviderId={provider.id}
      projectId={projectId}
      scopes={state.scopes}
      setAsCodingDefaults={false}
      onConnected={(account) => {
        useCodexCodingDefaultsAskStore.getState().request({ projectId, scopes: state.scopes });
        toaster.create({
          title: "Codex connected",
          description: account.email ? `Signed in as ${account.email}` : undefined,
          type: "success",
        });
        finishSave({ closeDrawer, onSaved });
      }}
    />
  );
}

/** Azure's own gateway toggle; every other provider has nothing to switch. */
type OrganizationTeams = {
  teams?: { id: string; name: string; projects: { id: string; name: string }[] }[];
};

function availableTeamsOf(organization: OrganizationTeams | undefined) {
  return (organization?.teams ?? []).map((candidate) => ({
    id: candidate.id,
    name: candidate.name,
  }));
}

/** Projects read as "project · team", so two same-named projects stay apart. */
function availableProjectsOf(organization: OrganizationTeams | undefined) {
  return (organization?.teams ?? []).flatMap((candidateTeam) =>
    candidateTeam.projects.map((candidateProject) => ({
      id: candidateProject.id,
      name: `${candidateProject.name} · ${candidateTeam.name}`,
      teamId: candidateTeam.id,
    })),
  );
}

function ProviderNameField({
  actions,
  provider,
  state,
}: {
  actions: ReturnType<typeof useModelProviderForm>[1];
  provider: ModelProviderEditorValue;
  state: ReturnType<typeof useModelProviderForm>[0];
}) {
  return (
    <Field.Root width="full" required>
      <SmallLabel>
        Name
        <Field.RequiredIndicator />
      </SmallLabel>
      <Box width="full">
        <Input
          value={state.name}
          onChange={(e) => actions.setName(e.target.value)}
          placeholder={provider.provider}
          width="full"
          maxLength={128}
          data-testid="model-provider-name"
        />
      </Box>
      <Field.HelperText>
        Distinguish multiple instances (e.g. "OpenAI – EU prod" vs "OpenAI – Dev").
      </Field.HelperText>
    </Field.Root>
  );
}

function ApiGatewaySwitch({
  actions,
  isLlmProvider,
  provider,
  state,
}: {
  actions: ReturnType<typeof useModelProviderForm>[1];
  isLlmProvider: boolean;
  provider: ModelProviderEditorValue;
  state: ReturnType<typeof useModelProviderForm>[0];
}) {
  const isAzureLlm = isLlmProvider && provider.provider === "azure";
  if (!isAzureLlm) return null;

  return (
    <Field.Root>
      <Switch
        onCheckedChange={(details) => {
          actions.setUseApiGateway(details.checked);
        }}
        checked={state.useApiGateway}
      >
        Use API Gateway
      </Switch>
    </Field.Root>
  );
}

/** Neither half renders when the organization has no gateway and no Langy models. */
function ProviderAdvancedArea({
  accordionValue,
  draft,
  jsonError,
  onAccordionValueChange,
  onDraftChange,
  provider,
  showGatewayFields,
  showSkipPermissionsField,
  skipPermissionsError,
  skipPermissionsPlaceholder,
}: {
  accordionValue: string[];
  draft: ModelProviderAdvancedDraft;
  jsonError: string | null;
  onAccordionValueChange: (value: string[]) => void;
  onDraftChange: (next: ModelProviderAdvancedDraft) => void;
  provider: ModelProviderEditorValue;
  showGatewayFields: boolean;
  showSkipPermissionsField: boolean;
  skipPermissionsError: string | null;
  skipPermissionsPlaceholder: string;
}) {
  if (!showGatewayFields && !showSkipPermissionsField) return null;

  const row = provider as {
    id?: string;
    healthStatus?: string | null;
    circuitOpenedAt?: TimeInput | null;
    lastHealthCheckAt?: TimeInput | null;
    disabledAt?: TimeInput | null;
  };

  return (
    <ModelProviderAdvancedSection
      modelProviderId={row.id}
      draft={draft}
      onDraftChange={onDraftChange}
      jsonError={jsonError}
      skipPermissionsError={skipPermissionsError}
      skipPermissionsPlaceholder={skipPermissionsPlaceholder}
      showGatewayFields={showGatewayFields}
      showSkipPermissionsField={showSkipPermissionsField}
      accordionValue={accordionValue}
      onAccordionValueChange={onAccordionValueChange}
      initial={{
        healthStatus: row.healthStatus,
        circuitOpenedAt: row.circuitOpenedAt,
        lastHealthCheckAt: row.lastHealthCheckAt,
        disabledAt: row.disabledAt,
      }}
    />
  );
}

/**
 * `"new"` never resolves, so the Add Model Provider menu can stand up a second instance. The
 * guided and embedded setups instead edit the provider's stored row, a server-environment one
 * included (main).
 */
function resolveEditedRow<T extends { id: string; provider: string }>({
  guided,
  providers,
  modelProviderId,
  providerKey,
}: {
  /** Guided or embedded: either edits the stored row of this type. */
  guided: boolean;
  providers: readonly T[];
  modelProviderId: string | undefined;
  providerKey: string;
}): T | undefined {
  if (guided) return findModelProvidersOfType({ providers, providerKey })[0];
  return findModelProviderById({ providers, modelProviderId });
}

/** Extra headers, routing and custom models. */
function ProviderModelArea({
  actions,
  isLlmProvider,
  isOAuthDeviceProvider,
  provider,
  state,
}: {
  actions: ReturnType<typeof useModelProviderForm>[1];
  isLlmProvider: boolean;
  isOAuthDeviceProvider: boolean;
  provider: ModelProviderEditorValue;
  state: ReturnType<typeof useModelProviderForm>[0];
}) {
  return (
    <>
      <ExtraHeadersSection state={state} actions={actions} provider={provider} />
      <ProviderModelSections
        actions={actions}
        isLlmProvider={isLlmProvider}
        isOAuthDeviceProvider={isOAuthDeviceProvider}
        provider={provider}
        state={state}
      />
    </>
  );
}

function SaveProviderButton({
  canResolveTarget,
  isBusy,
  label,
  onSave,
}: {
  canResolveTarget: boolean;
  isBusy: boolean;
  label: string;
  onSave: () => void;
}) {
  return (
    <HStack width="full" justify="end">
      <Button
        size="sm"
        colorPalette="orange"
        loading={isBusy}
        disabled={!canResolveTarget}
        data-testid="model-provider-save"
        onClick={onSave}
      >
        {label}
      </Button>
    </HStack>
  );
}

/** Routing handle and custom models: both are LLM-provider concerns only. */
function ProviderModelSections({
  actions,
  isLlmProvider,
  isOAuthDeviceProvider,
  provider,
  state,
}: {
  actions: ReturnType<typeof useModelProviderForm>[1];
  isLlmProvider: boolean;
  isOAuthDeviceProvider: boolean;
  provider: ModelProviderEditorValue;
  state: ReturnType<typeof useModelProviderForm>[0];
}) {
  if (!isLlmProvider) return null;

  return (
    <>
      <ModelProviderRoutingSection
        providerKey={provider.provider}
        routingHandle={state.routingHandle}
        onRoutingHandleChange={actions.setRoutingHandle}
      />
      {!isOAuthDeviceProvider && (
        <CustomModelInputSection state={state} actions={actions} provider={provider} />
      )}
    </>
  );
}

/** What a drawer needs to draw the form's Save in its own footer. */
export type ModelProviderSaveState = { busy: boolean; label: string; canSave: boolean };

type ModelProviderFormProps = EditModelProviderFormProps & {
  /** Submit target: set, the form has no Save of its own; the owner's button submits it. */
  formId?: string;
  onSaveStateChange?: (state: ModelProviderSaveState) => void;
};

export const EditModelProviderForm = ({
  projectId,
  organizationId,
  modelProviderId,
  providerKey,
  onSaved: onSavedBy,
  guided = false,
  embedded = false,
  onFailed,
  formId,
  onSaveStateChange,
}: ModelProviderFormProps) => {
  const { providers } = useModelProvidersSettings({
    projectId: projectId,
  });
  // Flat, uncollapsed list — see useAllModelProvidersList for why the
  // lookup below can't use the collapsed `providers` Record above.
  // `isAllProvidersReady` is the hook's "the list definitively arrived"
  // signal (react-query isSuccess), used below to tell a real stale miss
  // apart from a list that simply hasn't loaded.
  const { providers: allProviders, isReady: isAllProvidersReady } = useAllModelProvidersList();
  const { closeDrawer } = useDrawer();
  const toaster = useModelProviderToaster();
  const { project, team, organization } = useOrganizationTeamProject();
  const modelProviderHost = useModelProviderHost();
  const canManageOrganization = modelProviderHost.hasPermission("organization:manage");
  const canManageTeam = modelProviderHost.hasPermission("team:manage");

  const enabledProvidersCount = useMemo(
    () => countEnabledProviders({ providerKey, providers }),
    [providers, providerKey],
  );

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Advanced (Gateway) draft lives at the form root so the single Save
  // sends basic + advanced in one update mutation. Gated on the AI
  // Gateway feature flag — orgs without the gateway never see the
  // accordion AND the form never spreads advanced fields into the
  // payload, so toggling the flag has no payload-shape side effects.
  const { enabled: gatewayMenuEnabled } = useFeatureFlag(
    FrontendFlags.release_ui_ai_gateway_menu_enabled,
    {
      projectId: project?.id ?? NOT_TARGETED,
      organizationId: organization?.id,
      enabled: !!organization?.id,
    },
  );
  const [advancedDraft, setAdvancedDraft] =
    useState<ModelProviderAdvancedDraft>(EMPTY_ADVANCED_DRAFT);
  const [advancedJsonError, setAdvancedJsonError] = useState<string | null>(null);
  // The server's refusal for the skip-permissions list, rendered on the field
  // it names rather than in a toast.
  const [skipPermissionsError, setSkipPermissionsError] = useState<string | null>(null);

  // Find the row this form is editing. Three inputs to the lookup: - `modelProviderId ===
  // "new"` → always blank, never pre-fill from an existing row. The Add Model Provider menu
  // sets this so the user can stand up a second instance of an already-configured provider type
  // without colliding with the first.
  const isTargetingSpecificRow = isResolvableProviderId(modelProviderId);
  const existingRow = useMemo(
    () =>
      resolveEditedRow({
        guided: guided || embedded,
        providers: allProviders,
        modelProviderId,
        providerKey,
      }),
    [guided, embedded, allProviders, modelProviderId, providerKey],
  );

  // Two DISTINCT concerns, deliberately not collapsed into one flag: - Whether we can SUBMIT.
  // An id-targeted edit that didn't resolve to a real row must never submit, in EVERY load
  // state (loading, disabled, errored, or genuinely empty), so this gates purely on "targeting
  // a row we couldn't resolve". Otherwise Save ships `id: undefined`, the server treats it as a
  // create, and a phantom duplicate row is written (#5380 P2).
  const cannotResolveTarget = isTargetingSpecificRow && !existingRow;
  // - Whether to show the "no longer exists" copy. This is the subset of `cannotResolveTarget`
  // where the flat list has DEFINITIVELY arrived, so the row is known absent rather than merely
  // unresolved. Gating on readiness stops the copy flashing mid-load and stops it lying when
  // the list simply failed to load.
  const isStaleMiss = cannotResolveTarget && isAllProvidersReady;

  // Memoized so the blank template keeps a stable identity across renders:
  // useModelProviderForm's reset effect lists `provider.extraHeaders` in its deps, so a fresh
  // `{ ..., extraHeaders: [] }` literal on every render would refire that effect each render →
  // setState → re-render → "Maximum update depth exceeded" and a wiped-out Add form. Keyed on
  // the resolved row (or its absence) and the provider key only.
  const provider: ModelProviderEditorValue = useMemo(
    () =>
      existingRow ?? {
        provider: providerKey,
        enabled: false,
        customKeys: null,
        models: null,
        embeddingsModels: null,
        disabledByDefault: true,
        deploymentMapping: null,
        extraHeaders: [],
      },
    [existingRow, providerKey],
  );

  // Computed before the hook call so it can be passed to the hook.
  const isUsingEnvVars = readsCredentialsFromEnvironment(provider);

  // Reset advanced draft when the *drawer subject* changes — i.e. the user opened the drawer on
  // a different provider row. We intentionally do NOT re-seed on every underlying-value change:
  // a background refetch (window focus, invalidation, concurrent edit in another tab) re-runs
  // this effect and would overwrite the user's in-progress draft + clear their JSON error with
  // no warning. Keying on the row id + the flag preserves typed values across silent refetches.
  const providerId = (provider as { id?: string }).id;

  const providerDefinition =
    modelProvidersRegistry[provider.provider as keyof typeof modelProvidersRegistry];

  const isLlmProvider = providerDefinition?.type === "llm";

  const guidedSave = useGuidedSave({ guided, providerKey: provider.provider, onSaved: onSavedBy });
  const { onSaved } = guidedSave;

  // Only an LLM provider serves the models a Langy conversation can run on,
  // so a credential container for a safety service has nothing to allow.
  const showSkipPermissionsField = isLlmProvider;

  // The provider's own default list, shown as placeholder text so an empty
  // field says what it falls back to rather than looking unset.
  const skipPermissionsPlaceholder = skipListToInput(
    providerDefinition?.langySkipPermissionsModels ?? [],
  );

  const initialAdvancedDraft = useMemo<ModelProviderAdvancedDraft>(
    () => initialDraftFor({ gatewayMenuEnabled, provider }),
    [gatewayMenuEnabled, provider],
  );

  useEffect(() => {
    setAdvancedDraft(initialAdvancedDraft);
    setAdvancedJsonError(null);
    setSkipPermissionsError(null);
    setAdvancedAccordionValue([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gatewayMenuEnabled, providerId]);

  // Controlled accordion state: collapsed by default, but expands
  // automatically when the user clicks Save with malformed JSON so the
  // inline error is actually visible.
  const [advancedAccordionValue, setAdvancedAccordionValue] = useState<string[]>([]);

  // Auto-expand the accordion so the inline error is visible. Save would
  // otherwise stop spinning + the drawer stay open with no visible feedback
  // if the user collapsed the section before save.
  const reportAdvancedJsonError = useCallback((e: unknown) => {
    setAdvancedJsonError(e instanceof Error ? e.message : "Invalid JSON");
    setAdvancedAccordionValue([ADVANCED_ACCORDION_VALUE]);
  }, []);

  const getAdvancedPayload = useCallback(
    (): AdvancedGatewayPayload | null =>
      buildAdvancedPayload({
        advancedDraft,
        gatewayMenuEnabled,
        onJsonError: reportAdvancedJsonError,
        onJsonParsed: () => setAdvancedJsonError(null),
        showSkipPermissionsField,
      }),
    [gatewayMenuEnabled, showSkipPermissionsField, advancedDraft, reportAdvancedJsonError],
  );

  // The server refuses a pattern that does not compile and names the field it
  // came from, so the refusal lands on the textarea and the accordion opens
  // to show it. Everything else keeps the toast.
  const handleSubmitError = useCallback((error: unknown) => {
    const handled = readHandledError(error);
    const message = readSkipPermissionsFieldError(handled?.meta.fieldErrors);
    if (!message) return;
    setSkipPermissionsError(message);
    setAdvancedAccordionValue([ADVANCED_ACCORDION_VALUE]);
  }, []);

  // Use project data as primary source (auto-updates when organization.getAll is invalidated)
  // Effective defaults (project values with fallbacks) are computed inside the hook
  const [state, actions] = useModelProviderForm({
    provider,
    projectId,
    enabledProvidersCount,
    isUsingEnvVars,
    teamId: team?.id,
    organizationId: organization?.id,
    canManageOrganization,
    canManageTeam,
    getAdvancedPayload,
    onError: handleSubmitError,
    onSuccess: () => finishSave({ closeDrawer, onSaved }),
  });

  useApplyGuidedModel({
    guided,
    providerKey: provider.provider,
    chatModel: guidedSave.chatModel,
    registersModel: guidedSave.registersModel,
    state,
    actions,
    storedRow: provider,
  });
  // Only the guided panel names the model up front; the drawer probes without one.
  const chatModel = guidedSave.chatModel;
  const probedModel =
    guided && chatModel ? mappedDeployment({ provider, model: chatModel }) : undefined;

  // Same answer the credential fields render their required markers from.
  const requiredKeys = useRequiredCredentialKeys({
    providerKey: provider.provider,
    displayKeys: state.displayKeys,
    customKeys: state.customKeys,
  });

  // oauth-device providers (codex) credential through the provider's own sign-in flow: the
  // drawer swaps the API-key fields for it, and Save (name / scope edits) skips every API-key
  // validation path, since the sign-in already persisted the credentials server-side. Their
  // model list comes from the registry catalog, so the custom-models section is hidden too.
  const isOAuthDeviceProvider =
    (providerDefinition as { authFlow?: "api-key" | "oauth-device" } | undefined)?.authFlow ===
    "oauth-device";

  const {
    validate: validateApiKey,
    isValidating: isValidatingApiKey,
    validationError: apiKeyValidationError,
    validationErrorCode: apiKeyValidationErrorCode,
    clearError: clearApiKeyError,
  } = useModelProviderApiKeyValidation({
    provider: provider.provider,
    customKeys: state.customKeys,
    model: probedModel,
    projectId,
    organizationId: organization?.id,
    scopes: state.scopes,
  });

  // Shared with onboarding and the Langy model gate, so a refusal is not the
  // end of the road on one surface and a hard block on the next.
  const { probeRequired, recordRefusal, clearRefusal, saveLabel } = useCredentialProbeGate({
    customKeys: state.customKeys,
    model: probedModel,
    resetKey: providerId,
    refusalCode: apiKeyValidationErrorCode,
  });

  const reportRefusal = useEffectEvent((code: string) =>
    onFailed?.({ provider: providerKey, code }),
  );
  useEffect(() => {
    if (apiKeyValidationErrorCode) reportRefusal(apiKeyValidationErrorCode);
  }, [apiKeyValidationErrorCode]);

  const handleSave = useCallback(async () => {
    // Clear previous errors
    setFieldErrors({});
    clearApiKeyError();

    // Check if user entered a new API key
    const userEnteredNewApiKey = hasUserEnteredNewApiKey(state.customKeys);

    // Check if user modified non-API-key fields (like URLs)
    const hasNonApiKeyChanges = hasUserModifiedNonApiKeyFields(state.customKeys, state.initialKeys);

    const credentialErrors = findCredentialFieldErrors({
      displayKeys: state.displayKeys,
      hasNonApiKeyChanges,
      isOAuthDeviceProvider,
      isUsingEnvVars: Boolean(isUsingEnvVars),
      keysSchema: providerDefinition?.keysSchema,
      requiredKeys,
      values: keysForValidation({
        customKeys: state.customKeys,
        storedKeys: provider.customKeys as Record<string, unknown> | null,
        removed: state.removedSecrets,
      }),
    });
    if (credentialErrors) {
      setFieldErrors(credentialErrors);
      return;
    }

    const shouldProbe =
      isLlmProvider && !isOAuthDeviceProvider && userEnteredNewApiKey && probeRequired;
    if (await saveIsBlockedByProbe({ shouldProbe, clearRefusal, recordRefusal, validateApiKey })) {
      return;
    }

    void actions.submit();
  }, [
    probeRequired,
    recordRefusal,
    clearRefusal,
    isLlmProvider,
    isOAuthDeviceProvider,
    isUsingEnvVars,
    providerDefinition,
    requiredKeys,
    state.customKeys,
    state.removedSecrets,
    provider.customKeys,
    state.displayKeys,
    state.initialKeys,
    actions,
    validateApiKey,
    clearApiKeyError,
  ]);

  const isBusy = state.isSaving || isValidatingApiKey;
  const providerName = providerDefinition?.name ?? provider.provider;

  const reportSaveState = useEffectEvent((next: ModelProviderSaveState) =>
    onSaveStateChange?.(next),
  );
  useEffect(() => {
    reportSaveState({ busy: isBusy, label: saveLabel, canSave: !cannotResolveTarget });
  }, [isBusy, saveLabel, cannotResolveTarget]);

  if (guided) {
    return (
      <GuidedProviderForm
        providerKey={provider.provider}
        providerName={providerName}
        apiKeyField={providerDefinition?.apiKey}
        state={state}
        actions={actions}
        guidedSave={guidedSave}
        isOAuthDeviceProvider={isOAuthDeviceProvider}
        isUsingEnvVars={isUsingEnvVars}
        isBusy={isBusy}
        canResolveTarget={!cannotResolveTarget}
        fieldErrors={fieldErrors}
        setFieldErrors={setFieldErrors}
        refusal={apiKeyValidationError ?? state.errors.customKeysRoot}
        refusalCode={apiKeyValidationErrorCode}
        clearRefusal={clearApiKeyError}
        connectLabel={probeRequired ? "Connect" : saveLabel}
        onConnect={() => void handleSave()}
        projectId={project?.id ?? ""}
        onFailed={onFailed}
      />
    );
  }

  if (embedded) {
    return (
      <EmbeddedProviderForm
        provider={provider}
        providerName={embeddedProviderLabel({ providerKey: provider.provider, providerName })}
        isOAuthDeviceProvider={isOAuthDeviceProvider}
        state={state}
        actions={actions}
        azureGatewaySwitch={
          <ApiGatewaySwitch
            actions={actions}
            isLlmProvider={isLlmProvider}
            provider={provider}
            state={state}
          />
        }
        fieldErrors={fieldErrors}
        setFieldErrors={setFieldErrors}
        refusal={apiKeyValidationError}
        clearRefusal={clearApiKeyError}
        isBusy={isBusy}
        canResolveTarget={!cannotResolveTarget}
        saveLabel={saveLabel}
        onSave={() => void handleSave()}
        projectId={project?.id ?? ""}
        onConnected={() => onSaved?.()}
        onFailed={(code) => onFailed?.({ provider: provider.provider, code })}
      />
    );
  }

  const body = (
    <VStack gap={4} align="start" width="full">
      {isStaleMiss && (
        <Text color="red.fg" fontSize="sm">
          This provider configuration no longer exists. It may have been deleted from another
          session.
        </Text>
      )}
      <VStack align="start" width="full" gap={4}>
        <ProviderNameField actions={actions} provider={provider} state={state} />
        <ApiGatewaySwitch
          actions={actions}
          isLlmProvider={isLlmProvider}
          provider={provider}
          state={state}
        />

        <ProviderScopeSection
          state={state}
          actions={actions}
          provider={provider}
          teamId={team?.id}
          teamName={team?.name}
          organizationId={organization?.id}
          organizationName={organization?.name}
          projectId={project?.id}
          projectName={project?.name}
          availableTeams={availableTeamsOf(organization)}
          availableProjects={availableProjectsOf(organization)}
        />

        <ProviderCredentialsArea
          actions={actions}
          apiKeyValidationError={apiKeyValidationError}
          clearApiKeyError={clearApiKeyError}
          closeDrawer={closeDrawer}
          fieldErrors={fieldErrors}
          isOAuthDeviceProvider={isOAuthDeviceProvider}
          onFailed={onFailed}
          onSaved={onSaved}
          organizationId={organizationId}
          projectId={project?.id ?? ""}
          provider={provider}
          setFieldErrors={setFieldErrors}
          state={state}
          toaster={toaster}
        />

        <ProviderModelArea
          actions={actions}
          isLlmProvider={isLlmProvider}
          isOAuthDeviceProvider={isOAuthDeviceProvider}
          provider={provider}
          state={state}
        />

        <ProviderAdvancedArea
          accordionValue={advancedAccordionValue}
          draft={advancedDraft}
          jsonError={advancedJsonError}
          onAccordionValueChange={setAdvancedAccordionValue}
          onDraftChange={(next) => {
            setAdvancedDraft(next);
            setAdvancedJsonError(null);
            setSkipPermissionsError(null);
          }}
          provider={provider}
          showGatewayFields={gatewayMenuEnabled}
          showSkipPermissionsField={showSkipPermissionsField}
          skipPermissionsError={skipPermissionsError}
          skipPermissionsPlaceholder={skipPermissionsPlaceholder}
        />

        {!formId && (
          <SaveProviderButton
            canResolveTarget={!cannotResolveTarget}
            isBusy={isBusy}
            label={saveLabel}
            onSave={handleSave}
          />
        )}
      </VStack>
    </VStack>
  );

  if (!formId) return body;
  return (
    <form
      id={formId}
      style={{ width: "100%" }}
      onSubmit={(event) => {
        event.preventDefault();
        void handleSave();
      }}
    >
      {body}
    </form>
  );
};
