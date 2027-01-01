import {
  HandledError,
  isZodLikeError,
  remediation,
  ValidationError,
} from "@langwatch/handled-error";

import type { ModelRole } from "./catalog/model-feature-registry.ts";
import { ROUTING_HANDLE_RULE } from "./model-provider.ts";

/** Shared refusal needle so error classifier recognizes codex surface enforcement. */
export const CODING_ASSISTANT_SURFACES_ONLY_NEEDLE = "serves the coding-assistant surfaces only";

export const MODEL_NOT_CONFIGURED_CAUSE = "MODEL_NOT_CONFIGURED" as const;

export class ModelNotConfiguredError extends HandledError {
  declare readonly code: "model_not_configured";
  readonly cause = MODEL_NOT_CONFIGURED_CAUSE;

  readonly featureKey: string;
  readonly role: ModelRole;
  readonly featureDisplayName: string;
  readonly projectId: string;

  constructor({
    featureKey,
    role,
    featureDisplayName,
    projectId,
  }: {
    featureKey: string;
    role: ModelRole;
    featureDisplayName: string;
    projectId: string;
  }) {
    super(
      "model_not_configured",
      `No model configured for "${featureKey}" (role: ${role}, project: ${projectId}).`,
      { httpStatus: 400, meta: { featureKey, role, featureDisplayName, projectId } },
    );
    this.name = "ModelNotConfiguredError";
    this.featureKey = featureKey;
    this.role = role;
    this.featureDisplayName = featureDisplayName;
    this.projectId = projectId;
  }

  toResponseBody(): {
    code: typeof MODEL_NOT_CONFIGURED_CAUSE;
    featureKey: string;
    featureDisplayName: string;
    role: ModelRole;
    projectId: string;
  } {
    return {
      code: this.cause,
      featureKey: this.featureKey,
      featureDisplayName: this.featureDisplayName,
      role: this.role,
      projectId: this.projectId,
    };
  }
}

export const MODEL_PROVIDER_DISABLED_CAUSE = "MODEL_PROVIDER_DISABLED" as const;

export type ModelProviderResolvedAlternate = {
  scope: "project" | "team" | "organization";
  model: string;
  providerKey: string;
  providerEnabled: boolean;
};

export class ModelProviderDisabledError extends HandledError {
  declare readonly code: "model_provider_disabled";
  readonly cause = MODEL_PROVIDER_DISABLED_CAUSE;

  readonly featureKey: string;
  readonly featureDisplayName: string;
  readonly role: ModelRole;
  readonly projectId: string;
  readonly resolvedScope: "project" | "team" | "organization";
  readonly resolvedModel: string;
  readonly providerKey: string;
  readonly alternate: ModelProviderResolvedAlternate | null;

  constructor({
    featureKey,
    featureDisplayName,
    role,
    projectId,
    resolvedScope,
    resolvedModel,
    providerKey,
    alternate,
  }: {
    featureKey: string;
    featureDisplayName: string;
    role: ModelRole;
    projectId: string;
    resolvedScope: "project" | "team" | "organization";
    resolvedModel: string;
    providerKey: string;
    alternate: ModelProviderResolvedAlternate | null;
  }) {
    super(
      "model_provider_disabled",
      `Model "${resolvedModel}" is configured at ${resolvedScope} scope for "${featureKey}", but its provider "${providerKey}" is currently disabled.`,
      {
        httpStatus: 400,
        meta: {
          featureKey,
          featureDisplayName,
          role,
          projectId,
          resolvedScope,
          resolvedModel,
          providerKey,
          alternate,
        },
      },
    );
    this.name = "ModelProviderDisabledError";
    this.featureKey = featureKey;
    this.featureDisplayName = featureDisplayName;
    this.role = role;
    this.projectId = projectId;
    this.resolvedScope = resolvedScope;
    this.resolvedModel = resolvedModel;
    this.providerKey = providerKey;
    this.alternate = alternate;
  }

  toResponseBody(): {
    code: typeof MODEL_PROVIDER_DISABLED_CAUSE;
    featureKey: string;
    featureDisplayName: string;
    role: ModelRole;
    projectId: string;
    resolvedScope: "project" | "team" | "organization";
    resolvedModel: string;
    providerKey: string;
    alternate: ModelProviderResolvedAlternate | null;
  } {
    return {
      code: this.cause,
      featureKey: this.featureKey,
      featureDisplayName: this.featureDisplayName,
      role: this.role,
      projectId: this.projectId,
      resolvedScope: this.resolvedScope,
      resolvedModel: this.resolvedModel,
      providerKey: this.providerKey,
      alternate: this.alternate,
    };
  }
}

export class ModelRestrictedForFeatureError extends HandledError {
  declare readonly code: "model_restricted_for_feature";

  readonly featureKey: string;
  readonly role: ModelRole;
  readonly featureDisplayName: string;
  readonly projectId: string;
  readonly restrictedModels: readonly string[];

  constructor(input: {
    featureKey: string;
    role: ModelRole;
    featureDisplayName: string;
    projectId: string;
    restrictedModels: readonly string[];
  }) {
    const { featureKey, role, featureDisplayName, projectId, restrictedModels } = input;
    const restrictedModel = restrictedModels[0] ?? "restricted model";
    super(
      "model_restricted_for_feature",
      `"${restrictedModel}" ${CODING_ASSISTANT_SURFACES_ONLY_NEEDLE} and cannot be the model for "${featureKey}".`,
      {
        httpStatus: 400,
        // The project chose a model its licence keeps off this feature; the
        // fix is a settings change, so it is never an incident of ours.
        fault: "customer",
        meta: { featureKey, role, featureDisplayName, projectId, restrictedModels },
      },
    );
    this.name = "ModelRestrictedForFeatureError";
    this.featureKey = featureKey;
    this.role = role;
    this.featureDisplayName = featureDisplayName;
    this.projectId = projectId;
    this.restrictedModels = restrictedModels;
  }
}

/**
 * Same licence rule as {@link ModelRestrictedForFeatureError}, caught at execution
 * instead of selection — a separate code because the remedy differs (a saved value
 * predating the restriction, not a feature default to change).
 */
export class ModelRestrictedForExecutionError extends HandledError {
  declare readonly code: "model_restricted_for_execution";

  readonly model: string;
  readonly provider: string | null;
  readonly featureKey: string | null;

  constructor(input: { model: string; provider: string | null; featureKey?: string }) {
    const featureKey = input.featureKey ?? null;
    super(
      "model_restricted_for_execution",
      // Two wordings, because the two paths know different things. The
      // gateway is running one named feature; the litellm path is preparing
      // parameters and knows only that this is not a coding-assistant
      // surface. Both are pinned by the scenario classifier's tests.
      featureKey
        ? `"${input.model}" ${CODING_ASSISTANT_SURFACES_ONLY_NEEDLE} and cannot run "${featureKey}".`
        : `"${input.model}" ${CODING_ASSISTANT_SURFACES_ONLY_NEEDLE} and cannot run workflows, evaluations or the playground.`,
      {
        httpStatus: 400,
        // Same licence rule as the selection-time refusal: a settings change
        // on the customer's side, never an incident of ours.
        fault: "customer",
        meta: {
          model: input.model,
          provider: input.provider,
          ...(featureKey ? { featureKey } : {}),
        },
      },
    );
    this.name = "ModelRestrictedForExecutionError";
    this.model = input.model;
    this.provider = input.provider;
    this.featureKey = featureKey;
  }
}

/**
 * A model this process has no road to execute: a codex model where no gateway handle was
 * composed. Permanent, so background callers stop instead of retrying it.
 */
export class ModelExecutionUnavailableError extends HandledError {
  declare readonly code: "model_execution_unavailable";

  readonly model: string;
  readonly featureKey: string;

  constructor(input: { model: string; featureKey: string }) {
    super(
      "model_execution_unavailable",
      `"${input.model}" cannot be executed by this process for "${input.featureKey}".`,
      {
        httpStatus: 400,
        // The remedy is a settings change (another model for this feature), and no retry helps.
        fault: "customer",
        meta: { model: input.model, featureKey: input.featureKey },
      },
    );
    this.name = "ModelExecutionUnavailableError";
    this.model = input.model;
    this.featureKey = input.featureKey;
  }
}

/**
 * A named model whose provider this project has not added, or has turned off. Distinct from
 * `model_provider_disabled`, which carries the cascade scope its swap toast reads.
 */
export class ModelProviderUnavailableError extends HandledError {
  declare readonly code: "model_provider_unavailable";

  constructor(input: { providerKey: string; reason: "not_configured" | "disabled" }) {
    super(
      "model_provider_unavailable",
      input.reason === "disabled"
        ? `Model provider "${input.providerKey}" is configured but disabled.`
        : `Model provider "${input.providerKey}" is not configured for this project.`,
      {
        httpStatus: 400,
        // The project's provider settings decide it: a settings change fixes it, no retry does.
        fault: "customer",
        meta: { reason: input.reason },
        ...remediation("model_provider_unavailable"),
      },
    );
    this.name = "ModelProviderUnavailableError";
  }
}

/** Refusals no retry can fix: project settings or a provider's content filter decide them. */
const PERMANENT_AI_CALL_CODES: ReadonlySet<string> = new Set([
  "ai_content_filtered",
  "model_execution_unavailable",
  "model_not_configured",
  "model_provider_disabled",
  "model_provider_unavailable",
  "model_restricted_for_execution",
  "model_restricted_for_feature",
]);

/**
 * Whether an AI call failed for a reason no retry can fix: a configuration refusal, or a
 * provider rejection (`ai_call_failed`, not retryable) anywhere in the reason chain.
 */
export function isPermanentAiCallFailure(error: unknown): boolean {
  if (!HandledError.isHandled(error)) return false;
  if (PERMANENT_AI_CALL_CODES.has(error.code)) return true;
  if (error.code === "ai_call_failed" && !error.retryable) return true;

  return error.reasons.some(isPermanentAiCallFailure);
}

export class ModelProviderNotFoundError extends HandledError {
  declare readonly code: "model_provider_not_found";

  constructor() {
    super("model_provider_not_found", "Model provider not found", {
      httpStatus: 404,
      fault: "customer",
    });
    this.name = "ModelProviderNotFoundError";
  }
}

/** A write naming a provider by string where the organization holds several rows of it. */
export class ModelProviderAmbiguousError extends HandledError {
  declare readonly code: "model_provider_ambiguous";

  constructor(input: { provider: string; ids: string[] }) {
    super(
      "model_provider_ambiguous",
      "This organization has more than one model provider of this kind. Name the one to update by its id.",
      { meta: input, httpStatus: 409, fault: "customer" },
    );
    this.name = "ModelProviderAmbiguousError";
  }
}

/** A provider row that stores no custom keys, asked for them by a peer that needs one. */
export class ModelProviderCustomKeysMissingError extends HandledError {
  declare readonly code: "model_provider_custom_keys_missing";

  constructor() {
    super("model_provider_custom_keys_missing", "This model provider has no stored credentials", {
      httpStatus: 404,
      fault: "customer",
    });
    this.name = "ModelProviderCustomKeysMissingError";
  }
}

export class ModelProviderInvalidError extends HandledError {
  declare readonly code: "model_provider_invalid";

  /** `endpoint_not_allowed` never says why (the reason is logged); a malformed URL says so. */
  constructor(
    message = "Invalid model provider",
    reason?: "endpoint_not_allowed" | "endpoint_invalid_url",
  ) {
    super("model_provider_invalid", message, {
      httpStatus: 400,
      fault: "customer",
      ...(reason ? { meta: { reason } } : {}),
    });
    this.name = "ModelProviderInvalidError";
  }
}

export class ModelProviderScopesRequiredError extends HandledError {
  declare readonly code: "model_provider_scopes_required";

  constructor() {
    super(
      "model_provider_scopes_required",
      "A model provider created without a project must declare its scopes",
      { httpStatus: 400, fault: "customer" },
    );
    this.name = "ModelProviderScopesRequiredError";
  }
}

export class ModelProviderAnchorRequiredError extends HandledError {
  declare readonly code: "model_provider_anchor_required";

  constructor(requires: "project_or_organization" | "project") {
    super(
      "model_provider_anchor_required",
      "Say which project or organization this model provider applies to.",
      { meta: { requires }, httpStatus: 400, fault: "customer" },
    );
    this.name = "ModelProviderAnchorRequiredError";
  }
}

export class ModelProviderScopeForbiddenError extends HandledError {
  declare readonly code: "model_provider_scope_forbidden";

  constructor(input: { scopeType: string; requiredPermission: string }) {
    super(
      "model_provider_scope_forbidden",
      "You don't have permission to manage model providers here.",
      { meta: input, httpStatus: 403, fault: "customer" },
    );
    this.name = "ModelProviderScopeForbiddenError";
  }
}

export class ModelProviderDeprecatedError extends HandledError {
  declare readonly code: "model_provider_deprecated";

  constructor(input: { provider: string; replacement?: string }) {
    super("model_provider_deprecated", "This model provider is no longer available to add.", {
      meta: input.replacement
        ? { provider: input.provider, replacement: input.replacement }
        : { provider: input.provider },
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "ModelProviderDeprecatedError";
  }
}

/** A create, or a change of model, that names a model its provider already shut down. */
export class ModelShutDownError extends HandledError {
  declare readonly code: "model_shut_down";

  constructor({
    message,
    ...meta
  }: {
    message: string;
    model: string;
    shutDownOn: string;
    replacement?: string;
  }) {
    super("model_shut_down", message, {
      meta,
      httpStatus: 422,
      fault: "customer",
      ...remediation("model_shut_down"),
    });
    this.name = "ModelShutDownError";
  }
}

export class ModelProviderRoutingHandleInvalidError extends HandledError {
  declare readonly code: "model_provider_routing_handle_invalid";

  constructor(input: { handle: string; problem: "shape" | "reserved" }) {
    super(
      "model_provider_routing_handle_invalid",
      input.problem === "reserved"
        ? "That routing handle already names a provider type, so requests using it would be ambiguous. Choose a different name."
        : `That routing handle is not a valid name. ${ROUTING_HANDLE_RULE}`,
      { meta: input, httpStatus: 400, fault: "customer" },
    );
    this.name = "ModelProviderRoutingHandleInvalidError";
  }
}

export class ModelProviderRoutingHandleTakenError extends HandledError {
  declare readonly code: "model_provider_routing_handle_taken";

  constructor(input: { handle: string }) {
    super(
      "model_provider_routing_handle_taken",
      "Another model provider in this organization already uses that routing handle. Choose a different name.",
      { meta: input, httpStatus: 409, fault: "customer" },
    );
    this.name = "ModelProviderRoutingHandleTakenError";
  }
}

export class ModelProviderTestRateLimitedError extends HandledError {
  declare readonly code: "model_provider_test_rate_limited";

  constructor(input: { retryAfterSeconds: number }) {
    super(
      "model_provider_test_rate_limited",
      "Too many connection tests. Wait a moment and try again.",
      { meta: input, httpStatus: 429, fault: "customer" },
    );
    this.name = "ModelProviderTestRateLimitedError";
  }
}

/** A header sent without a value that names no stored header to keep the value of. */
export class ModelProviderHeaderValueRequiredError extends HandledError {
  declare readonly code: "model_provider_header_value_required";

  constructor({ provider, header }: { provider: string; header: string }) {
    super(
      "model_provider_header_value_required",
      `The extra header "${header}" has no value and names no stored header to keep one from. Send its value, or name the stored header in storedKey.`,
      {
        meta: { provider, header },
        httpStatus: 400,
        fault: "customer",
        ...remediation("model_provider_header_value_required"),
      },
    );
    this.name = "ModelProviderHeaderValueRequiredError";
  }
}

/** A save with a new endpoint, project or location that keeps a secret it did not retype. */
export class ModelProviderKeyRequiredForNewEndpointError extends HandledError {
  declare readonly code: "model_provider_key_required_for_new_endpoint";

  constructor({ provider }: { provider: string }) {
    super(
      "model_provider_key_required_for_new_endpoint",
      "This save moves the provider to a new endpoint, project or location, and a stored key or header value is only sent to the one it was saved with. Send the key and header values again with the change, or remove them.",
      {
        meta: { provider },
        httpStatus: 400,
        fault: "customer",
        ...remediation("model_provider_key_required_for_new_endpoint"),
      },
    );
    this.name = "ModelProviderKeyRequiredForNewEndpointError";
  }
}

/** A provider switched on with no credential it could reach: every call it serves would fail. */
export class ModelProviderCredentialsRequiredError extends HandledError {
  declare readonly code: "model_provider_credentials_required";

  constructor({ provider }: { provider: string }) {
    super(
      "model_provider_credentials_required",
      "This provider can't be switched on without credentials. Add them and save again.",
      {
        meta: { provider },
        httpStatus: 400,
        fault: "customer",
        ...remediation("model_provider_credentials_required"),
      },
    );
    this.name = "ModelProviderCredentialsRequiredError";
  }
}

export class ModelProviderCredentialsUnreadableError extends HandledError {
  declare readonly code: "model_provider_credentials_unreadable";

  constructor(provider: string) {
    super(
      "model_provider_credentials_unreadable",
      "The credentials stored for this provider cannot be read, so this save would replace them with nothing. Type a new credential and save again.",
      { meta: { provider }, httpStatus: 400, fault: "customer" },
    );
    this.name = "ModelProviderCredentialsUnreadableError";
  }
}

/**
 * A pattern that doesn't compile matches nothing, so storing it would silently leave
 * the operator's model untrusted; the whole save is refused instead. `meta.fieldErrors`
 * routes the refusal onto the drawer's textarea rather than a toast.
 */
export class ModelProviderSkipPermissionsPatternInvalidError extends HandledError {
  declare readonly code: "model_provider_skip_permissions_pattern_invalid";

  constructor({ line, pattern }: { line: number; pattern: string }) {
    super(
      "model_provider_skip_permissions_pattern_invalid",
      `Line ${line} of the allowed models list is not a valid pattern.`,
      {
        meta: {
          line,
          pattern,
          fieldErrors: {
            langySkipPermissionsModels: [`Line ${line} is not a valid pattern.`],
          },
        },
        httpStatus: 400,
        fault: "customer",
      },
    );
    this.name = "ModelProviderSkipPermissionsPatternInvalidError";
  }
}

export class ModelDefaultNotFoundError extends HandledError {
  declare readonly code: "model_default_not_found";

  constructor() {
    super("model_default_not_found", "Model default not found", {
      httpStatus: 404,
      fault: "customer",
    });
    this.name = "ModelDefaultNotFoundError";
  }
}

export class ModelDefaultScopeForbiddenError extends HandledError {
  declare readonly code: "model_default_scope_forbidden";

  constructor(input: { scopeType: string; requiredPermission: string }) {
    super(
      "model_default_scope_forbidden",
      "You don't have permission to manage default models here.",
      { meta: input, httpStatus: 403, fault: "customer" },
    );
    this.name = "ModelDefaultScopeForbiddenError";
  }
}

/**
 * A project-scoped key with no user attached to check permission for. 403 not 401 —
 * the request IS authenticated, it just names nobody, and 401 would send a caller to
 * inspect a working key.
 */
export class ModelDefaultUserKeyRequiredError extends HandledError {
  declare readonly code: "model_default_user_key_required";

  constructor() {
    super(
      "model_default_user_key_required",
      "Default models are set per user, and this API key is not tied to one. Use a user API key, or change the default in settings.",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "ModelDefaultUserKeyRequiredError";
  }
}

/** Keeps the established default-model validation envelope at the service boundary. */
export class ModelDefaultValidationError extends HandledError {
  declare readonly code: "validation_error";

  constructor(message: string) {
    super("validation_error", message, { httpStatus: 422, fault: "customer" });
    this.name = "ModelDefaultValidationError";
  }
}

export class ModelCostNotFoundError extends HandledError {
  declare readonly code: "model_cost_not_found";

  constructor() {
    super("model_cost_not_found", "Model cost not found", {
      httpStatus: 404,
      fault: "customer",
    });
    this.name = "ModelCostNotFoundError";
  }
}

/**
 * The cost-rule preview was asked for on a process that composed no span
 * reader. It says so rather than answering "no matching spans", which would
 * talk somebody out of a rule that works.
 */
export class ModelCostPreviewUnavailableError extends HandledError {
  declare readonly code: "service_unavailable";

  constructor() {
    super("service_unavailable", "This part of the product is not available on this deployment", {
      httpStatus: 503,
      fault: "platform",
      meta: { capability: "the cost rule's span preview" },
    });
    this.name = "ModelCostPreviewUnavailableError";
  }
}

/** The provider positively identified the credential itself as wrong. */
export class ProviderKeyInvalidError extends HandledError {
  constructor({ provider }: { provider: string }) {
    super("provider_key_invalid", `${provider} rejected the API key`, {
      fault: "customer",
      httpStatus: 400,
      meta: { provider },
    });
  }
}

/** The credential is fine; the API it needs is switched off for its project. */
export class ProviderServiceDisabledError extends HandledError {
  constructor({ provider }: { provider: string }) {
    super("provider_service_disabled", `${provider} reports the required API is not enabled`, {
      fault: "customer",
      httpStatus: 403,
      meta: { provider },
      tips: [
        "Enable the Generative Language API in the Google Cloud console.",
        "Or configure a Vertex AI provider, which uses service-account credentials.",
      ],
    });
  }
}

/**
 * The credential exists but its own restrictions refuse this call.
 */
export class ProviderKeyRestrictedError extends HandledError {
  constructor({
    provider,
    reason,
    googleDoor,
  }: {
    provider: string;
    reason: string;
    /**
     * Which Google door refused — the same `API_KEY_SERVICE_BLOCKED` reason means
     * opposite remediations on the two doors (fill in the project/location pair vs
     * clear it), so the presentation registry branches on this.
     */
    googleDoor?: "gemini-api" | "agent-platform";
  }) {
    super("provider_key_restricted", `${provider} refused the API key (${reason})`, {
      fault: "customer",
      httpStatus: 403,
      meta: { provider, reason, ...(googleDoor ? { googleDoor } : {}) },
      tips: ["Adjust the key's restrictions in the Google Cloud console."],
    });
  }
}

/**
 * The provider answered, refused, and did not say anything we can map.
 */
export class ProviderRefusedError extends HandledError {
  constructor({ provider, status }: { provider: string; status: number }) {
    super("provider_refused", `${provider} refused the credential check with ${status}`, {
      fault: "provider",
      httpStatus: 502,
      meta: { provider, status },
    });
  }
}

/** The key and endpoint answered, but no deployment by this name lives there. */
export class ProviderDeploymentNotFoundError extends HandledError {
  constructor({ provider, deployment }: { provider: string; deployment: string }) {
    super("provider_deployment_not_found", `${provider} has no deployment named ${deployment}`, {
      fault: "customer",
      httpStatus: 400,
      meta: { provider, deployment },
    });
  }
}

/** The account behind the credential cannot pay for a call. */
export class ProviderOutOfCreditError extends HandledError {
  constructor({ provider }: { provider: string }) {
    super("provider_out_of_credit", `${provider} reports no credit left on the account`, {
      fault: "customer",
      httpStatus: 402,
      meta: { provider },
    });
  }
}

/** The plan behind the credential is over its allowance for now. */
export class ProviderUsageLimitError extends HandledError {
  constructor({ provider }: { provider: string }) {
    super(
      "provider_usage_limit_reached",
      `${provider} reports the plan's usage limit was reached`,
      {
        fault: "customer",
        httpStatus: 429,
        meta: { provider },
      },
    );
  }
}

/** There was no credential to check — nothing stored, nothing in the env. */
export class ProviderKeyMissingError extends HandledError {
  constructor({ provider }: { provider: string }) {
    super("provider_key_missing", `No API key stored for ${provider}`, {
      fault: "customer",
      httpStatus: 400,
      meta: { provider },
    });
  }
}

/**
 * The endpoint answered with a redirect, and we will not follow it.
 */
export class ProviderEndpointRedirectedError extends HandledError {
  constructor({ provider }: { provider: string }) {
    super(
      "provider_endpoint_redirected",
      `The endpoint configured for ${provider} redirects elsewhere`,
      {
        fault: "customer",
        httpStatus: 400,
        meta: { provider },
        tips: [
          "Point the base URL at the address the provider actually serves.",
          "An http:// URL that redirects to https:// is the usual cause.",
        ],
      },
    );
    this.name = "ProviderEndpointRedirectedError";
  }
}

/**
 * Why the instance's outbound policy refused a base URL: read by the server to tell a refusal from
 * a network failure, and logged. Never put on an error, so a caller cannot learn which it was.
 */
export type ProviderEndpointRefusal =
  | "metadata_endpoint"
  | "cloud_internal_domain"
  | "on_premise_domain"
  | "private_address"
  | "unresolvable_host"
  | "invalid_url";

/**
 * The base URL was refused before anything was sent, so nothing was learned about the key. A
 * policy refusal carries no reason (an unresolvable name and a private one read the same); only
 * `invalid_url`, which is about what was written, names itself.
 */
export class ProviderEndpointRefusedError extends HandledError {
  constructor({ provider, refusal }: { provider: string; refusal?: "invalid_url" }) {
    super(
      "provider_endpoint_refused",
      `The base URL configured for ${provider} is refused by this instance's outbound policy`,
      {
        fault: "customer",
        httpStatus: 400,
        meta: { provider, ...(refusal ? { refusal } : {}) },
        ...remediation("provider_endpoint_refused"),
      },
    );
    this.name = "ProviderEndpointRefusedError";
  }
}

/**
 * The probe never reached the provider, so nothing was learned about the key.
 */
export class ProviderUnreachableError extends HandledError {
  constructor({
    provider,
    hasConfigurableEndpoint,
  }: {
    provider: string;
    hasConfigurableEndpoint: boolean;
  }) {
    const tips = hasConfigurableEndpoint
      ? ["Check your network connection.", "Check the base URL is correct and reachable."]
      : ["Check your network connection."];

    super("provider_unreachable", `Could not reach ${provider} to check the API key`, {
      fault: "provider",
      httpStatus: 502,
      // `hasConfigurableEndpoint` is in `meta` because the registry entry
      // branches on it: only some providers have a base URL there is any
      // point telling someone to check.
      meta: { provider, hasConfigurableEndpoint },
      tips,
    });
  }
}

/** Why a Codex sign-in or refresh failed; the presentation copy branches on it. */
export type CodexAuthFailureKind =
  | "http"
  | "malformed"
  | "timed_out"
  | "refresh_rejected"
  | "sign_in_expired"
  | "sign_in_denied"
  | "account_mismatch"
  | "email_unconfirmed"
  | "rate_limited";

/** The kinds the customer ends by signing in again, rather than an OpenAI fault. */
const CUSTOMER_CODEX_FAILURES: ReadonlySet<CodexAuthFailureKind> = new Set([
  "sign_in_expired",
  "sign_in_denied",
  "account_mismatch",
  "email_unconfirmed",
  "rate_limited",
]);

const CODEX_FAILURE_STATUS: Partial<Record<CodexAuthFailureKind, number>> = {
  refresh_rejected: 401,
  sign_in_expired: 400,
  sign_in_denied: 403,
  account_mismatch: 403,
  email_unconfirmed: 403,
  rate_limited: 429,
};

/** HandledError so the sign-in UI shows `message` verbatim without logging an unhandled 500. */
export class CodexAuthError extends HandledError {
  /** The issuer's HTTP status for kind "http" — what separates an OAuth
   *  rejection (4xx + error body) from a retryable outage (5xx, network). */
  public readonly status?: number;

  constructor(
    public readonly kind: CodexAuthFailureKind,
    message: string,
    options?: { status?: number },
  ) {
    super("codex_auth_failed", message, {
      meta: { kind },
      fault: CUSTOMER_CODEX_FAILURES.has(kind) ? "customer" : "provider",
      httpStatus: CODEX_FAILURE_STATUS[kind] ?? 502,
    });
    this.name = "CodexAuthError";
    this.status = options?.status;
  }
}

/**
 * Legacy wire-format discriminator carried on the tRPC `data.cause` sidecar.
 * @deprecated NOT the error's code — the code is `ai_call_failed`, which is
 */
export const AI_CALL_FAILED_CAUSE = "AI_CALL_FAILED" as const;

/**
 * Thrown when a downstream AI call fails for a reason that is NOT "no model is configured"
 * — the provider returned 401 on a stale key, the registered custom model id no longer
 * exists, the SDK threw parsing a malformed response.
 */
export class AiCallFailedError extends HandledError {
  declare readonly code: "ai_call_failed";

  /**
   * @deprecated The legacy alias of `code` — see {@link AI_CALL_FAILED_CAUSE}.
   */
  public readonly cause = AI_CALL_FAILED_CAUSE;

  readonly featureKey: string;
  readonly role: ModelRole;
  readonly featureDisplayName: string;
  readonly #originalErrorMessage: string;
  /** The model that ran, when the caller resolved one: "openai/gpt-6.2-sol". */
  readonly model: string | undefined;
  /** What the call cost when the model answered and the answer was refused; for our own books. */
  readonly costUsd: number | undefined;
  /** The HTTP status the provider answered; for the log, never for the customer. */
  readonly providerStatus: number | undefined;

  constructor({
    featureKey,
    role,
    featureDisplayName,
    originalErrorMessage,
    retryable = true,
    model,
    costUsd,
    providerStatus,
    reasons,
  }: {
    featureKey: string;
    role: ModelRole;
    featureDisplayName: string;
    originalErrorMessage: string;
    /** False when the provider refused the request itself (a 4xx): a retry gets the same answer. */
    retryable?: boolean;
    model?: string;
    costUsd?: number;
    providerStatus?: number;
    /** The wrapped failure, so a handled cause keeps its code on the chain. */
    reasons?: readonly Error[];
  }) {
    super("ai_call_failed", `AI call failed for "${featureKey}".`, {
      httpStatus: 400,
      fault: "provider",
      retryable,
      ...(reasons ? { reasons } : {}),
      // Read by the missing-model/AI-failure toast surface. Carried on the
      // handled payload (not only on the legacy `data.cause` sidecar) so the
      // bespoke `aiCallFailedCause` block in `trpc.ts` can be deleted without
      // the toast losing the feature it is talking about.
      meta: { featureKey, role, featureDisplayName },
    });
    this.name = "AiCallFailedError";
    this.featureKey = featureKey;
    this.role = role;
    this.featureDisplayName = featureDisplayName;
    this.#originalErrorMessage = originalErrorMessage;
    this.model = model;
    this.costUsd = costUsd;
    this.providerStatus = providerStatus;
  }

  /**
   * The provider's / SDK's own sentence. It can quote the request, so it is no field of the
   * error: a logger writes every field.
   */
  get originalErrorMessage(): string {
    return this.#originalErrorMessage;
  }

  /** Never `originalErrorMessage`: a provider's text can echo a key, and the key may be ours. */
  toResponseBody(): {
    code: typeof AI_CALL_FAILED_CAUSE;
    featureKey: string;
    featureDisplayName: string;
    role: ModelRole;
  } {
    return {
      code: this.cause,
      featureKey: this.featureKey,
      featureDisplayName: this.featureDisplayName,
      role: this.role,
    };
  }
}

const TIMEOUT_NAMES: ReadonlySet<string> = new Set(["TimeoutError", "AbortError"]);

/**
 * An answer outside the schema: a Zod error where the model answers through a tool (Anthropic and
 * Bedrock), the model library's own error where it is asked for JSON (every other provider).
 */
function isInvalidAnswer(error: unknown): boolean {
  if (isZodLikeError(error)) return true;
  return error instanceof Error && error.name === "AI_NoObjectGeneratedError";
}

/** The provider's failure, a timeout or an invalid answer; anything else is LangWatch's own. */
function isModelFailure(error: unknown): boolean {
  if (isZodLikeError(error)) return true;
  if (!(error instanceof Error)) return false;
  // The model library names every error it throws with this prefix.
  return error.name.startsWith("AI_") || TIMEOUT_NAMES.has(error.name);
}

/** A provider's own refusal (a 4xx) says it is not retryable; a timeout or outage is. */
function isRetryableFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return true;
  // Out of retries, the library wraps the last attempt's error.
  if ("lastError" in error) return isRetryableFailure(error.lastError);
  return !("isRetryable" in error) || error.isRetryable !== false;
}

/**
 * What a failed `generateStructured` is thrown as: the model's failure as `AiCallFailedError`,
 * retryable unless the provider refused or the answer missed the schema. A handled error, or one
 * of LangWatch's own, comes back as it is.
 */
export function structuredFailureOf({
  error,
  feature,
  invalidAnswer,
}: {
  error: unknown;
  feature: Readonly<{ featureKey: string; role: ModelRole; featureDisplayName: string }>;
  /** The sentence for an answer outside the schema. */
  invalidAnswer: string;
}): unknown {
  if (error instanceof HandledError || !isModelFailure(error)) return error;
  const isInvalid = isInvalidAnswer(error);
  const reason = error instanceof Error ? error.message : String(error);
  return new AiCallFailedError({
    ...feature,
    originalErrorMessage: (isInvalid ? invalidAnswer : reason).split("\n")[0]!.slice(0, 600),
    retryable: !isInvalid && isRetryableFailure(error),
    ...(error instanceof Error ? { reasons: [error] } : {}),
  });
}

/**
 * The provider's content filter refused the text it was asked to work on (Azure answers 400
 * `content_filter`). The model settings are fine and a retry gets the same answer.
 */
export const AI_CONTENT_FILTERED_CAUSE = "AI_CONTENT_FILTERED" as const;

export class AiContentFilteredError extends HandledError {
  declare readonly code: "ai_content_filtered";
  readonly cause = AI_CONTENT_FILTERED_CAUSE;
  readonly featureKey: string;
  readonly role: ModelRole;
  readonly featureDisplayName: string;
  /** The model that ran, when the caller resolved one: "openai/gpt-6.2-sol". */
  readonly model: string | undefined;

  constructor({
    featureKey,
    role,
    featureDisplayName,
    model,
  }: {
    featureKey: string;
    role: ModelRole;
    featureDisplayName: string;
    model?: string;
  }) {
    super("ai_content_filtered", `The provider's content filter refused "${featureKey}".`, {
      httpStatus: 422,
      fault: "provider",
      retryable: false,
      meta: { featureKey, role, featureDisplayName },
      ...remediation("ai_content_filtered"),
    });
    this.name = "AiContentFilteredError";
    this.featureKey = featureKey;
    this.role = role;
    this.featureDisplayName = featureDisplayName;
    this.model = model;
  }

  /** Read by the global model-failure interceptor, so a caller with no onError still reports it. */
  toResponseBody(): {
    code: typeof AI_CONTENT_FILTERED_CAUSE;
    featureKey: string;
    featureDisplayName: string;
    role: ModelRole;
  } {
    return {
      code: this.cause,
      featureKey: this.featureKey,
      featureDisplayName: this.featureDisplayName,
      role: this.role,
    };
  }
}

/**
 * A judge message carries media the catalogue says the model cannot read. Refused before the
 * call, so the provider never bills a prompt it would answer with an error or a guess.
 */
export class ModelInputUnsupportedError extends HandledError {
  declare readonly code: "model_input_unsupported";

  constructor({
    model,
    kinds,
    mediaTypes = [],
  }: {
    model: string;
    kinds: readonly ("image" | "audio")[];
    /** Media types no model can be sent through this path, such as an ogg audio clip. */
    mediaTypes?: readonly string[];
  }) {
    super("model_input_unsupported", `"${model}" does not read ${kinds.join(" or ")} input.`, {
      httpStatus: 400,
      fault: "customer",
      retryable: false,
      meta: {
        model,
        kinds: [...kinds],
        ...(mediaTypes.length > 0 ? { mediaTypes: [...mediaTypes] } : {}),
      },
      ...remediation("model_input_unsupported"),
    });
    this.name = "ModelInputUnsupportedError";
  }
}

/** An evaluator's model setting names a provider or model this project cannot run it with. */
export class EvaluatorConfigError extends HandledError {
  declare readonly code: "evaluator_config_error";

  constructor(
    message: string,
    options: {
      meta?: Record<string, unknown>;
      reasons?: readonly Error[];
    } = {},
  ) {
    super("evaluator_config_error", message, {
      httpStatus: 422,
      // `fault` decides whether evaluation processing reports a skip or an error.
      fault: "customer",
      ...remediation("evaluator_config_error"),
      ...options,
    });
    this.name = "EvaluatorConfigError";
  }
}

/** A private endpoint or binding the caller's organization does not hold (ADR-203). */
export class PrivateModelEndpointNotFoundError extends HandledError {
  declare readonly code: "private_model_endpoint_not_found";

  constructor() {
    super("private_model_endpoint_not_found", "Private endpoint not found", {
      httpStatus: 404,
      fault: "customer",
    });
    this.name = "PrivateModelEndpointNotFoundError";
  }
}

/**
 * The organization bound private endpoints, but this deployment holds no key to sign them for the
 * engine (ADR-203). The call is refused rather than sent to a bound hostname through DNS.
 */
export class PrivateModelEndpointsUnavailableError extends HandledError {
  declare readonly code: "private_model_endpoints_unavailable";

  constructor() {
    super(
      "private_model_endpoints_unavailable",
      "Calls through your organization's private endpoints are not available on this deployment",
      { httpStatus: 503, fault: "platform" },
    );
    this.name = "PrivateModelEndpointsUnavailableError";
  }
}

/** A private endpoint or binding field that cannot be saved; `field` names it (ADR-203). */
export class PrivateModelEndpointInvalidError extends ValidationError {
  constructor({
    field,
    reason,
  }: {
    field: "hostname" | "addresses" | "port" | "name" | "region";
    reason: string;
  }) {
    super(reason, { meta: { fieldErrors: { [field]: [reason] } } });
    this.name = "PrivateModelEndpointInvalidError";
  }
}

/**
 * An embeddings call that failed after some of its batches answered and were metered: `cause`
 * is the failure, `costUsd` what the answered batches cost, so the caller can count that spend.
 */
export class EmbeddingsSpentError extends Error {
  readonly costUsd: number;

  constructor({ costUsd, cause }: { costUsd: number; cause: unknown }) {
    super(cause instanceof Error ? cause.message : "Embedding failed after part of it was spent", {
      cause,
    });
    this.name = "EmbeddingsSpentError";
    this.costUsd = costUsd;
  }
}
