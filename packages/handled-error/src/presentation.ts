import { PROVIDER_UNSUPPORTED_PARAMETER_REASONS } from "./provider-rejection-reasons.ts";
import type {
  HandledErrorFault,
  SerializedHandledError,
  SerializedReason,
} from "@langwatch/handled-error";
import { nowInstant } from "@langwatch/time";

import type { AppErrorCode } from "./app-codes.ts";
import type { GoErrorCode, NodeErrorCode } from "./codes.generated.ts";
import {
  type HandledErrorShape,
  handledShapeFromSerialized,
  readAuthoredMessageOfUnhandled,
  readHandledError,
  safeProse,
} from "./read-handled-error.ts";

/**
 * The customer-facing copy for every handled-error code, keyed by code.
 *
 * This registry is where the words live. Since #5984 the wire message for a
 * handled error IS its code, so the server sends `project_slug_taken` and
 * nothing else — deliberately, because handled-error messages are server copy
 * that name env vars and internal services. Everything a customer reads about
 * an error is written here.
 *
 * The `satisfies` at the bottom is load-bearing: it is exhaustive over every
 * app code AND every code generated from the Go services, so adding an error
 * anywhere in the platform without writing its copy fails `pnpm typecheck`.
 *
 * Copy rules (`dev/docs/best_practices/copywriting.md`):
 *   - `title` is a short, calm statement of what happened. Sentence case, no
 *     terminal punctuation, never a code slug.
 *   - `describe` says what to do about it. Skip it when the title already
 *     says everything — an empty description beats padding.
 *   - Never name internals. "The analysis service timed out" is a leak;
 *     "This search took too long" is the same fact, told to a customer.
 *
 * `tips` and `docsUrl` are NOT here — they ride on the error itself from the
 * server's remediation registry (`./remediation`)
 * because agents driving the API and CLI need them without a UI.
 */
export interface ErrorPresentation {
  title: string;
  /**
   * A headline for one variant of the code, when a single code covers
   * failures with different fixes. Returning nothing keeps `title`.
   */
  titleFor?: (error: HandledErrorShape) => string | undefined;
  /**
   * Optional body copy. Receives the error so it can use `meta` — but only
   * where this registry knows the shape of that meta, which is the whole
   * point: `meta` is a contract per code, not a bag to rummage through.
   */
  describe?: (error: HandledErrorShape) => string;
}

/** `codex_auth_failed` by `meta.kind`: the ones the customer ends by signing in again. */
const CODEX_AUTH_FAILURE_COPY: Partial<Record<string, { title: string; description: string }>> = {
  refresh_rejected: {
    title: "Your OpenAI session expired",
    description:
      "Codex runs on your OpenAI account, and its sign-in has expired. Sign in to Codex again to keep using it.",
  },
  sign_in_expired: {
    title: "The sign-in code expired",
    description: "It wasn't approved in time. Start the sign-in again for a new code.",
  },
  sign_in_denied: {
    title: "The sign-in wasn't approved",
    description: "OpenAI says the code was declined. Start the sign-in again to try once more.",
  },
  account_mismatch: {
    title: "That ChatGPT account isn't yours",
    description:
      "Approve the code with the ChatGPT account that uses your LangWatch email. Nothing was connected.",
  },
  email_unconfirmed: {
    title: "Confirm your LangWatch email first",
    description:
      "Codex connects only to the ChatGPT account that uses your confirmed LangWatch email. Confirm it, then start again.",
  },
  rate_limited: {
    title: "Too many sign-in attempts",
    description: "Wait up to ten minutes, then start the sign-in again.",
  },
};

/**
 * Whether a server remediation tip is for a person. A tip that points at a `meta` field is written
 * for an API caller, who can read that field; a person never sees `meta` (ADR-045).
 */
export function isTipForPeople(tip: string): boolean {
  return !/\bmeta\./.test(tip);
}

/** The tips for people that add something the description didn't already say. */
export function supplementalTips({
  tips,
  description,
}: {
  tips: readonly string[];
  description: string;
}): string[] {
  const forPeople = tips.filter(isTipForPeople);
  const target = normaliseProse(description);
  if (!target) return forPeople;

  return forPeople.filter((tip) => {
    const candidate = normaliseProse(tip);
    if (!candidate) return false;
    return !target.includes(candidate);
  });
}

/** Words only: two sentences that say the same thing must compare equal. */
function normaliseProse(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Reads a string out of `meta` without trusting it. */
const str = (error: HandledErrorShape, key: string, fallback: string): string => {
  const value = error.meta[key];
  return typeof value === "string" && value.length > 0 ? value : fallback;
};

/** What a `trace_edit_hidden_value_unclear` calls each field it may name in `meta.field`. */
const TRACE_EDIT_FIELD_LABELS: Readonly<Record<string, string>> = {
  name: "name",
  type: "type",
  input: "input",
  output: "output",
  params: "attributes",
  error: "error",
  metadata: "metadata",
};

/** Whose limit a `budget_exceeded` names, by the gateway's `budget_scope`. */
const BUDGET_SCOPE_OWNERS: Readonly<Record<string, string>> = {
  organization: "Your organization's",
  team: "Your team's",
  project: "This project's",
  virtual_key: "This key's",
  principal: "Your personal",
  group: "Your group's",
  attributed_user: "This end user's",
};

/** The headline's period word, by the gateway's `budget_window`. */
const BUDGET_WINDOW_ADJECTIVES: Readonly<Record<string, string>> = {
  minute: "per-minute",
  hour: "hourly",
  day: "daily",
  week: "weekly",
  month: "monthly",
};

/** When a blocked window opens again. No calendar boundary: a budget can carry its own cycle anchor. */
const BUDGET_WINDOW_RESETS: Readonly<Record<string, string>> = {
  minute: "Requests are blocked until its per-minute window resets.",
  hour: "Requests are blocked until its hourly window resets.",
  day: "Requests are blocked until its daily window resets.",
  week: "Requests are blocked until its weekly window resets.",
  month: "Requests are blocked until its monthly window resets.",
  total: "This limit never resets, so requests stay blocked until it is raised.",
  manual: "Requests are blocked until an admin resets or raises it.",
};

/** One enumerated budget `meta` value mapped through a word table; unknown values map to nothing. */
const budgetMetaWord = (
  error: HandledErrorShape,
  key: string,
  words: Readonly<Record<string, string>>,
): string | undefined => {
  const value = str(error, key, "").toLowerCase();
  return Object.hasOwn(words, value) ? words[value] : undefined;
};

/** The request field that sets each reserved name, which the supplied-parameter copy points at. */
const LIST_REQUEST_FIELDS: Readonly<Record<string, string>> = {
  dashboard_context_sources: "sources",
  dashboard_context_projects: "projects",
  dashboard_context_timezone: "timeZone",
};

/**
 * Reads a list of short identifiers out of `meta` without trusting it.
 *
 * Bounded on both axes because the sentence these end up in is read by a
 * person: a long list stops being copy and becomes a dump, and a single
 * oversized entry would push the rest off the screen.
 */
const strList = (error: HandledErrorShape, key: string, maxLength = 64): string[] => {
  const value = error.meta[key];
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .filter((entry) => entry.length > 0 && entry.length <= maxLength)
    .slice(0, 10);
};

/** What the reader answered on a permission card, in the words they clicked. */
const LANGY_WAIT_ANSWERS: Record<string, string | undefined> = {
  allow_once: "allowed this command once",
  allow_pattern: "allowed this pattern for the session",
  deny: "denied this command",
};

/**
 * Names the piece of a scenario a parameter failure came from, so the copy can
 * point at it instead of asking the reader to search their own text.
 * `meta.field` is written by the renderer as `situation` or `criteria[N]`,
 * zero-based; criteria are numbered from one for the reader.
 */
const scenarioFieldLabel = (error: HandledErrorShape): string => {
  const field = str(error, "field", "");
  if (field === "situation") return "The situation";
  const criterion = /^criteria\[(\d+)\]$/.exec(field);
  if (criterion) return `Criterion ${Number(criterion[1]) + 1}`;
  return "The scenario's text";
};

type MissingModelRequestType =
  | "chat"
  | "messages"
  | "responses"
  | "embeddings"
  | "speech"
  | "transcription"
  | "passthrough";

const missingModelDescriptions = {
  chat: 'Add a top-level "model" field to POST /v1/chat/completions, then try again.',
  messages: 'Add a top-level "model" field to POST /v1/messages, then try again.',
  responses: 'Add a top-level "model" field to POST /v1/responses, then try again.',
  embeddings: 'Add a top-level "model" field to POST /v1/embeddings, then try again.',
  speech: 'Add a top-level "model" field to POST /v1/audio/speech, then try again.',
  transcription:
    'Add a "model" field to the multipart form for POST /v1/audio/transcriptions, then try again.',
  passthrough: "Put the model in the Gemini request URL, then try again.",
} as const satisfies Record<MissingModelRequestType, string>;

/**
 * Names the prefixes the key can reach, when the gateway listed them.
 *
 * The list arrives as data (`meta.options`) rather than as a finished
 * sentence, so the words a customer reads stay here, in the registry, and a
 * relayed message is never rendered back to them. Empty when the gateway sent
 * nothing, and the surrounding copy then stands on its own.
 */
const reachableSentence = (error: HandledErrorShape): string => {
  const options = strList(error, "options");
  if (options.length === 0) return "";
  return ` This key can reach ${listLabels(options)}.`;
};

/** Reads a `meta` string and compares it, treating anything unexpected as no match. */
const strEq = (error: HandledErrorShape, key: string, expected: string): boolean =>
  str(error, key, "") === expected;

/**
 * No permission to ask for: overseer access opens a look and never a change (ADR-272). Some changes
 * are refused on a view permission, so that text says who can change things too.
 */
const personalProjectPrivate = (error: HandledErrorShape): string => {
  const permission = str(error, "permission", "");
  return permission === "" || permission.endsWith(":view")
    ? "This personal project belongs to someone else, and what is inside is private to them. Only its owner can change things here. To look inside, an organization admin can request overseer access in Settings."
    : "This personal project belongs to someone else. Only its owner can change things here.";
};
const isPersonalProjectPrivate = (error: HandledErrorShape): boolean =>
  strEq(error, "denialReason", "personal-project-private");

/**
 * What lifts an outbound-policy refusal. One sentence whatever the reason: whether the name did not
 * resolve, resolved privately or is an internal domain is logged, never told to the caller.
 */
const OUTBOUND_REFUSAL_REMEDY =
  "This instance's outbound policy refuses that address. Use the public address the service answers on, or a DNS name of your own that points at it. On a self-hosted instance, an administrator can allow an internal host by adding it to ALLOWED_PROXY_HOSTS; cloud metadata endpoints and a cloud provider's own domains are never allowed.";

/** What fixes a base URL that does not parse or is not http or https: it is about what was typed. */
const INVALID_BASE_URL_REMEDY =
  "Use a full http or https address, such as https://inference.acme.internal/v1.";

const describeMissingModel = (error: HandledErrorShape): string =>
  (missingModelDescriptions as Record<string, string>)[str(error, "request_type", "")] ??
  "Set the model where this endpoint expects it, then try again.";

/**
 * Reads a number out of `meta` without trusting it. `meta` crosses a wire,
 * so a value that arrives as a string or NaN has to read as absent rather
 * than reach a sentence as "NaN projects".
 */
const num = (error: HandledErrorShape, key: string, fallback: number): number => {
  const value = error.meta[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
};

/**
 * A limit refusal's body: the step that narrows the read, or only what happened when the server
 * says no time range or filter shortens it. The reader may be unable to edit the query.
 */
const limitCopy =
  ({ step, reason }: { step: string; reason: string }) =>
  (error: HandledErrorShape): string =>
    error.meta.ignoresTimeRange === true ? reason : step;

const VIEW_PERSONAL_PROJECTS = "personalProjects:view";

/**
 * What a refused role lacks. Looking inside personal projects is told apart (ADR-272): an admin
 * gives it without holding it, once overseer access is on for the organization.
 */
const missingPermissions = (
  error: HandledErrorShape,
): { ownLack: string[]; viewingIsOff: boolean } => {
  const missing = error.meta.missingPermissions;
  return {
    ownLack: strList(error, "missingPermissions").filter((name) => name !== VIEW_PERSONAL_PROJECTS),
    viewingIsOff: Array.isArray(missing) && missing.includes(VIEW_PERSONAL_PROJECTS),
  };
};

/** A headline for a role refused over nothing but looking inside personal projects. */
const titleWhenOnlyViewingIsOff =
  (title: string) =>
  (error: HandledErrorShape): string | undefined => {
    const { ownLack, viewingIsOff } = missingPermissions(error);
    return viewingIsOff && ownLack.length === 0 ? title : undefined;
  };

/**
 * How many times a role is assigned. The two counts are two records of the same assignments, so
 * the larger one stands; undefined when neither arrived.
 */
const roleAssignments = (error: HandledErrorShape): string | undefined => {
  const count = Math.max(num(error, "userCount", 0), num(error, "bindingCount", 0));
  if (count === 0) return undefined;
  return `${count} role ${count === 1 ? "assignment" : "assignments"}`;
};

/**
 * The two plan allowances an admin meets while reconciling seats, in words that
 * read inside a sentence. Not taken from the license-enforcement labels, which
 * are column headings ("Team Members") and land badly mid-sentence.
 */
const SEAT_LIMIT_LABELS: Record<string, string> = {
  members: "full member seats",
  membersLite: "Lite Member seats",
};

/** Creation caps the cloud Free plan sets, named as the pricing page does. */
const CREATION_LIMIT_LABELS: Record<string, string> = {
  scenarios: "scenarios",
  scenarioRuns: "scenario runs a month",
  evaluators: "custom evaluators",
  testSuites: "suites",
};

/**
 * Registered migration names, in the operator's words rather than the
 * column's. Stable identifiers (renaming one orphans its state rows), so
 * keying copy on them is safe; an unmapped name falls back to the generic
 * sentence rather than leaking the identifier.
 */
const MIGRATION_NAME_LABELS: Record<string, string> = {
  "authz-engine": "the authorization upgrade",
};

/**
 * The migrations another migration's rollback can be blocked by, as the
 * operator should read them. Registered migration names are stable
 * identifiers (renaming one orphans its state rows), so keying copy on them
 * is safe; an unmapped name falls back to the generic sentence rather than
 * leaking the identifier.
 */
const BLOCKING_MIGRATION_LABELS: Record<string, string> = {
  "authz-grants-cutover": "authorization cutover",
};

/**
 * Whether any code in the error's reason chain (depth-first, nested included)
 * is one of `codes`.
 *
 * This is the ONLY way copy is allowed to vary on what an upstream said. A
 * reason code is a discriminant — a value from a set the emitter enumerates —
 * so matching one is a fact, and it selects a sentence written here. Sniffing
 * an upstream's message string instead would be both unreliable (providers
 * reword their prose) and unsafe (that string is the one carrying key
 * material). Same rule `promoteCodexAgentError` follows for Langy.
 */
const hasReasonCode = (reasons: readonly SerializedReason[], codes: ReadonlySet<string>): boolean =>
  reasons.some(
    (reason) =>
      codes.has(reason.code) ||
      codes.has(reason.kind) ||
      hasReasonCode(reason.reasons ?? [], codes),
  );

/** The providers' own limit codes: when one is named, it says more than the proxy's reason. */
const PROVIDER_LIMIT_CODES: ReadonlySet<string> = new Set([
  "usage_limit_reached",
  "codex_plan_limit",
  "insufficient_quota",
  "billing_hard_limit_reached",
]);

/**
 * The provider discriminants meaning "this account has nothing left to spend"
 * — a plan allowance, a prepaid balance, a hard billing cap.
 *
 * They share one remediation, which is why they share one sentence: retrying
 * cannot work, and the customer has to go to the provider. This is the case
 * that made reciting provider prose tempting in the first place ("Your credit
 * balance is too low" beats "try again"), and naming the discriminants is how
 * we keep that meaning without carrying the sentence that came with it.
 */
export const PROVIDER_ALLOWANCE_REASONS: ReadonlySet<string> = new Set([
  ...PROVIDER_LIMIT_CODES,
  // The proxy's own name for a spent balance a provider states only in prose.
  "llm_provider_out_of_credit",
]);

/**
 * What a provider slot is missing when the gateway answers
 * `provider_config_invalid`, as `meta.problem` (ConfigProblem in
 * services/aigateway/domain/errors.go). A closed set: the sentence is picked
 * by matching it, and a value outside it reads as the remainder.
 */
export const PROVIDER_CONFIG_PROBLEMS: ReadonlySet<string> = new Set([
  "api_key_missing",
  "endpoint_missing",
  "deployment_missing",
  "operation_unsupported",
  "model_not_served",
]);

/**
 * The upstream-HTTP-status fallback reasons (llmproxy.go's
 * upstreamReasonCodes), used when the provider's own body carried no
 * discriminant of its own. Grouped the same way PROVIDER_ALLOWANCE_REASONS
 * is: one remediation, one sentence.
 */
export const PROVIDER_CREDENTIAL_REASONS: ReadonlySet<string> = new Set([
  "upstream_unauthorized",
  "upstream_forbidden",
  // The providers' own codes for the same two statuses, which the proxy files
  // instead of the status when the body carries one: Bedrock through the
  // gateway ("access_denied" / "permission_denied_error"), Anthropic
  // ("authentication_error" / "permission_error"), OpenAI ("invalid_api_key"),
  // and the AWS SDK exception name.
  "access_denied",
  "permission_denied_error",
  "authentication_error",
  "permission_error",
  "invalid_api_key",
  "AccessDeniedException",
  // A wrong AWS secret, an unknown or expired AWS access key.
  "InvalidSignatureException",
  "UnrecognizedClientException",
  "ExpiredTokenException",
  "InvalidClientTokenId",
  "SignatureDoesNotMatch",
  // Google's statuses for the same two refusals.
  "UNAUTHENTICATED",
  "PERMISSION_DENIED",
  // The proxy's own name for a refused key a provider answers with a 400.
  "llm_provider_key_rejected",
]);

/**
 * The provider does not serve the model to this key: a 404 status, or the
 * provider's own code for it (OpenAI "model_not_found", Anthropic
 * "not_found_error", the AWS SDK exception name). Deterministic, like a
 * refused credential: the fix is the model, not a retry.
 */
export const PROVIDER_MODEL_MISSING_REASONS: ReadonlySet<string> = new Set([
  "upstream_not_found",
  "model_not_found",
  "not_found_error",
  "ResourceNotFoundException",
  // Azure OpenAI's 404 for a model the resource has no deployment of (#9442).
  "DeploymentNotFound",
  // A model the provider retired is one it no longer serves to anyone.
  "llm_provider_model_retired",
]);

const RETIRED_MODEL_DESCRIPTION =
  "The model provider has retired this model and no longer serves it. Pick another model.";

/** The proxy's name for a model the provider retired (llmproxy.go ErrProviderModelRetired). */
const PROVIDER_MODEL_RETIRED_REASONS: ReadonlySet<string> = new Set(["llm_provider_model_retired"]);

/*
 * The proxy's status fallback plus the providers' own body codes: OpenAI and
 * Azure answer a 429 with `rate_limit_exceeded`, Anthropic with
 * `rate_limit_error`, Google with `RESOURCE_EXHAUSTED`. The proxy carries the
 * provider's code as the typed reason, so the fallback alone misses most.
 */
const PROVIDER_RATE_LIMIT_REASONS: ReadonlySet<string> = new Set([
  "upstream_rate_limited",
  "rate_limit_exceeded",
  "rate_limit_error",
  "RESOURCE_EXHAUSTED",
]);

/** A model missing because the endpoint has no deployment of it, which has its own remedy. */
const DEPLOYMENT_MISSING_REASONS: ReadonlySet<string> = new Set(["DeploymentNotFound"]);
const PROVIDER_OUTAGE_REASONS: ReadonlySet<string> = new Set([
  "upstream_unavailable",
  "upstream_timeout",
  // The gateway's own codes for a provider it could not get an answer from.
  "provider_timeout",
  "provider_connection_failed",
]);

/**
 * The provider refused the request itself as malformed: Bedrock's
 * "ValidationException", Anthropic's "invalid_request_error", a 400 or a 422.
 * Deterministic, so the fix is another model, not a retry. A spent balance
 * Anthropic files under the same 400 carries `llm_provider_out_of_credit` too.
 */
export const PROVIDER_INVALID_REQUEST_REASONS: ReadonlySet<string> = new Set([
  "upstream_bad_request",
  "upstream_unprocessable_entity",
  "invalid_request_error",
  "ValidationException",
  // A setting the model does not take is an invalid request that the same request repeats.
  ...PROVIDER_UNSUPPORTED_PARAMETER_REASONS,
]);

/**
 * The provider a retired one was folded into, written the way the product
 * writes it. Keyed by the registry slug that rides in `meta.replacement`.
 *
 * A table rather than a title-cased slug, because provider names are brand
 * names ("OpenAI", "vLLM") that no casing rule gets right, and because an
 * unmapped slug should fall back to a sentence that omits the name rather
 * than print a raw identifier at a customer.
 */
const DEPRECATED_PROVIDER_REPLACEMENTS: Record<string, string> = {
  gemini: "Gemini",
};

/**
 * Looks a label up in one of the tables below, without trusting the key.
 *
 * Every key passed here comes from `meta` — a field name, a `fieldErrors`
 * key — so a bare index reaches `Object.prototype`: `"constructor"` resolves
 * to `Object`, which is truthy, and the copy rendered "There's a problem with
 * function Object() { [native code] }". Same hazard `explainHandledError`
 * guards `code` against, and the same fix.
 */
const label = (map: Record<string, string>, key: string): string | undefined => {
  if (!Object.hasOwn(map, key)) return undefined;
  const value = map[key];
  return typeof value === "string" ? value : undefined;
};

const presentations = {
  // ---- traces & spans ----
  annotation_not_found: {
    title: "Annotation not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  trace_not_found: {
    title: "Trace not found",
    describe: () =>
      "No project you can read holds this id yet. If it was just sent, it may still be arriving: try again in a few seconds. Otherwise it may have passed the retention window.",
  },
  trace_attribute_values_withheld: {
    title: "Attribute values withheld",
    describe: () =>
      "This project hides captured input or output from you, or an attribute policy restricts this key to an audience you are not in. Facet a named field instead, such as model, status or evaluator, or call the facets endpoint with no field to see what this project has.",
  },
  trace_edit_changed_meanwhile: {
    title: "Someone else changed this correction",
    describe: () =>
      "They saved it while you were saving, so nothing of yours was saved. Your change is still here: press Save again.",
  },
  trace_edit_hidden_value_unclear: {
    title: "Some values are hidden",
    describe: (error) => {
      const field = str(error, "field", "");
      const known = Object.hasOwn(TRACE_EDIT_FIELD_LABELS, field);
      const where = known ? ` in the ${TRACE_EDIT_FIELD_LABELS[field]}` : "";
      return `This change would replace a hidden value${where}, so nothing was saved. Ask someone who can see every value on this span to make it.`;
    },
  },
  scenario_run_has_many_traces: {
    title: "That is a scenario run id",
    describe: () => "The run produced several traces. Pick one of the listed trace ids to open it.",
  },
  trace_withheld_over_plan: {
    title: "Trace held until your plan is sorted",
    describe: () =>
      "This trace was recorded while your organization has more members than its plan covers. It is saved and will show once you upgrade your plan or remove members.",
  },
  trace_label_invalid: {
    title: "Label not accepted",
    describe: () => "A label is 1 to 200 characters, and one write adds or removes at most 50.",
  },
  automation_dataset_row_source_missing: {
    title: "The dataset row has no source",
    describe: () =>
      "Map the trace to the dataset columns, or give the automation a query: its selected columns become the row.",
  },
  automation_label_query_required: {
    title: "The label automation needs a query",
    describe: (error) => {
      const reason = str(error, "reason", "");
      if (reason === "no_evaluator") {
        return "To take the label off when the evaluation passes, the query names one evaluation by its EvaluatorId. Or turn that off.";
      }
      if (reason === "unchecked_condition") {
        return "To take the label off when the evaluation passes, every condition is on the result's own columns, such as EvaluatorId, Passed or Score. Or turn that off.";
      }
      return "Give the automation a query. A label is added to what the query matches, and comes off when the evaluation passes.";
    },
  },
  trace_id_ambiguous: {
    title: "Trace ID is ambiguous",
    describe: () => "That prefix matches more than one trace. Use a longer prefix.",
  },
  trace_ids_too_many: {
    title: "Too many traces requested at once",
    describe: (error) => {
      const maxIds = str(error, "maxIds", "");
      return maxIds
        ? `This plan allows at most ${maxIds} trace or thread ids per request. Split it into smaller batches.`
        : "Split the request into smaller batches.";
    },
  },
  trace_page_size_too_large: {
    title: "Too many traces requested in one page",
    describe: (error) => {
      const maxPageSize = str(error, "maxPageSize", "");
      return maxPageSize
        ? `This plan reads at most ${maxPageSize} traces in one page. Ask for a smaller page and page forward.`
        : "Ask for a smaller page and page forward.";
    },
  },
  span_not_found: {
    title: "Span not found",
    describe: () => "It may have been deleted along with its trace.",
  },
  trace_not_evaluatable: {
    title: "This trace can't be evaluated",
    describe: () => "It doesn't have the input and output an evaluator needs.",
  },

  // ---- querying & filtering ----
  query_timeout: {
    title: "This search took too long",
    describe: limitCopy({
      step: "Narrow the time range or add a filter, then try again.",
      reason: "This query took longer than LangWatch allows.",
    }),
  },
  query_memory_exceeded: {
    title: "This search was too large",
    describe: limitCopy({
      step: "Narrow the search so it reads less, then try again.",
      reason: "This query needed more memory than LangWatch allows.",
    }),
  },
  query_scan_limit_exceeded: {
    title: "This query read too much data",
    describe: limitCopy({
      step: "Narrow the time range or add filters so the query reads less.",
      reason: "This query had to read more data than LangWatch allows.",
    }),
  },
  page_too_deep: {
    title: "That page is too deep to open by number",
    describe: () => "Narrow the time range or filters, or step forward with Next.",
  },
  filter_too_complex: {
    title: "Too many separate terms",
    describe: () => "Put the sentence in quotes to search it as one phrase.",
  },
  filter_parse_error: {
    title: "This filter isn't valid",
    describe: () => "Check the syntax and try again.",
  },
  filter_field_unknown: {
    title: "Unknown filter field",
    describe: (error) => {
      const field = str(error, "field", "");
      const hint = str(error, "hint", "");
      return field ? [`There's no field called "${field}".`, hint].filter(Boolean).join(" ") : "";
    },
  },
  filter_value_refused: {
    title: "This filter can't be answered here",
    describe: (error) => {
      const field = str(error, "field", "");
      return field ? `Ask about "${field}" with a statement instead.` : "";
    },
  },
  lwql_unknown_identifier: {
    title: "This query names a column that doesn't exist",
    // The name is the whole value of this message, so it is quoted back when
    // the server's refusal carried it. It may not: the extractor that reads it
    // fails closed rather than relaying the raw refusal, so the fallback has
    // to stand on its own and still tell the reader what to do.
    describe: (error) => {
      const identifier = str(error, "identifier", "");
      return identifier
        ? `There's no column called "${identifier}". Check the spelling against the dataset's columns.`
        : "Check the column names against the dataset's columns.";
    },
  },
  lwql_invalid_query: {
    title: "The database couldn't run this query",
    describe: () =>
      "The SQL reads, but the database rejected it as written, for example an aggregate in WHERE or mismatched types. Adjust the query and try again.",
  },
  lwql_unparseable: {
    title: "This query couldn't be read",
    describe: () => "Check the SQL syntax and try again.",
  },
  lwql_busy: {
    title: "Queries are queued up right now",
    describe: () => "Too many queries were running at once. Try again in a few seconds.",
  },
  lwql_source_unavailable: {
    title: "A table could not be reached",
    describe: () =>
      "A table this query reads could not be reached. Try again in a few seconds, or contact support if it keeps failing.",
  },
  lwql_member_grant_closed: {
    title: "A member project is shared up to a date",
    describe: (error) => {
      const names = strList(error, "projectNames");
      if (names.length === 0) {
        return "One of the projects this group project reads is shared only up to a date, which queries can't keep to. Ask your administrator to share it without an end.";
      }
      const plural = names.length > 1;
      return `${listLabels(names.map((name) => `"${name}"`))} ${plural ? "are" : "is"} shared only up to a date, which queries can't keep to. Ask your administrator to share ${plural ? "them" : "it"} without an end.`;
    },
  },
  lwql_member_key_missing: {
    title: "A member project can't be queried yet",
    describe: (error) => {
      const names = strList(error, "projectNames");
      if (names.length === 0) {
        return "One of the projects this group project reads isn't set up for queries yet. Try again later, or ask your administrator.";
      }
      const plural = names.length > 1;
      return `${listLabels(names.map((name) => `"${name}"`))} ${plural ? "aren't" : "isn't"} set up for queries yet. Try again later, or ask your administrator.`;
    },
  },
  lwql_not_permitted: {
    title: "This query isn't allowed here",
    describe: () =>
      "This endpoint runs one read-only SELECT over the analytics datasets. Remove anything else and try again.",
  },
  lwql_parameter_invalid: {
    title: "A parameter value doesn't fit its type",
    describe: (error) => {
      const parameter = str(error, "parameter", "");
      return parameter
        ? `The value given for "${parameter}" can't be read as the type the query declares. Fix the value or the type and try again.`
        : "A value can't be read as the type the query declares for it. Fix the value or the type and try again.";
    },
  },
  lwql_parameter_missing: {
    title: "This query is missing a value",
    describe: () =>
      "The query declares parameters that weren't given values. Supply one for each and try again.",
  },
  lwql_rate_limited: {
    // The project answered too often, not the person: the invoice a query
    // loop runs up is the project's, so the budget is too.
    title: "Too many queries just now",
    describe: () => "Wait a minute, then run the query again.",
  },
  lwql_dataset_not_on_server: {
    title: "That dataset isn't on this organisation's own server",
    describe: () =>
      "This organisation's analytics run on its own server, which does not hold that dataset. Remove it from the query and run it again.",
  },
  lwql_table_modifier_unsupported: {
    title: "FINAL and SAMPLE can't be used here",
    describe: () =>
      "FINAL and SAMPLE can't be used on this read or on a subquery. The datasets already keep one row per item, so remove them and run it again.",
  },
  lwql_pass_column_missing: {
    title: "The query needs a ConversationId column",
    describe: () =>
      "This evaluation runs once per conversation, so its query has to output ConversationId. Add ConversationId to the SELECT and save it again.",
  },
  lwql_view_shadowed: {
    title: "A WITH name repeats a view's name",
    describe: () =>
      "This read keeps each project to its own dates, and finds the views it reads by name. Rename the WITH so it does not reuse a view's name, then run it again.",
  },
  lwql_too_many_members: {
    title: "This aggregate reads too many projects",
    describe: () =>
      "A query can read only so many projects at once. Narrow the aggregate's projects and try again.",
  },
  lwql_reserved_parameter_supplied: {
    // One code covers three reserved names, so both halves of the copy are
    // built from the ones actually supplied (`meta.parameters`, the same list
    // the server's own sentence is built from). Naming the window pair
    // unconditionally told a caller that sent only the granularity step to
    // remove two parameters it had never sent.
    title: "That setting isn't yours to set",
    describe: (error) => {
      const supplied = strList(error, "parameters");
      if (supplied.length === 0) {
        return "Some of these parameters come from the page showing this chart. Remove them from your parameters and change the page's settings instead.";
      }
      const plural = supplied.length > 1;
      const fields = supplied.flatMap((name) => LIST_REQUEST_FIELDS[name] ?? []);
      const instead =
        fields.length > 0
          ? ` Send the ${listLabels(fields.map((field) => `\`${field}\``))} ${fields.length > 1 ? "fields" : "field"} of the request instead.`
          : "";
      return `${listLabels(supplied)} ${plural ? "come" : "comes"} from the page showing this chart. Remove ${plural ? "them" : "it"} from your parameters and change the page's settings instead.${instead}`;
    },
  },
  lwql_reserved_parameter_type: {
    title: "A dashboard parameter has the wrong type",
    describe: (error) => {
      const names = strList(error, "parameters");
      const lists = names.filter(
        (name) => name === "dashboard_context_sources" || name === "dashboard_context_projects",
      );
      const zone = names.includes("dashboard_context_timezone");
      const zoneCount = zone ? 1 : 0;
      const declaresWindow = names.length === 0 || lists.length + zoneCount < names.length;
      const rules = [
        ...(lists.length > 0
          ? [
              `Declare ${listLabels(lists)} as Array(String), for example {dashboard_context_sources:Array(String)}`,
            ]
          : []),
        ...(zone ? ["Declare the time zone as String: {dashboard_context_timezone:String}"] : []),
        ...(declaresWindow
          ? ["Declare period_start and period_end as DateTime, for example {period_start:DateTime}"]
          : []),
      ];
      if (rules.length === 1) return `${rules[0]}, and run the query again.`;

      return `${rules.join(". ")}. Then run the query again.`;
    },
  },
  lwql_result_too_large: {
    title: "This result is too large to return",
    describe: () =>
      "The answer is bigger than one response can carry. Select fewer columns, or use a smaller LIMIT, and run it again.",
  },
  // `LangWatchQLReservedGranularityTypeError` carries a `granularityFault` of
  // either `"declared-type"` or `"step-value"`, but the three doors that can
  // reach this code (REST, the ad-hoc tRPC query, run-by-chart-id) now reject
  // an off-list `granularitySeconds` at their own zod schema before a request
  // ever reaches the service's `"step-value"` backstop, so this code is only
  // ever live for the declaration-type fault today. One message, not a
  // `meta`-branched pair, for a discriminator whose other branch is
  // unreachable from every current caller.
  lwql_granularity_parameter_type: {
    title: "The granularity has to be declared as UInt32",
    describe: () =>
      "Declare period_granularity_seconds as UInt32, for example {period_granularity_seconds:UInt32}, and run the query again.",
  },
  lwql_granularity_too_fine: {
    title: "That granularity would return too many datapoints",
    describe: () =>
      "The bucket size you picked produces more datapoints than one query may return for this date range. Pick a bucket size that fits the range from the offered steps -- 1 second, 1 minute or 1 hour -- or narrow the range.",
  },
  lwql_granularity_requires_window: {
    title: "Granularity needs the period parameters",
    describe: () =>
      "A query declaring period_granularity_seconds must also declare {period_start:DateTime} and {period_end:DateTime}, so the datapoint budget can be checked against the selected period.",
  },
  lwql_not_enabled: {
    title: "Custom SQL isn't switched on here",
    describe: () =>
      "This project doesn't have the SQL workbench enabled yet. Ask your administrator to switch it on.",
  },
  lwql_not_provisioned: {
    title: "Dashboards aren't available for this data yet",
    describe: () =>
      "Dashboards and custom SQL aren't available yet for the data this organisation keeps on its own server. Nothing is wrong with your account, and trying again won't help. Your workspace administrator or LangWatch support can tell you when it will be switched on.",
  },
  saved_workbench_chart_already_exists: {
    title: "That chart id is already taken",
    describe: () =>
      "A saved chart with this id already exists in this project. Save again with a different id, or leave the id out to have one chosen for you.",
  },
  saved_workbench_chart_dashboard_not_found: {
    title: "That dashboard isn't here",
    describe: () =>
      "It may have been deleted, or it belongs to another project. Check the list of dashboards and try placing the chart again.",
  },
  saved_workbench_chart_not_found: {
    title: "That saved chart isn't here",
    describe: () =>
      "It may have been deleted, or it belongs to another project. Check the list of saved charts.",
  },
  saved_workbench_chart_specification_refused: {
    title: "This chart specification isn't allowed",
    describe: () =>
      "The specification reads something the chart policy doesn't permit. Repair the parts it names and save again.",
  },
  saved_workbench_chart_definition_invalid: {
    title: "This saved chart can't be opened",
    describe: () =>
      "We can't read what was stored for it. Rebuild the chart in the workbench and save it again.",
  },
  saved_workbench_charts_disabled_for_playground: {
    title: "Saved charts are off while the playground is on",
    describe: () =>
      "This project has the custom chart playground enabled, which turns off saved workbench charts. Use the playground to build a chart instead.",
  },
  dashboard_widget_not_found: {
    title: "That dashboard widget isn't here",
    describe: () =>
      "It may have been deleted, or it belongs to another project. Check the list of dashboard widgets.",
  },
  dashboard_widget_definition_invalid: {
    title: "This dashboard widget can't be opened",
    describe: () => "We can't read what was stored for it. Rebuild the widget and save it again.",
  },
  dashboard_widget_definition_refused: {
    title: "This dashboard widget can't be saved",
    describe: () => "Its definition isn't valid. Check the widget's queries and try again.",
  },

  // ---- dashboards, graphs & saved views ----
  // The reorder pair reads the same to a customer whichever list they were
  // dragging: the drop landed on something that is no longer there, and the
  // order they see is now behind the one that is stored. Both say the order
  // was not saved, because a silent no-op on a drag is the reading people
  // otherwise take.
  dashboard_not_found: {
    title: "Dashboard not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  dashboard_data_from_refused: {
    title: "You can't read that data",
    titleFor: (error) => (strEq(error, "kind", "aggregate") ? "Pick one project first" : undefined),
    describe: (error) =>
      strEq(error, "kind", "aggregate")
        ? "A dashboard can't read a project that combines several projects. Pick one project first."
        : "You can't read the data chosen for this dashboard. Nothing was changed or copied.",
  },
  dashboard_home_needs_org_scope: {
    title: "Only an LLM Ops dashboard can be shared with a project",
    describe: () => "Share it with everyone in the organization, or keep it to yourself.",
  },
  dashboard_read_only_here: {
    title: "This dashboard is read-only here",
    describe: () =>
      "Another project owns it, so it can be changed only there. Duplicate it to get a copy you can edit in this project.",
  },
  dashboard_scope_author_only: {
    title: "Only the person who made this dashboard can change its scope",
    describe: () => "Ask them to change who can see it, or duplicate it to get your own copy.",
  },
  dashboards_not_enabled: {
    title: "Dashboards aren't switched on here",
    describe: () => "This project doesn't have Dashboards enabled yet.",
  },
  dashboards_not_released: {
    title: "The Dashboards API isn't available here",
    describe: () =>
      "Dashboards isn't switched on for this project yet. Analytics Reports are at /api/v1/analytics/reports.",
  },
  insight_not_found: {
    title: "Insight not found",
    describe: () => "It may have been removed. Reload to see the current inbox.",
  },
  insight_actions_not_enabled: {
    title: "Insight actions aren't switched on here",
    describe: () => "This project doesn't have actions on insights enabled yet.",
  },
  insight_action_not_found: {
    title: "That action isn't on this insight",
    describe: () => "It may have changed. Reload to see its actions.",
  },
  insight_langy_busy: {
    title: "Langy is busy",
    describe: () => "Langy is still answering in this conversation. Try again in a moment.",
  },
  insight_langy_unavailable: {
    title: "Sending to Langy isn't available yet",
    describe: () => "Nothing was sent. Insight actions can't reach Langy on this deployment yet.",
  },
  insight_conversation_missing: {
    title: "This can't be sent to Langy from here",
    describe: () =>
      "Nothing was sent. This insight has no Langy conversation to add to. Open Langy and ask about it in a new conversation instead.",
  },
  insight_personal_key_required: {
    title: "Insights need an API key that belongs to a person",
    describe: () =>
      "Each person reads only their own insights. Use an API key you created for yourself.",
  },
  insight_team_turn_unavailable: {
    title: "The team's Langy can't answer this card yet",
    describe: () => "Nothing was sent. Mark it done or postpone it, or ask Langy in your own chat.",
  },
  insights_not_enabled: {
    title: "Insights aren't switched on here",
    describe: () => "This project doesn't have Insights enabled yet.",
  },
  dashboard_reorder_unknown_ids: {
    title: "Some of those dashboards are gone",
    describe: () =>
      "The new order wasn't saved. Reload to see the current list, then arrange it again.",
  },
  graph_not_found: {
    title: "That graph is not in this project",
    describe: () => "An automation can only watch a graph in its own project. Check the graph id.",
  },
  saved_view_not_found: {
    title: "Saved view not found",
    describe: () =>
      "It may have been deleted, or it isn't shared with you. Reload to see the views you can open.",
  },
  saved_view_reorder_unknown_ids: {
    title: "Some of those saved views are gone",
    describe: () =>
      "The new order wasn't saved. Reload to see the current list, then arrange it again.",
  },
  lwql_unavailable: {
    // `retryable` names the cause: a key map filling in or a server not answering
    // clears on retry; not set up, or a key map conflict, lasts until someone fixes
    // it, so that copy gives the setup step and no retry. Administrator first: on
    // self-hosted the reader's own operator controls the set-up, not LangWatch.
    title: "Analytics SQL can't answer for this workspace",
    titleFor: (error) =>
      error.retryable ? "Analytics SQL can't answer for this workspace right now" : undefined,
    describe: (error) =>
      error.retryable
        ? "This usually clears within a few minutes, so try again shortly. If your organisation uses its own ClickHouse, its key map may still be filling in or the server may not be answering. If it keeps happening, ask your workspace administrator or contact support."
        : "Analytics SQL isn't set up on the server that holds this workspace's data, or its set-up needs a fix only an administrator can make. Ask your workspace administrator to check how analytics SQL is set up, or contact LangWatch support.",
  },
  lwql_provisioning_incomplete: {
    // Deliberately does NOT name the workspace administrator: unlike
    // lwql_unavailable, this fires on a deployment where the feature IS
    // provisioned and working — one dataset behind it is not fully readable
    // yet, which is entirely on us, not something a customer's admin can fix.
    title: "This query couldn't read one of its datasets",
    describe: () =>
      "This is a temporary gap on our side, not a setting in your workspace. Try again shortly, or contact support if it persists.",
  },
  cli_device_flow_refused: {
    title: "This sign-in code can no longer be used",
    describe: () => "Run langwatch login again to start a new sign-in.",
  },
  cli_key_selection_invalid: {
    title: "Check the access selection",
    describe: (error) => {
      const fieldErrors = error.meta.fieldErrors;
      if (fieldErrors && typeof fieldErrors === "object") {
        if (Object.hasOwn(fieldErrors, "bindings")) {
          return "Select at least one workspace, team, or project for the key.";
        }
        if (Object.hasOwn(fieldErrors, "permissions")) {
          return "Select at least one valid permission for the key.";
        }
      }
      return "The selected scopes and permissions aren't valid.";
    },
  },
  cli_session_record_not_found: {
    title: "This sign-in session has ended",
    describe: () => "Run langwatch login again to sign the command line back in.",
  },
  cli_session_revoke_incomplete: {
    title: "This device is still signed in to some organizations",
    describe: () => "We could not sign it out everywhere. Try again.",
  },
  clickhouse_unavailable: {
    // Every surface that reads the analytics store raises this code: a trace
    // search, an analytics graph, and a Langy conversation, whose messages
    // live there too. The words have to be true on all of them, so they name
    // the failure rather than one surface's name for it.
    title: "This could not be loaded right now",
    describe: () => "We're on it. Try again in a moment.",
  },
  clickhouse_overloaded: {
    title: "Too much running at once",
    describe: () => "We paused this one to keep the rest responsive. Try again.",
  },
  clickhouse_system_identity_absent: {
    // fault: platform. A read-only process was asked to write or to read across tenants:
    // a deployment wiring defect, never the customer's.
    title: "This could not be completed right now",
    describe: () => "We're on it. Try again in a moment.",
  },
  client_outdated: {
    // fault: customer. A tab left open across an upgrade still speaks the
    // earlier release's wire format; reloading fetches this one.
    title: "This page is out of date: reload to continue",
    describe: () => "LangWatch was updated while this page was open. Reload to pick up the update.",
  },
  braid_across_organizations: {
    title: "These projects are in different organisations",
    describe: () =>
      "A braid joins two projects of the same organisation. Pick a project from this one.",
  },
  braid_aggregate_project: {
    title: "Aggregate projects cannot be braided",
    describe: () =>
      "An aggregate project already reads its member projects. Braid the member projects instead.",
  },
  braid_already_exists: {
    title: "This braid already exists",
    describe: () =>
      "A live braid between these projects already has this condition, data window and end date.",
  },
  braid_changed: {
    title: "This braid changed in the meantime",
    describe: () =>
      "Someone changed or removed this braid since you opened it. Reload the list and try again.",
  },
  braid_condition_limit_reached: {
    title: "This project receives too many braid conditions",
    describe: (error) =>
      `A project can receive braids with at most ${num(error, "limit", 50)} different conditions. Reuse a condition an existing braid already has, or remove a braid first.`,
  },
  braid_condition_syntax: {
    title: "The condition is not complete",
    describe: (error) =>
      str(error, "fix", "") || "Check the condition for an unclosed quote, bracket or parenthesis.",
  },
  braid_condition_too_large: {
    title: "The condition is too large",
    describe: (error) =>
      str(error, "fix", "") || "Shorten the condition, or use fewer comparisons or less nesting.",
  },
  braid_condition_unsupported: {
    title: "The condition uses something braids do not support",
    describe: (error) =>
      str(error, "fix", "") ||
      "Braid conditions support equality on attributes and the span name, joined with and.",
  },
  braid_governance_project: {
    title: "The governance project cannot be braided",
    describe: () => "The organisation's governance project never shares its spans with a braid.",
  },
  braid_into_itself: {
    title: "A project cannot be braided into itself",
    describe: () => "Pick a different project to braid into.",
  },
  braid_not_on_project: {
    title: "This braid is not on this project",
    describe: () =>
      "A braid can only be removed from the project its spans come from or the project that shows them.",
  },
  braids_not_enabled: {
    title: "Braids aren't switched on here",
    describe: () =>
      "This organisation can't manage braids yet. Removing a braid and revoking a signing key still work.",
  },
  braids_turned_off: {
    title: "Braids is turned off",
    describe: () =>
      "An organisation admin can turn Braids on in organisation settings. Until then, existing braids are paused and kept.",
  },
  broadcaster_not_active: {
    title: "Live updates disconnected",
    describe: () => "Refresh the page to reconnect.",
  },
  // A link or button named a drawer no installed module declares (ADR-148 §8).
  browser_drawer_undeclared: {
    title: "That panel isn't available here",
    describe: () =>
      "The link points to a panel this deployment doesn't have. Carry on from the page.",
  },

  // ---- workflows ----
  workflow_not_a_copy: {
    title: "This workflow isn't a copy",
    describe: () =>
      "It has no source workflow to sync from. Copy it from the workflow you want to follow instead.",
  },
  workflow_optimization_removed: {
    title: "Optimization is no longer available",
    describe: () =>
      "The Optimize feature was retired. You can still run and evaluate your workflow as before.",
  },
  workflow_has_no_copies: {
    title: "Nothing has been copied from this workflow",
    describe: () => "There's nothing to push changes to yet.",
  },
  workflow_has_no_latest_version: {
    title: "This workflow has no saved version yet",
    describe: () => "Save a version first, then push it to its copies.",
  },
  workflow_no_copies_selected: {
    title: "Choose which copies to update",
    describe: () =>
      "None of the workflows you picked is a copy of this one. Reload to see its current copies, then pick again.",
  },
  workflow_version_not_found: {
    title: "That version is gone",
    describe: () => "Reload to see this workflow's current versions.",
  },
  workflow_version_required: {
    title: "This workflow has no saved version yet",
    describe: () => "Save a version of the workflow first, then try again.",
  },
  workflow_version_taken: {
    title: "That version number is already used",
    describe: () => "Reload to see this workflow's latest version, then save again.",
  },
  workflow_not_found: {
    title: "Workflow not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  published_workflow_version_not_found: {
    title: "That published version is missing",
    describe: () => "Publish the workflow again, then run it.",
  },
  workflow_dataset_too_large_to_run: {
    title: "This dataset is too large to run",
    describe: (error) => {
      const maxBytes = error.meta.maxBytes;
      const limit =
        typeof maxBytes === "number"
          ? `Its rows total more than the ${Math.floor(maxBytes / 1024 / 1024)} MB one run reads. `
          : "";
      return `${limit}Store images and files as attachments in image or file columns instead of pasting their data into cells, or split the dataset.`;
    },
  },
  workflow_execution_failed: {
    // fault: platform. The execution engine is our own infra, so this is an
    // incident on our side — never dressed up as something the customer
    // configured wrong. The engine's statusText stays in the server log.
    title: "The workflow couldn't run",
    describe: () => "We've been notified. Try running it again in a moment.",
  },
  workflow_execution_timed_out: {
    // fault: platform. The engine never answered before the run's deadline.
    title: "The workflow didn't finish in time",
    describe: () => "We've been notified. Try running it again in a moment.",
  },
  workflow_result_too_large: {
    // fault: customer. The run finished but returned more than one synchronous
    // answer can carry (6 MB), so the workflow's own output is what to shrink.
    title: "The workflow's result is too large",
    describe: () =>
      "Make the workflow return less data, for example fewer rows or shorter text, and run it again.",
  },

  // ---- agent dev tunnel ----
  agent_dev_tunnel_unreachable: {
    title: "The agent's local tunnel is not responding",
    describe: () =>
      "This agent points at a local development tunnel that seems to have ended. Run `langwatch agent dev` again on the machine that started it, or restore the agent's URL in its settings.",
  },

  // ---- connected agents ----
  agent_register_only: {
    title: "This agent is registered from code",
    describe: () =>
      "Its name, environment and parameters come from the process that runs it. Change the code and start the process again.",
  },
  agent_test_refused: {
    title: "This agent cannot be tested as it is set up",
    describe: (error) => {
      const reason = safeProse(str(error, "reason", ""));
      return reason
        ? `${reason}. Fix the agent and test it again.`
        : "Check the agent's configuration and test it again.";
    },
  },
  agent_environment_unresolved: {
    title: "Name the environment of this agent",
    describe: (error) => {
      const name = str(error, "agentName", "the agent");
      const online = strList(error, "onlineEnvironments");
      const registered = strList(error, "registeredEnvironments");
      if (online.length > 1) {
        return `${name} is online in ${online.join(", ")}. Name one of them, as connected:${name}@${online[0]}.`;
      }
      const where = registered.length > 0 ? ` It is registered in ${registered.join(", ")}.` : "";
      return `No process running ${name} is connected.${where} Start the process, or name the environment as connected:${name}@<environment>.`;
    },
  },
  agent_deployed_label_protected: {
    title: "This agent is deployed",
    describe: (error) => {
      const labels = strList(error, "labels").join(", ") || "a label";
      return `A deploy label (${labels}) points at this agent, so archiving it needs the deploy permission. Remove the labels first, or ask someone who can deploy agents.`;
    },
  },
  agent_label_invalid: {
    title: "That label name can't be used",
    describe: () =>
      'A label starts with a lowercase letter, holds only lowercase letters, digits, hyphens or underscores, is not a number and is not "latest".',
  },
  agent_version_not_found: {
    title: "That agent version doesn't exist",
    describe: () =>
      "No version of this agent matches that label or number. The label may have been removed, or the version belongs to another agent.",
  },
  agent_version_selector_conflict: {
    title: "Pick a label or a version, not both",
    describe: () =>
      "Ask for the agent by one label, one version number, or neither for the latest.",
  },
  agent_version_unsupported: {
    title: "Connected agents have no versions here",
    describe: () =>
      "A connected agent is versioned by the code that registers it, so it carries no versions or deploy labels in LangWatch.",
  },
  agent_not_found: {
    title: "Agent not found",
    describe: () =>
      "No agent with that id is in this project. It may have been archived, or the id belongs to another project.",
  },
  agent_offline: {
    title: "This agent is not running",
    describe: (error) => {
      const name = str(error, "agentName", "the agent");
      const environment = str(error, "environment", "");
      const where = environment ? ` in ${environment}` : "";
      return `No process running ${name}${where} is connected. Start the process that runs it, then run again.`;
    },
  },
  agent_owner_only: {
    title: "This development agent belongs to one person",
    describe: (error) => {
      const owner = str(error, "ownerName", "its owner");
      return `Only ${owner}'s own key can run simulations against it, so a project or service key is refused even when it belongs to the same person. Run it with the key that connected the agent, connect your own copy, or give the agent a shared environment name.`;
    },
  },
  agent_call_timeout: {
    title: "The agent did not answer in time",
    describe: () =>
      "The agent took longer than its call budget to answer a turn. Check it for slow work, or raise its timeout.",
  },
  agent_call_failed: {
    title: "The agent raised an error",
    // The function's own error text rides on `meta.message` for the CLI and
    // the run drawer's envelope; relayed prose is never rendered here.
    describe: () =>
      "The decorated function raised an error. The process logs carry the stack, and the run shows what it said.",
  },
  agent_call_foreign_project: {
    title: "This call belongs to another project",
    describe: () =>
      "The connected agent instance answering this call is registered in a different project, so the answer was not accepted. Let the SDK choose the instance name, or give the process its own.",
  },
  agent_disconnected: {
    title: "The agent disconnected mid-call",
    describe: () =>
      "The process working on this turn disconnected before it answered. The turn was not sent again, since the function may have run. Check the process, then run again.",
  },
  agent_instance_lost: {
    title: "The pinned instance is gone",
    describe: () =>
      "This agent pins each conversation to one instance, and that instance disconnected. Start the process again, then run again.",
  },
  agent_busy: {
    title: "Every instance of this agent is busy",
    describe: () =>
      "The connected instances are at their concurrency. Wait a moment and try again, or raise the concurrency on the decorated function.",
  },
  agent_parameter_invalid: {
    title: "A declared parameter cannot be used",
    describe: (error) => {
      const name = str(error, "name", "");
      const reason = safeProse(str(error, "reason", ""));
      const subject = name ? `The parameter "${name}"` : "A parameter";
      return reason
        ? `${subject} cannot be declared: ${reason}.`
        : `${subject} cannot be declared. Check its name, its type and its options.`;
    },
  },
  agent_register_refused: {
    title: "The agent could not be registered",
    describe: () =>
      "Check the API key, the project and the permissions the process connects with. The process prints the reason at startup.",
  },
  protocol_invalid: {
    title: "The agent spoke a protocol the platform does not understand",
    describe: () =>
      "Update the LangWatch SDK the agent process runs to the latest version, then restart the process.",
  },
  agent_session_unknown: {
    title: "The agent process needs to register again",
    describe: () =>
      "The platform no longer knows this instance. The SDK registers again on its own; restart the process if it does not.",
  },
  agent_payload_too_large: {
    title: "This turn is too large",
    describe: (error) => {
      const what = str(error, "what", "payload");
      if (what === "session") {
        return "The session value the agent returned is above the size limit. Return a small value, such as a conversation id or a token, not the conversation itself.";
      }
      return `The ${what} is above the size limit. Trim the conversation or the attachments, or raise the limit on a self-hosted deployment.`;
    },
  },

  // ---- agent-submitted reports ----
  agent_report_rate_limited: {
    // The reader here is usually a coding agent's operator on the CLI or MCP,
    // mid-report — so the copy says plainly that the report was not filed and
    // that waiting fixes it.
    title: "Too many reports just now",
    describe: () => "This one wasn't sent. Wait a few minutes, then report it again.",
  },

  // ---- evaluations & experiments ----
  monitor_evaluator_inputs_unmapped: {
    title: "Some evaluator inputs have no value",
    describe: () =>
      "This evaluator reads inputs the evaluation does not fill, so every result would score them as empty. Map each input to a trace field, then save.",
  },
  monitor_evaluator_required: {
    title: "This evaluation needs an evaluator",
    describe: () =>
      "Pick an existing evaluator or create one first, then attach it to the evaluation.",
  },
  monitor_parameters_unused: {
    title: "These settings belong to the evaluator",
    describe: () =>
      "This evaluation runs with its evaluator's settings. Change them on the evaluator instead.",
  },
  monitor_changed: {
    title: "This online evaluation changed since you opened it",
    describe: () => "Your change was not saved. Reload the page, then make it again.",
  },
  monitor_not_found: {
    title: "Online evaluation not found",
    describe: () => "It may have been deleted. Reload the list and pick another one.",
  },
  monitor_check_type_unknown: {
    // The reader is in the online evaluation wizard, having chosen a check the
    // platform no longer runs — usually a saved draft from an older release.
    title: "This check isn't one we can run",
    describe: () => "Pick an evaluator from the list, then save the online evaluation again.",
  },
  monitor_check_settings_invalid: {
    title: "These evaluator settings aren't valid",
    describe: () => "Check the highlighted fields on the evaluator, then save again.",
  },
  monitor_source_project_forbidden: {
    title: "You can't copy from that project",
    describe: () =>
      "Copying an online evaluation needs permission to manage evaluations in the project it comes from. Ask an administrator there for access.",
  },
  monitor_template_needs_span: {
    title: "This template needs a span",
    describe: () =>
      "Open the template in the editor and pick the span it reads, then save it from there.",
  },
  monitor_templates_not_enabled: {
    title: "Templates aren't available here",
    describe: () => "Online evaluation templates aren't turned on for this project yet.",
  },
  evaluator_not_found: { title: "Evaluator not found" },
  evaluator_example_correction_gone: {
    title: "The correction behind an example was deleted",
    describe: () => "It is no longer among the examples. Save again to finish.",
  },
  evaluator_examples_full: {
    title: "This judge has all the examples it can hold",
    describe: (error) =>
      `A judge holds up to ${num(error, "max", 8)} examples. Remove one in the Review tab, then add this one.`,
  },
  evaluator_examples_unavailable: {
    title: "This evaluator can't use the example",
    describe: () =>
      "Only an LLM judge or a decision model learns from examples, and only from an answer it can give.",
  },
  evaluator_id_taken: {
    title: "That evaluator id is already in use",
    describe: () => "Another evaluator already has this id. Create the evaluator without an id.",
  },
  evaluator_template_not_found: {
    title: "That evaluator template doesn't exist",
    describe: () => "Pick a template from the gallery, then try again.",
  },
  evaluator_templates_not_enabled: {
    title: "Describing an evaluation isn't available here",
    describe: () => "Proposing an online evaluation isn't turned on for this project yet.",
  },
  evaluator_deployed_label_protected: {
    title: "This evaluator is deployed",
    describe: (error) => {
      const labels = strList(error, "labels").join(", ") || "a label";
      return `A deploy label (${labels}) points at this evaluator, so deleting it needs the deploy permission. Remove the labels first, or ask someone who can deploy evaluators.`;
    },
  },
  evaluator_guardrails_stopped: {
    title: "A guardrail needs this evaluator as it is",
    describe: (error) => {
      const names = strList(error, "guardrails", 128);
      let which = `These guardrails run: ${names.join(", ")}. Each runs`;
      if (names.length === 0) which = "A guardrail runs";
      if (names.length === 1) which = `The guardrail ${names[0]} runs`;
      if (error.meta?.unpublishes === true) {
        return `${which} an evaluator on this workflow, which runs only while the workflow is published. In the gateway, choose another evaluator for it, or remove it, then unpublish again.`;
      }
      if (str(error, "workflowId", "") !== "") {
        const labels = strList(error, "labels").map((label) => `"${label}"`);
        const moves =
          labels.length === 0 ? "" : `, then move ${labels.join(", ")} to that evaluator version`;
        return `${which} an evaluator that follows this workflow and could not run it at this version. In the evaluator, choose to stay on the version it runs now${moves}, or remove the guardrail in the gateway, then publish again.`;
      }
      const label = str(error, "label", "");
      if (label !== "") {
        return `${which} this evaluator at the label "${label}" and could not run it after this change. In the gateway, choose another label for it, or remove it, then save again.`;
      }
      return `${which} the latest version of this evaluator and could not run it after this change. In the gateway, choose a label on the current version for it, or remove it, then save again.`;
    },
  },
  evaluator_label_invalid: {
    title: "That label name can't be used",
    describe: () =>
      'A label starts with a lowercase letter, holds only lowercase letters, digits, hyphens or underscores, is not a number and is not "latest".',
  },
  evaluator_version_not_found: {
    title: "That evaluator version doesn't exist",
    describe: () =>
      "No version of this evaluator matches that label or number. The label may have been removed, or the version belongs to another evaluator.",
  },
  evaluator_version_selector_conflict: {
    title: "Pick a label or a version, not both",
    describe: () =>
      "Ask for the evaluator by one label, one version number, or neither for the latest.",
  },
  evaluator_source_permission_denied: {
    title: "You can't copy from that project",
    describe: () =>
      "Copying an evaluator needs permission to manage evaluations in the project it comes from. Ask an administrator there for access.",
  },
  evaluator_type_immutable: {
    title: "An evaluator's type can't be changed",
    describe: () =>
      "Every result already recorded was scored by the type it was created with. Create a new evaluator for the other type.",
  },
  evaluator_workflow_evaluator_exists: {
    // The reader is naming a workflow in the evaluator editor and that workflow
    // already backs an evaluator; one workflow answers for one evaluator.
    title: "This workflow already has an evaluator",
    describe: () => "Edit the evaluator that already uses it, or pick another workflow.",
  },
  evaluator_workflow_not_published: {
    // Raised when a workflow evaluator is moved to its workflow's published version and the
    // workflow publishes none.
    title: "This evaluator's workflow isn't published",
    describe: () => "Publish the workflow, then update the evaluator to its version.",
  },
  evaluator_workflow_changed: {
    // Raised when a pin change finds the evaluator on another workflow than the one read.
    title: "This evaluator now uses another workflow",
    describe: () => "Reopen the evaluator, then choose its version again.",
  },
  evaluator_workflow_version_not_published: {
    // Raised when "Use version N" names a version the workflow no longer publishes.
    title: "The workflow publishes another version now",
    describe: () => "Reopen the evaluator to see the published version, then update to it.",
  },
  evaluator_workflow_version_required: {
    // Raised while copying a workflow evaluator into another project: there is
    // no saved version to replicate, so the copy would be a broken replica.
    // The reader is looking at the copy dialog, so the copy names the one step
    // that unblocks it rather than explaining the replica.
    title: "This evaluator's workflow hasn't been saved yet",
    describe: () => "Open its workflow, save a version, then copy the evaluator again.",
  },
  evaluator_config_error: {
    title: "This evaluator isn't configured correctly",
    describe: () => "Check its settings and try again.",
  },
  evaluator_no_inputs_resolved: {
    title: "This evaluator had nothing to read",
    // `meta.evaluatorName` is the name the customer gave the evaluator, so it
    // is theirs to read back. Named consumer: the results cell, which is the
    // only place this failure is drawn, and which sits beside several other
    // evaluators the reader has to tell apart.
    describe: (error) => {
      const name = str(error, "evaluatorName", "");
      const whose = name ? `the fields of ${name}` : "its fields";
      return `Map ${whose} in the evaluator settings, then run again.`;
    },
  },
  evaluator_execution_error: {
    title: "The evaluator failed to run",
    // `meta.reason` is a machine sub-classifier ("auth_failed") for branching,
    // never prose — so branch on it and return authored copy, never the value.
    //
    // Both signals, because the two producers disagree: the experiments-v3
    // mapper sets `reason: "auth_failed"`, while the langevals HTTP client
    // (the other, busier producer) attaches only `meta.httpStatus`. Reading
    // one of them meant half of the rejected-key failures read "try running it
    // again" — advice that cannot work.
    describe: (error) => {
      const status = error.meta.httpStatus;
      const isAuthFailure =
        str(error, "reason", "") === "auth_failed" || status === 401 || status === 403;
      return isAuthFailure
        ? "Check the API key for this evaluator's model provider."
        : "Try running it again.";
    },
  },
  evaluator_missing_field: {
    title: "The evaluator needs another field",
    describe: (error) => {
      // meta.field is the wire identifier ("candidate_a_id"); the error class
      // documents it as something to translate, not to render.
      const field = label(EVALUATOR_FIELD_LABELS, str(error, "field", ""));
      return field
        ? `Map a value to ${field} before running this evaluator.`
        : "Map all of its required fields before running it.";
    },
  },
  evaluator_no_verdict: {
    title: "The evaluator gave no verdict",
    describe: () =>
      "It answered no pass, fail, score or category, so a guardrail does not pass. Check the evaluator or its model.",
  },
  evaluator_skipped: {
    title: "The evaluator skipped this content",
    describe: () =>
      "It judged none of what was sent, so a guardrail does not pass. Check the fields you send and the evaluator's settings.",
  },
  evaluator_input_too_large: {
    title: "That's too much text for this evaluator",
    describe: () => "Shorten the input and try again.",
  },
  experiment_not_ready_for_monitor: {
    title: "This evaluation can't run as a monitor yet",
    describe: () => "Add an evaluator to it and save, then try again.",
  },
  experiment_cell_lost: {
    title: "Cell lost",
    describe: () => "This cell was lost when its worker stopped; run it again.",
  },
  experiment_evaluation_input_invalid: {
    title: "This evaluation's data could not be read",
    describe: () =>
      "Check the rows, dataset id and parameters you sent match what the workflow expects, then try again.",
  },
  experiment_evaluation_reference_not_found: {
    title: "Something this evaluation uses is gone",
    describe: () =>
      "The dataset or workflow version it names may have been deleted. Check the ids you sent, then try again.",
  },
  experiment_evaluation_too_many_rows: {
    title: "Too many rows sent with this run",
    describe: () =>
      "Your plan limits how many rows one request can carry. Send fewer rows, or save them as a dataset and run against it.",
  },
  experiment_dataset_too_many_rows: {
    title: "This dataset has too many rows for one run",
    describe: (error) => {
      const maxRows = error.meta.maxRows;
      return typeof maxRows === "number"
        ? `One run reads at most ${maxRows.toLocaleString("en-US")} rows. Split the dataset into smaller ones and run each.`
        : "Split the dataset into smaller ones and run each.";
    },
  },
  experiment_dataset_too_large_to_run: {
    title: "This dataset is too large to run",
    describe: (error) => {
      const maxBytes = error.meta.maxBytes;
      const limit =
        typeof maxBytes === "number"
          ? `Its rows total more than the ${Math.floor(maxBytes / 1024 / 1024)} MB one run reads. `
          : "";
      return `${limit}Store images and files as attachments in image or file columns instead of pasting their data into cells, or split the dataset.`;
    },
  },
  experiment_dataset_changed_during_read: {
    title: "The dataset changed while the run was starting",
    describe: () => "Wait until the dataset is no longer being edited, then start the run again.",
  },
  experiment_workflow_not_found: {
    title: "This evaluation's workflow is gone",
    describe: () => "It may have been archived. Reload the page, or create the evaluation again.",
  },
  experiment_not_found: {
    title: "Experiment not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  experiment_result_not_stored: {
    title: "This output is not stored",
    describe: () =>
      "The run may still be saving it, or its results have expired. Try again in a moment, or run the cell again.",
  },
  experiment_result_changed: {
    title: "This output changed",
    describe: () => "The result was run again since you loaded it. Reload to rate the new output.",
  },
  experiment_stale_workbench_state: {
    // Nothing was written: the save is refused before the update, so the copy
    // can promise the customer's own edit is still theirs to redo.
    title: "This evaluation changed since you loaded it",
    describe: () => "Reload to pick up the latest version, then make your change again.",
  },
  experiment_workbench_missing_reference: {
    title: "This evaluation points at something that no longer exists",
    describe: () =>
      "One of its targets, evaluators or datasets was deleted. Remove it or pick another one, then save again.",
  },
  experiment_invalid_workbench_state: {
    title: "This evaluation's setup could not be saved",
    describe: () =>
      "Part of it is incomplete. Check the targets, evaluators and datasets, then save again.",
  },
  experiment_type_mismatch: {
    title: "This experiment is not an evaluation workbench",
    describe: () =>
      "It was made with another kind of experiment and opens in its own view. Pick an evaluation instead.",
  },
  experiment_version_not_found: {
    title: "That version is not available",
    describe: () =>
      "It may have been removed. Open the version list to see what this evaluation still has.",
  },
  invalid_experiment_configuration: {
    // fault: platform. The saved workbench state stopped matching its schema,
    // which nobody typed and nobody can repair through the API — so the copy
    // does not ask the customer to check their input.
    title: "This experiment can't be read",
    describe: () =>
      "Its saved setup couldn't be loaded. Open it in the workbench and save it again, or contact support.",
  },
  result_feedback_not_found: {
    title: "Feedback not found",
    describe: () => "It may already be removed, or it was written by someone else.",
  },
  run_not_found: {
    title: "Run not found",
    // Covers "never existed", "belongs to another project" and "its experiment
    // was archived" alike — the caller can act on all three the same way, and
    // distinguishing them out loud would confirm which run ids exist.
    //
    // The retention line is the actionable half: a run polled more than a day
    // after it finished is gone from the status cache rather than missing, and
    // the results endpoint can still find it given the experiment slug.
    describe: () =>
      "It may have been archived, or it finished long enough ago that its status is no longer cached. Results stay available from its experiment.",
  },
  dspy_step_not_found: {
    title: "Optimization step not found",
    describe: () => "It may have been removed along with its run. Reload to see the current steps.",
  },
  email_provider_not_configured: {
    title: "Email is not set up on this installation",
    describe: () =>
      "No email was sent. An administrator has to set up an email provider before LangWatch can send email.",
  },
  email_confirmation_required: {
    // Reading still works, so this is not a sign-in problem: only spending, keys and sending
    // outside wait for the address. The screen offers to send the confirmation link again.
    title: "Confirm your email address to continue",
    describe: () =>
      "This needs a confirmed email address. Open the link we emailed you, or send a new one from Settings > Security, then try again.",
  },
  email_already_registered: {
    // Reached from the sign-up screen, and the reader there is usually looking
    // at their own account: either a previous sign-up created it and could not
    // sign them in, or they were a member before and an invite asked them to
    // create an account they already have. The screen retries the sign-in for
    // them first, so by the time this copy renders the password they typed was
    // not the account's, which leaves exactly two moves worth naming.
    title: "That email already has an account",
    describe: () => "Sign in with it, or reset the password if you don't have it.",
  },
  passkey_assertion_refused: {
    title: "That passkey didn't confirm it was you",
    describe: () =>
      "Use a passkey registered to your own account, unlock it with your fingerprint, face or PIN, then try again.",
  },
  password_auth_not_available: {
    title: "Passwords aren't used here",
    describe: () =>
      "This workspace signs you in through your organization, so there is no password to set or change.",
  },
  password_attempts_throttled: {
    title: "Too many password attempts",
    describe: () => "Wait a few minutes, then try again.",
  },
  password_already_set: {
    title: "This account already has a password",
    describe: () => "Use Change password instead, which asks for the current one.",
  },
  password_not_set: {
    title: "This account has no password yet",
    describe: () => "Set a first password instead of changing one.",
  },
  last_authentication_method: {
    title: "That's your only way to sign in",
    describe: () => "Add another sign-in method first, then remove this one.",
  },
  linked_account_not_found: {
    title: "That sign-in method is already gone",
    describe: () => "Reload to see the ones still on your account.",
  },
  prompt_not_found: {
    title: "Prompt not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  prompt_tag_conflict: {
    title: "That tag is already in use",
    describe: () => "Pick a different name, or move the existing tag to the version you want.",
  },
  prompt_not_a_copy: {
    // Refused on "sync from source". This prompt was written here rather than
    // copied from somewhere, so there is nothing to sync from and no retry to
    // offer — only the way to get the relationship it is missing.
    title: "This prompt isn't a copy",
    describe: () =>
      "It has no source prompt to sync from. Copy it from the prompt you want to follow instead.",
  },
  prompt_has_no_copies: {
    // Refused on "push to copies" when nothing has ever been copied from it.
    title: "Nothing has been copied from this prompt",
    describe: () => "There's nothing to push changes to yet.",
  },
  prompt_no_copies_selected: {
    // The push named ids and none of them is a copy of THIS prompt — usually a
    // stale list. Reload is the move, not a different selection.
    title: "Choose which copies to update",
    describe: () =>
      "None of the prompts you picked is a copy of this one. Reload to see its current copies, then pick again.",
  },
  prompt_execute_rate_limited: {
    // One run spends provider credit the project pays for, so the counter is
    // the project's and the remedy is the window, not another click.
    title: "Too many playground runs just now",
    describe: () => "Wait a minute, then run the prompt again.",
  },
  prompt_messages_too_many: {
    title: "Too many messages in one run",
    describe: () =>
      "Shorten the conversation — or split it into smaller runs — and try again. Your plan's limit is in the error details.",
  },
  prompt_playground_chat_unavailable: {
    // Not a failure the reader caused, and not one that will pass: this
    // deployment runs no chat service behind the playground at all, so the
    // Conversation tab says so instead of taking a message it cannot send.
    // Names what still works, because the rest of the studio does.
    title: "The playground chat isn't available here",
    describe: () =>
      "This deployment doesn't run the chat playground. You can still edit, save and deploy this prompt, and test it from your own application.",
  },
  prompt_handle_taken: {
    title: "That handle is already in use",
    describe: () => "Pick a different handle, or open the prompt that already has it.",
  },
  prompt_author_unknown: {
    // Only a REST body names an author; a session-derived author is never refused.
    title: "That author can't write prompts here",
    describe: () =>
      "Name a person who can create or edit prompts in this project, or leave the author out.",
  },
  system_prompt_required: {
    title: "A system prompt is required",
    describe: () => "Add one before running this.",
  },
  system_prompt_conflict: {
    title: "Set one prompt, not both",
    describe: () => "This prompt has both a system prompt and a prompt. Remove one.",
  },

  // ---- Tasks ----
  task_not_found: {
    title: "Unknown task",
    describe: (error) => `No task named "${str(error, "task", "that")}" is registered.`,
  },
  task_infrastructure_unavailable: {
    title: "This task can't run here",
    describe: (error) =>
      `${str(error, "handle", "A required")} connection isn't configured for this environment.`,
  },

  // ---- API keys ----
  api_key_not_found: { title: "API key not found" },
  api_key_not_owned: {
    title: "You don't have access to this API key",
  },
  api_key_already_revoked: {
    title: "This API key is already revoked",
  },
  api_key_expired: {
    title: "This API key has expired",
  },
  /**
   * The caller is signed in and simply may not do this.
   *
   * Distinct from an unauthenticated refusal: signing in again changes
   * nothing, so the copy points at the person who can grant the access rather
   * than at the door.
   */
  forbidden: {
    title: "You don't have access to this",
    describe: () => "Your role doesn't include this action. An organization admin can grant it.",
  },

  api_key_permission_denied: {
    title: "You don't have permission to manage API keys",
    describe: () => "Ask an admin on your team for access.",
  },
  api_key_admin_required: {
    // One refusal, two subjects: a key that belongs to the organization rather
    // than to a person, and a key minted for somebody else. `meta.action` says
    // which, and the two need different sentences because only one of them is
    // about another person.
    title: "Only an organization admin can create this key",
    describe: (error) =>
      strEq(error, "action", "assign-to-another-user")
        ? "Ask an organization admin to create it for them, or create a key for yourself."
        : "Ask an organization admin to create the service key, or create a personal key instead.",
  },
  api_key_permission_not_delegable: {
    title: "This is not something the assistant can do for you",
    describe: () =>
      "A wider key or a higher role will not change it. Make this change in LangWatch yourself.",
  },
  api_key_reserved_name: {
    title: "That name is reserved",
    describe: () => "Pick a different name for this key.",
  },
  docs_origin_not_registered: {
    title: "This site can't connect to LangWatch",
    describe: () =>
      "The documentation site that opened this page is not registered with this LangWatch installation. Paste an API key into the playground instead.",
  },
  docs_playground_sessions_disabled: {
    title: "Your organisation turned this off",
    describe: () =>
      "Your organisation does not let the documentation playground use your account. Paste an API key into the playground instead.",
  },
  api_key_scope_violation: {
    title: "You don't have access for this",
    describe: () =>
      "This needs permissions you don't hold in this project. Ask an admin to grant them.",
  },

  project_visibility_too_wide: {
    title: "Too many projects to list for this key",
    describe: () =>
      "This key reaches more projects than we can list in one request. Bind it to the teams or projects it works with, then try again.",
  },

  // ==========================================================================
  // Avatar upload. One set of codes for both halves of the same check: the
  // browser rejects the file before it is ever encoded (`processAvatarImage`)
  // and the server rejects the payload as a backstop (`parseAvatarDataUrl`).
  // The customer is doing one thing — picking a photo — so they read one
  // sentence per outcome, whichever side caught it.
  // ==========================================================================
  avatar_image_unreadable: {
    // Covers "not an image", a decode failure, zero bytes, and bytes whose
    // signature contradicts the declared type. All four are one action for the
    // customer; `meta.reason` keeps them apart for logs and tests.
    title: "That file isn't a usable image",
    describe: () => "Pick a different photo and try again.",
  },
  avatar_image_too_large: {
    title: "That photo is too large",
    describe: (error) => {
      const maxBytes = error.meta.maxBytes;
      return typeof maxBytes === "number"
        ? `Pick one under ${Math.round(maxBytes / 1024 / 1024)} MB.`
        : "Pick a smaller one.";
    },
  },
  avatar_image_type_unsupported: {
    title: "That image type isn't supported",
    describe: (error) => {
      // `meta.allowed` is our own list of media types, not customer input —
      // rendered as the extensions someone recognises rather than as MIME.
      const allowed = error.meta.allowed;
      const names = Array.isArray(allowed)
        ? allowed
            .filter((type): type is string => typeof type === "string")
            .map((type) => type.replace(/^image\//, "").toUpperCase())
        : [];
      return names.length > 0 ? `Use ${listLabels(names)}.` : "Use a PNG, JPEG, WebP or GIF.";
    },
  },
  avatar_rate_limited: {
    title: "Too many photo changes just now",
    describe: () => "Wait a few minutes, then upload a new one.",
  },
  avatar_image_processing_failed: {
    // The browser's canvas failed, not the file. A different photo usually
    // won't help, so the advice is to try elsewhere.
    title: "Your browser couldn't prepare that photo",
    describe: () => "Try another browser, or a different image.",
  },
  avatar_not_found: {
    // The READ side, not the upload: `/api/user-avatar` answers this whenever
    // there is no photo at a URL — it was removed, it never existed, or the
    // object is not a photo at all. The route is what an `<img>` tag loads, so
    // in practice a person sees their initials rather than this copy; it is
    // here for the rare case where the failure surfaces as a message.
    title: "That photo is no longer available",
    describe: () => "The person may have removed it. Reload the page to see their current photo.",
  },

  // ---- model providers (Codex / OpenAI account) ----
  codex_auth_failed: {
    // Raised while connecting or refreshing "Sign in with your OpenAI account"
    // (CodexAuthError). fault is provider — the failure is on OpenAI's side or
    // in the sign-in round trip, not the customer's input — so the copy points
    // at retrying the connection rather than fixing a field.
    title: "OpenAI sign-in didn't go through",
    titleFor: (error) => CODEX_AUTH_FAILURE_COPY[String(error.meta.kind)]?.title,
    describe: (error) =>
      CODEX_AUTH_FAILURE_COPY[String(error.meta.kind)]?.description ??
      "Codex couldn't reach or verify your OpenAI account. Connect it again to continue.",
  },

  model_provider_anchor_required: {
    // Reader is an API/SDK caller (or our own form) that omitted the handle
    // saying WHERE to act. `meta.requires` narrows it: deleting by provider
    // name is the legacy project-shaped contract, so only a project will do.
    // The title has to hold for BOTH branches below: only one of them is
    // about a project, and the other offers an organization instead.
    title: "Choose where this applies",
    describe: (error) =>
      str(error, "requires", "") === "project"
        ? "Removing a provider by name needs a project. Pick one and try again."
        : "Choose a project or an organization, then try again.",
  },
  model_provider_deprecated: {
    // Reader tried to ADD a provider that has been absorbed into another
    // one — from the API, an SDK, or a page open since before the change,
    // since the Add menu no longer offers it. Their stored rows are fine
    // and the copy says so, because "no longer available" otherwise reads
    // as "the one I already have just broke".
    title: "This provider has moved",
    describe: (error) => {
      const replacement = label(DEPRECATED_PROVIDER_REPLACEMENTS, str(error, "replacement", ""));
      return replacement
        ? `Add ${replacement} instead — it now covers this. Providers you already set up keep working.`
        : "It has been merged into another provider. Providers you already set up keep working.";
    },
  },
  model_provider_scopes_required: {
    title: "Choose where this provider applies",
    describe: () =>
      "A provider added outside a project needs at least one scope, so pick the teams or projects it covers.",
  },
  model_provider_skip_permissions_pattern_invalid: {
    // The field takes one pattern per line, so the reader needs the line
    // number to find the one that failed. `meta.line` is one-based, matching
    // what the textarea shows.
    title: "One of the allowed model patterns can't be read",
    describe: (error) => {
      const line = error.meta.line;
      const where = typeof line === "number" && line > 0 ? `Line ${line}` : "One line";
      return `${where} of the allowed models list is not a valid pattern. Correct it and save again. Nothing was saved.`;
    },
  },
  model_provider_credentials_required: {
    // Codex signs in with an OpenAI account rather than taking a key, so it is told to sign in.
    title: "This provider needs its credentials first",
    describe: (error) =>
      strEq(error, "provider", "openai_codex")
        ? "Codex can't be switched on before you sign in with your OpenAI account, so nothing was saved. Sign in, then save again."
        : "It can't be switched on without credentials, so nothing was saved. Add the API key, then save again.",
  },
  model_provider_credentials_unreadable: {
    title: "This provider needs its credentials again",
    describe: () =>
      "The ones it has can no longer be used, and saving without new ones would take them away. Type the credentials again, then save.",
  },
  model_provider_header_value_required: {
    title: "Type the header value again",
    describe: () =>
      "A header left without a value keeps a stored value: the one under the stored name it was renamed from (`storedKey`), otherwise the one under its own name. No stored header matches, so type its value or correct `storedKey`, then save.",
  },
  model_provider_key_required_for_new_endpoint: {
    title: "Type the API key again for the new endpoint",
    describe: () =>
      "A stored key and stored header values are only sent to the endpoint, project and location they were saved with. Type them again or remove them to move this provider, or keep those fields as they were. Nothing was saved.",
  },
  model_provider_invalid: {
    // `endpoint_not_allowed` is the outbound policy refusing the base URL, worded as the
    // credential probe's `provider_endpoint_refused` is, and as silent about why.
    title: "That provider can't be saved",
    describe: (error) => {
      if (strEq(error, "reason", "endpoint_invalid_url")) {
        return `That base URL can't be used, so nothing was saved. ${INVALID_BASE_URL_REMEDY}`;
      }
      return strEq(error, "reason", "endpoint_not_allowed")
        ? `This instance doesn't send requests to that base URL, so nothing was saved. ${OUTBOUND_REFUSAL_REMEDY}`
        : "Check the provider's fields, then save again.";
    },
  },
  model_provider_ambiguous: {
    title: "More than one provider matches",
    describe: () =>
      "This organization has several providers of this kind. Pass the id of the one to update, then try again.",
  },
  model_provider_custom_keys_missing: {
    title: "This provider has no credentials saved",
    describe: () => "Add the provider's API key in Model Providers settings, then try again.",
  },
  missing_provider: {
    // fault: customer — a configuration choice they can change, so the copy
    // names it rather than apologising.
    //
    // Relayed: the analysis side answers with this when the model behind the
    // request has no provider it can use for the job. Distinct from
    // `no_provider_configured`, which means nothing is connected at all —
    // here something is, and it is the wrong thing.
    title: "This model's provider can't be used here",
    describe: () =>
      "Pick a different default model in your project's model settings, then try again.",
  },
  model_default_scope_forbidden: {
    // Same refusal shape as `model_provider_scope_forbidden`, aimed at the
    // Default Models policies instead of the provider credentials.
    title: "You can't change default models here",
    describe: () =>
      "They're managed above where you can act. Ask an admin on your team to change them.",
  },
  model_default_user_key_required: {
    // Not a permission refusal like `model_default_scope_forbidden`: the
    // person may well be allowed: the key just does not say who they are, so
    // there is nobody to check. Only an API or CLI caller can reach this, so
    // the copy names the two ways out rather than sending them to an admin.
    title: "This API key can't change default models",
    describe: () =>
      "Default models are set per user, and this key is not tied to one. Use a user API key, or change the default in settings.",
  },
  model_not_configured: {
    // Distinct from `no_provider_configured` (nothing connected at all) and
    // from `llm_model_not_set` (a workflow node with an empty field): here a
    // provider exists but nothing has chosen which model to use.
    //
    // Names Default Models rather than "your project's model settings": the
    // default is almost always written at the organization scope, which is
    // where the onboarding seed lands it, so pointing at the project sent
    // people to a page that was not the one holding the value.
    title: "Choose a model first",
    describe: () =>
      "No default model is set yet. Open Settings, then Default Models, and pick one for your organization.",
  },
  model_execution_unavailable: {
    // A codex model reached a process with no gateway road to run it; no retry
    // changes that, so the copy points at picking a model from another provider.
    title: "This model can't run this feature yet",
    describe: () =>
      "Codex models can't run this feature on this deployment yet. Pick a model from another provider for it in Default Models.",
  },
  model_input_unsupported: {
    // The message carried an image or audio clip the chosen model cannot read; only another
    // model or text-only input changes that.
    title: "This model can't read this media",
    describe: () =>
      "The model doesn't accept images or audio of this kind. Pick a model that does, or judge the text instead.",
  },
  model_restricted_for_execution: {
    // The same licence as `model_restricted_for_feature`, hit at the other
    // end: a codex model arriving at a surface it cannot run on, which is
    // usually a default saved before the restriction existed.
    title: "This model can't run here",
    describe: () =>
      "It's licensed for coding-assistant features only. Pick a different default model in your project's model settings.",
  },
  model_restricted_for_feature: {
    // Distinct from `model_not_configured`: a model IS set, but it's
    // licensed for Langy and the quick assists only (see
    // codex-account-provider.feature) and this feature needs full
    // inference.
    title: "This model can't be used here",
    describe: (error) => {
      const featureDisplayName = str(error, "featureDisplayName", "this feature");
      return `Pick a different default model for ${featureDisplayName} in your project's model settings.`;
    },
  },
  model_provider_disabled: {
    title: "This model provider is turned off",
    describe: () =>
      "Turn it back on in your project's model settings, or pick a different provider.",
  },
  model_provider_unavailable: {
    // A model named outright (not picked by the cascade) whose provider row is
    // missing or switched off; `meta.reason` says which, so the copy names the fix.
    title: "This model's provider isn't available",
    describe: (error) =>
      strEq(error, "reason", "disabled")
        ? "Its provider is turned off. Turn it back on in Settings, then Model Providers, or pick a different model."
        : "Its provider isn't set up for this project. Add it in Settings, then Model Providers, or pick a different model.",
  },
  model_provider_scope_forbidden: {
    // Deliberate refusal, not a mistake to correct: the provider is managed
    // above where this person can act, so the copy points at who can.
    title: "You can't change this provider here",
    describe: () => "It's managed outside this project. Ask an admin on your team to change it.",
  },
  model_provider_not_found: {
    // Also covers "exists but not in your scopes" — the service answers the
    // same either way on purpose, so the copy must not imply the row is gone
    // when it may simply not be yours.
    title: "Model provider not found",
    describe: () =>
      "It may have been removed, or it isn't available here. Reload to see the current list.",
  },
  model_provider_test_rate_limited: {
    // Nothing is wrong with the credential — we simply stopped asking. Saying
    // "wait" without saying how long invites the customer to keep clicking,
    // which is the behaviour the limit exists to stop, so the number rides in
    // `meta` and gets read back here.
    title: "Too many connection tests",
    describe: (error) => {
      // Rounded up here rather than trusted from the wire. The server sends a
      // whole number today, but this is a client contract read by whatever
      // sends the code, and a fraction would print "about 30.427 seconds" and
      // slip past the `=== 1` singular check. Up, not down: rounding down
      // invites a retry the limiter is still going to refuse.
      const raw = Number(error.meta.retryAfterSeconds);
      const seconds = Number.isFinite(raw) ? Math.ceil(raw) : 0;
      return seconds > 0
        ? `Wait about ${seconds} second${seconds === 1 ? "" : "s"} and try again.`
        : "Wait a moment and try again.";
    },
  },
  provider_key_invalid: {
    // The provider positively identified the credential as wrong, which is the
    // one refusal a new key actually fixes. Deliberately says nothing about
    // WHY beyond that — the provider's own sentence quotes the request back,
    // and for Gemini the request carries the key in its query string.
    title: "That API key was refused",
    describe: () =>
      "The provider didn't recognise it. Check you copied the whole key, and that it belongs to the right account.",
  },
  provider_deployment_not_found: {
    // The key and endpoint are fine; only the deployment name is wrong, so the
    // copy names it rather than sending the customer to mint a new key.
    title: "That deployment wasn't found",
    describe: (error) =>
      typeof error.meta.deployment === "string" && error.meta.deployment
        ? `The key and endpoint work, but there is no deployment named "${error.meta.deployment}". Pick the model you deployed, or type the deployment name exactly as it appears in Azure.`
        : "The key and endpoint work, but the deployment wasn't found. Type the deployment name exactly as it appears in Azure.",
  },
  provider_endpoint_redirected: {
    // Not "we couldn't reach it" — something answered, and it wants us
    // somewhere else. Saying so is the difference between the customer
    // checking their network and the customer fixing a URL.
    title: "That endpoint redirects somewhere else",
    describe: () =>
      "We don't follow redirects when sending a credential. Point the base URL at the address the provider actually serves — an http:// URL redirecting to https:// is the usual cause.",
  },
  provider_endpoint_refused: {
    // Not "we couldn't reach it": nothing was sent. The copy names what can lift the refusal, the
    // same whatever the policy's reason; only a malformed URL (`invalid_url`) is named as such.
    title: "This instance doesn't send requests to that base URL",
    titleFor: (error) =>
      strEq(error, "refusal", "invalid_url") ? "That base URL can't be used" : undefined,
    describe: (error) =>
      `Nothing was sent, so this API key was not checked. ${
        strEq(error, "refusal", "invalid_url") ? INVALID_BASE_URL_REMEDY : OUTBOUND_REFUSAL_REMEDY
      }`,
  },
  provider_key_missing: {
    title: "No API key to check",
    describe: () => "Nothing is stored for this provider yet. Enter a key, then try again.",
  },
  provider_key_restricted: {
    // fault: customer, and fixable — but never by minting a new key, which is
    // what "invalid" would send them off to do. The reason is a discriminant
    // from a set Google enumerates, so branching copy on it is safe.
    title: "This key's restrictions block the request",
    // The same refusal reason means opposite remediations on Google's two
    // doors, so the sentence follows `meta.googleDoor` (set by the
    // validation walk): a key blocked on the Gemini API likely belongs on
    // the Agent Platform door and needs the pair filled in, while a key
    // blocked on Agent Platform likely belongs on the Gemini API and
    // needs the pair cleared.
    describe: (error) => {
      if (error.meta.reason !== "API_KEY_SERVICE_BLOCKED") {
        return "Its application restrictions don't allow a call from our servers. Adjust them in the Google Cloud console, then try again.";
      }
      return error.meta.googleDoor === "agent-platform"
        ? "This key can't call the Agent Platform service. If it is an AI Studio key, clear the Google Cloud Project and Location fields and save again; otherwise allow the Agent Platform API in the Google Cloud console."
        : "This key belongs to a different Google service. If it is a Gemini Enterprise Agent Platform key, fill in the Google Cloud Project and Location fields and save again; otherwise allow the Generative Language API in the Google Cloud console.";
    },
  },
  provider_out_of_credit: {
    // fault: customer, and the only refusal on this screen that a key will
    // never fix. It is also the one a models listing cannot see, which is why
    // the check sends a real generation.
    title: "That account is out of credit",
    describe: () =>
      "The provider took the key and refused to generate: the account behind it has no credit or quota left. Top it up with the provider, then try again.",
  },
  provider_usage_limit_reached: {
    // fault: customer, but nothing to buy and nothing to fix — a plan-billed
    // lane (a ChatGPT plan behind Codex, for one) refuses until its window
    // rolls over. The copy says wait, not "check your key".
    title: "That plan is over its usage limit",
    describe: () =>
      "The provider took the key and refused to generate until the plan's allowance resets. Wait for the window to roll over, or use a provider billed per request.",
  },
  provider_refused: {
    // fault: provider. It answered and said no, but not in terms we can map —
    // a 429 or a 503 is theirs to fix, so the copy must not send the customer
    // hunting through their own key settings.
    // A 404 is the one refusal that never clears on a retry: the address is wrong.
    title: "The provider refused the check",
    titleFor: (error) =>
      error.meta.status === 404 ? "Nothing answers at that address" : undefined,
    describe: (error) =>
      error.meta.status === 404
        ? "The provider answered 404, so the key was not checked. Check the endpoint is the base URL of your resource, with no path after it."
        : "It answered, but wouldn't confirm the key. This is usually temporary — try again in a moment.",
  },
  provider_service_disabled: {
    // The single most useful thing this whole flow says: the key is fine, the
    // API is switched off for its project. Reported as "invalid API key"
    // before, which sent Google Cloud customers to mint key after key.
    title: "That API isn't enabled for this key",
    describe: () =>
      "The key works, but its Google Cloud project doesn't have the Generative Language API turned on. Enable it in the console, or set up a Vertex AI provider, which uses service-account credentials.",
  },
  provider_unreachable: {
    // fault: provider. Nothing answered the credential check, so this says
    // nothing about whether the key is good — the copy must not read as a
    // refusal. `meta.hasConfigurableEndpoint` is the one thing that changes
    // the advice: only some providers have a base URL the customer can mistype.
    title: "Couldn't reach the provider",
    describe: (error) =>
      error.meta.hasConfigurableEndpoint === true
        ? "Nothing answered, so this API key was not checked. Check your network connection, and check the base URL is correct and reachable."
        : "Nothing answered, so this API key was not checked. Check your network connection, then try again.",
  },

  // ---- access, org & limits ----
  aggregate_project_admin_only: {
    // Reached from the new-project flow or the rule editor by someone whose
    // role lets them manage projects but who is not an organisation admin.
    // Nothing was written, so the copy says who can do it.
    title: "Only organization admins can do this",
    describe: () =>
      "This project reads traces from every member project, including personal ones, so only an organization admin can create it or change what it reads.",
  },
  aggregate_project_has_no_credential: {
    // Reached by an SDK or exporter pointed at the aggregate, so the answer is
    // where the traces should go instead. The key is not the problem.
    title: "This project doesn't receive traces",
    describe: () =>
      "It reads traces from other projects and accepts no API key of its own. Send traces to one of its member projects instead.",
  },
  aggregate_project_is_read_only: {
    // Reached from any save, create or edit aimed at an aggregate, often a
    // form opened before the project was switched, so the copy says where
    // the change belongs rather than what went wrong. Renaming, archiving
    // and editing its rule still work, so the title names data, not the
    // project.
    title: "Data can't be added to this project",
    describe: () =>
      "It reads traces from other projects and keeps nothing of its own. Open the project the data belongs to and make the change there.",
  },
  aggregate_rule_outside_organization: {
    // Raised before anything is written, so the form is still open with the
    // rule in it: the copy says what to change there. One answer for a
    // foreign id and a missing one, on purpose.
    title: "That rule names something outside this organization",
    describe: () =>
      "An aggregate project can only read projects and departments of this organization. Remove the project or department that isn't listed here, then create it again.",
  },
  project_not_found: {
    title: "Project not found",
    describe: () =>
      "It may have been deleted, or it isn't shared with you. Choose another project, or ask for access to this one.",
  },
  projects_required: {
    title: "Name the projects to query",
    describe: () =>
      'This key reads more than one project, so it must say which. Send `projects`, a list of project ids, or the string "all" for every project the key can read, and try again.',
  },
  projects_unreadable: {
    title: "This key reads no project",
    describe: () =>
      "This key holds `analytics:view` on no project, so there is nothing to query. Ask an admin to grant it `analytics:view` on a project, and try again.",
  },
  organization_not_found_for_team: {
    title: "Organization not found",
    describe: () =>
      "This team isn't attached to an organization you can see. Reload to see the current list.",
  },
  organization_not_found_for_project: {
    title: "Organization not found",
    describe: () =>
      "This project isn't attached to an organization you can see. Reload to see the projects you can open.",
  },
  project_slug_taken: {
    title: "That name is taken",
    describe: () => "Another project in the selected team already uses it. Pick a different name.",
  },
  project_creation_failed: {
    title: "Your organization was created, but its first project was not",
    describe: () =>
      "Nothing is lost. Open the project list and create one, and the rest of the setup carries on from there.",
  },
  project_destination_team_not_found: {
    // Names the KIND, never whether the team exists: a team id that belongs to
    // another organization is exactly what this refusal declines to confirm.
    // Same rule as `scope_not_in_organization`.
    title: "That team isn't available",
    describe: () =>
      "It may have been archived, or it isn't one of this organization's teams. Pick a different team.",
  },
  project_cannot_archive_current: {
    // Refused rather than performed: archiving the project you are working in
    // leaves every screen after it answering "not found".
    title: "Switch projects before archiving this one",
    describe: () => "You're working in it right now. Open another project, then archive it.",
  },
  personal_workspace_boundary: {
    // One code over three moves — out of a personal workspace, into one, and
    // creating a second project inside one — so the copy has to hold for all
    // three. It says the rule once and points at the way around it.
    title: "Personal workspaces hold only their own project",
    describe: () =>
      "A personal project can't be moved out, and nothing can be moved or created inside a personal workspace. Use a team project instead.",
  },
  personal_project_not_found: {
    title: "Personal project not found",
    describe: () => "It may have been removed. Open your personal workspace from the menu instead.",
  },
  personal_project_owner_mismatch: {
    title: "Personal project not found",
    describe: () => "This personal project belongs to someone else. Open your own from the menu.",
  },
  personal_project_protected: {
    title: "Your personal project can't be archived",
    describe: () =>
      "Every personal workspace keeps its own project. Archive a team project instead.",
  },
  personal_project_right_in_person_only: {
    title: "This permission is given in person",
    describe: () =>
      "Looking inside other people's personal projects can only be given by an organization admin who is signed in as themselves, not by an API key.",
  },
  personal_project_right_people_only: {
    title: "This role can only be given to a person",
    describe: () =>
      "It lets its holder look inside other people's personal projects, so it goes to one person by name, on the whole organization. Pick a role without that permission for a group, an API key, a team or a project.",
  },
  personal_project_look_not_recorded: {
    title: "We couldn't open this personal project",
    describe: () =>
      "Every look inside someone else's personal project is recorded, and the record could not be written just now. Try again in a moment.",
  },
  personal_project_key_owner_only: {
    title: "Only its owner can rotate this key",
    describe: () => "You can revoke it.",
  },
  personal_project_gateway_key_owner_only: {
    title: "Only its owner can point this key elsewhere",
    describe: () => "You can still rename it, change its budget, and enable or disable it.",
  },
  personal_project_model_settings_owner_only: {
    title: "Only its owner can change these model settings",
    describe: () =>
      "They belong to someone's personal project. Change them on a project or team you share instead.",
  },
  personal_workspace_pending: {
    title: "Your personal workspace is still being set up",
    describe: () => "Try again in a moment.",
  },
  organization_not_found: {
    title: "Organization not found",
    describe: () =>
      "It may have been deleted, or it isn't shared with you. Reload to see the ones you can open.",
  },
  no_admin_configured: {
    // fault: platform. Nobody using the app can fix this — an administrator
    // has to exist before the action is possible — so the copy names who to
    // go to rather than offering a retry that cannot work.
    title: "No administrator is set up",
    describe: () => "Ask whoever set up LangWatch here to add one, then try again.",
  },
  license_key_invalid: {
    title: "That license key isn't valid",
    describe: () => "Check the key you pasted, or ask your account team for a new one.",
  },
  license_organization_mismatch: {
    title: "This licence belongs to another organization",
    describe: () =>
      "It was issued for a different organization on LangWatch. Ask your account team for a licence issued to this one.",
  },
  license_expired: {
    title: "Your license has expired",
    describe: () => "Renew it to carry on, or talk to your account team.",
  },
  license_expiry_in_past: {
    title: "That end date has already passed",
    describe: () => "A license can only end on a future date. Pick a later one and try again.",
  },
  license_in_use: {
    title: "An install is using this license",
    describe: () =>
      "An install started using this license, so its key keeps working. The new license reaches that install on its next sync.",
  },
  license_signing_key_not_pem: {
    title: "That doesn't look like a private key",
    describe: () => "Paste the whole key, including its BEGIN and END lines.",
  },
  license_signing_key_encrypted: {
    title: "That private key is passphrase-protected",
    describe: () => "Use an unencrypted private key to sign licenses.",
  },
  license_signing_failed: {
    title: "That private key couldn't sign the license",
    describe: () => "Check it is the license signing key and was copied in full.",
  },
  custom_chart_playground_not_enabled: {
    title: "Dashboard widgets aren't switched on here",
    describe: () =>
      "This project needs both Dashboards and LangWatchQL switched on for dashboard widgets. Ask your administrator to switch them on.",
  },
  custom_role_not_found: {
    title: "Custom role not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  custom_role_name_taken: {
    title: "That role name is already in use",
    describe: () =>
      "Role names are unique in an organization. Pick a different name, or edit the existing role.",
  },
  custom_role_name_reserved: {
    title: "That role name is reserved",
    describe: () =>
      'Names starting with "apikey:" are managed by LangWatch. Pick a different name.',
  },
  custom_role_in_use: {
    title: "This role is still in use",
    describe: (error) => {
      const held = roleAssignments(error);
      const inUse = held ? `It has ${held}.` : "Somebody still has it.";
      return `${inUse} Take it away from everyone in Roles & access first, then delete it.`;
    },
  },
  custom_role_id_required: {
    title: "Pick the custom role to use",
    describe: () => "A custom role binding needs the role's id. Choose one, then try again.",
  },
  custom_role_not_assignable: {
    // Covers a role from another organization and an API key's system role
    // alike, deliberately: saying which would confirm what exists outside
    // the caller's organization.
    title: "That role can't be used here",
    describe: () => "Pick one of this organization's own custom roles.",
  },
  team_not_found: {
    title: "Team not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  team_membership_not_found: {
    title: "That person isn't on this team",
    describe: () => "They may have been removed since this page loaded. Reload to see who's on it.",
  },
  team_member_already_added: {
    title: "They already hold that role here",
    describe: () =>
      "Nothing to add. Give them a different role on the team, or leave the one they have.",
  },
  team_name_taken: {
    title: "A team here already has that name",
    describe: () => "Pick a name no other team in this organization uses.",
  },
  lite_member_restricted: {
    title: "You don't have access to this",
    describe: () =>
      "Your role doesn't include this action. Ask an organization admin to give you access.",
  },
  personal_project_key_required: {
    // Reached with a key in hand, so the answer is which key to use instead.
    // "Personal workspace" is the name the product uses on the page the right
    // key comes from, which is what makes it findable rather than a rule.
    title: "That API key isn't for a personal workspace",
    describe: () =>
      "This shows one person's own activity, so it needs the API key from your personal workspace. A shared or team workspace key covers everybody in it and can't answer for one person.",
  },
  personal_usage_key_mismatch: {
    // A deliberate denial rather than a mistake to correct: being allowed to
    // view somebody's workspace is not the same as it being yours, so the copy
    // has to close the retry rather than invite one. Nothing here names whose
    // workspace it is, which is the question the refusal exists to withhold.
    title: "That workspace is somebody else's",
    describe: () =>
      "A key only reports on the personal workspace it belongs to, even where you can otherwise view the workspace. Use the API key from your own personal workspace.",
  },
  personal_usage_service_key_unsupported: {
    // Read by a script holding a service key, so the copy has to say why this
    // one read is different from every other the key makes: it names a person,
    // and the key is not one. Nothing here names the workspace's owner.
    title: "A service key can't answer for a person",
    describe: () =>
      "This shows one person's own activity, and a service key belongs to a job rather than to anybody. Use an API key issued to you.",
  },
  personal_workspace_not_managed_here: {
    // Whoever reads this was managing somebody's access, so the answer has to
    // say why there is nothing to manage here rather than restate the rule. An
    // admin changing a seat needs to know the seat is elsewhere and that they
    // do not have to touch this to change it.
    title: "That workspace belongs to one person",
    describe: (error) => {
      const ownerName = str(error, "ownerName", "");
      const workspace = ownerName
        ? `"${ownerName}" is that member's own workspace`
        : "A personal workspace belongs to one member";
      return `${workspace}, so its access isn't managed from here. Their organization role already decides what they can do in it. To work together, use a shared team.`;
    },
  },
  team_last_admin_required: {
    // Names the team, because this is raised while editing one member who may
    // be an admin of several, and it offers the one step that clears it. The
    // reader holds the permission to promote somebody, so telling them to
    // contact support or an admin would be sending them to themselves.
    title: "That team would be left without an admin",
    describe: (error) => {
      const teamName = str(error, "teamName", "");
      const team = teamName ? `"${teamName}"` : "This team";
      return `${team} has no other admin, and a team needs at least one. Give somebody else the Admin role there first, then make this change.`;
    },
  },
  cannot_remove_self_as_last_admin: {
    // The same wall from the inside. Nobody else can promote a replacement for
    // them, so the remedy is theirs to do in this order and the copy says so.
    title: "You are the only admin of that team",
    describe: (error) => {
      const teamName = str(error, "teamName", "");
      const team = teamName ? `"${teamName}"` : "that team";
      return `You cannot give up the Admin role in ${team} while you are the only one holding it. Make somebody else an admin there first.`;
    },
  },
  lite_member_viewer_only: {
    // Not a field to correct: the seat sets the ceiling, so the two ways out
    // are the two named here. The scope can be a team, a project, or the
    // organization, so the copy names the seat rather than any of them.
    title: "A Lite Member seat allows viewing only",
    describe: (error) => {
      const teamName = str(error, "teamName", "");
      const scope = teamName ? ` in "${teamName}"` : "";
      return `A Lite Member seat allows the Viewer role only${scope}. Leave the role as Viewer, or move them to a full member seat to give them more.`;
    },
  },
  live_stream_cross_site_blocked: {
    // fault: customer. A live update channel is opened by the app itself; a
    // request that arrives from another site is either a stale bookmark or an
    // attempt to open one on the person's behalf.
    title: "This live update channel can only be opened from LangWatch",
    describe: () => "Open the page in LangWatch and the live updates start on their own.",
  },
  live_stream_not_found: {
    // fault: customer. The address is wrong, which the caller can fix.
    title: "There is nothing to stream at that address",
    describe: () => "Check the name of the live update channel and try again.",
  },
  live_stream_unsupported_procedure: {
    // fault: customer. The address exists but is not a live update channel, so
    // the caller wanted the regular API instead.
    title: "That is not a live update channel",
    describe: () =>
      "Only live updates can be streamed. Call this one through the regular API instead.",
  },
  already_organization_member: {
    // An invite form takes several addresses at once, so the address has to be
    // in the sentence — "one of these is already a member" is not an answer.
    title: "They're already on your team",
    describe: (error) => {
      const email = str(error, "email", "");
      return email
        ? `${email} is already a member. Change their role from the members list instead.`
        : "Change their role from the members list instead.";
    },
  },

  // ---- members, invites, role bindings (management surface) ----
  member_not_found: {
    title: "Member not found",
    describe: () =>
      "They may have been removed since this page loaded. Reload to see the members list.",
  },
  cannot_disable_self: {
    // A deliberate refusal, not a mistake to correct: the guard exists so an
    // organization cannot lock itself out through its own administrator.
    title: "You can't disable your own membership",
    describe: () => "Ask another organization admin to make this change.",
  },
  cannot_demote_last_admin: {
    // Same lockout wall as disabling the last admin: with no admin remaining,
    // nobody can sign in and undo the change.
    title: "That would leave the organization without an admin",
    describe: () =>
      "This member is the only organization admin. Make somebody else an admin first, then change this member's role.",
  },
  cannot_disable_last_admin: {
    // Same lockout wall seen from the other side: this member is the only
    // administrator left, so the remedy is to appoint another one first.
    title: "That would leave the organization without an admin",
    describe: () =>
      "This member is the only active organization admin. Make somebody else an admin first, then disable them.",
  },
  cannot_remove_last_admin: {
    // The third face of the same lockout wall: removal is the irreversible
    // one, so it gets the same refusal disabling and demoting do.
    title: "That would leave the organization without an admin",
    describe: () =>
      "This member is the only active organization admin. Make somebody else an admin first, then remove them.",
  },
  cannot_remove_self: {
    title: "You can't remove yourself from the organization",
    describe: () => "Ask another organization admin to make this change.",
  },
  seat_request_full_member: {
    title: "You already have a full seat",
    describe: () =>
      "Nothing to request. If something is still refused, reload the page, or ask an organization admin which role you need.",
  },
  seat_request_no_email: {
    title: "Your account has no email address",
    describe: () =>
      "A seat request is answered by email. Ask an organization admin to give you a full seat directly.",
  },
  seat_request_not_found: {
    title: "This seat request is no longer open",
    describe: () =>
      "Someone may have approved or declined it already. Reload to see the open requests.",
  },
  seat_change_busy: {
    title: "Another seat change is in progress",
    describe: () => "Try again in a moment.",
  },
  seat_change_needs_support: {
    title: "Contact support to change seats",
    describe: () =>
      "Your plan was set up with our team, so seats change through us. Contact support and we'll update it; nothing was charged.",
  },
  seat_checkout_required: {
    title: "Finish adding seats in checkout",
    describe: () =>
      "Your plan isn't connected to card payments yet. Continue to checkout to pay for the seats; your plan stays as it is.",
  },
  seat_payment_unavailable: {
    title: "We couldn't open the seat payment",
    describe: () => "Nothing was charged and no role changed. Try again in a few minutes.",
  },
  seat_payment_waiting: {
    title: "A seat payment is already waiting",
    describe: () =>
      "Another seat is waiting on its payment. Finish or cancel that one first, then try again.",
  },
  member_seat_limit_reached: {
    title: "All member seats are in use",
    describe: () => "Free a seat by disabling a membership, or upgrade the plan to add more.",
  },
  member_additions_held_for_payment: {
    // fault: customer. A renewal charge failed and is unpaid; members already in keep working.
    title: "A payment failed, so new members can't be added",
    describe: () =>
      "Update the card on the billing page to pay the open invoice, then add them. Ask an admin if you can't.",
  },
  seats_held_for_payment: {
    // fault: customer. Buying seats while an invoice is unpaid would charge the same failing card.
    title: "A payment failed, so seats can't be added",
    describe: () =>
      "Update the card on the billing page to pay the open invoice, then add seats. Nothing was charged.",
  },
  membership_disabled: {
    // The person IS a member, so nothing here may suggest they are not, and
    // nothing may suggest a role they could ask for instead — the seat is the
    // whole problem. Names the one action that works: ask an admin.
    title: "Your access to this organization is turned off",
    describe: () =>
      "Your membership is still here with everything you did. An organization admin can turn your access back on when a seat is free.",
  },
  membership_ended: {
    // The CLI's device login outlived the person's place in the organization.
    // Signing in again only helps elsewhere, so the copy names both ways out.
    title: "Your access to this organization has ended",
    describe: () =>
      "Ask an organization admin to add you back, or sign in to another organization.",
  },
  migration_enrolled_automatically: {
    title: "This migration already covers every organization",
    describe: (error) => {
      const migration = label(MIGRATION_NAME_LABELS, str(error, "migrationName", ""));
      return migration
        ? `Every organization is already covered by ${migration}, including any created from now on, so there is nothing to enroll.`
        : "Every organization is already covered by this migration, including any created from now on, so there is nothing to enroll.";
    },
  },
  migration_enrollment_already_exists: {
    title: "This organization is already enrolled",
    describe: (error) => {
      const migration = label(MIGRATION_NAME_LABELS, str(error, "migrationName", ""));
      return migration
        ? `It is already enrolled for ${migration}, so the next pass will process it. Nothing to do.`
        : "It is already enrolled for that migration, so the next pass will process it. Nothing to do.";
    },
  },
  migration_enrollment_not_found: {
    title: "This organization is not enrolled",
    describe: (error) => {
      const migration = label(MIGRATION_NAME_LABELS, str(error, "migrationName", ""));
      return migration
        ? `There is no enrollment for ${migration} for this organization to withdraw. Check the organization and the migration.`
        : "There is no enrollment for this organization to withdraw. Check the organization and the migration.";
    },
  },
  migration_unknown: {
    title: "No migration exists with that name",
    describe: () =>
      "Pick one of the migrations listed on the page — the name may have come from an older link or a typo.",
  },
  migration_run_requires_enrollment: {
    title: "Enroll this organization first",
    describe: (error) => {
      const migration = label(MIGRATION_NAME_LABELS, str(error, "migrationName", ""));
      return migration
        ? `Targeted runs follow enrollment: enroll the organization for ${migration}, then run it.`
        : "Targeted runs follow enrollment: enroll the organization for the migration, then run it.";
    },
  },
  migration_pass_already_running: {
    title: "This organization appears to be mid-migration",
    describe: () =>
      "The migration cannot start for this organization right now — another pass appears to be working it. Wait a moment, then retry.",
  },
  migration_waits_for_older_release: {
    title: "Waiting for an older version to stop",
    describe: (error) => {
      const [, time] = /T(\d{2}:\d{2})/.exec(str(error, "until", "")) ?? [];
      if (!time) {
        return "A server or worker on an older version of LangWatch is still running. The migration starts by itself within about an hour after the last one stops. Finish the rollout if one is stuck.";
      }
      return `Servers from before this upgrade may still be running until ${time} UTC. The migration starts by itself within about an hour after that, or run it yourself then.`;
    },
  },
  migration_not_available_on_installation: {
    title: "This migration is not available here yet",
    describe: () =>
      "It arrives in a later release and will run automatically then — nothing to do until that release.",
  },
  migration_state_not_found: {
    title: "No migration state for that organization",
    describe: () =>
      "Check the organization id — only organizations a migration has already processed have state to act on.",
  },
  migration_rollback_blocked_by_dependent: {
    title: "Another migration still stands on this one",
    describe: (error) => {
      const blocking = label(BLOCKING_MIGRATION_LABELS, str(error, "blockingMigration", ""));
      return blocking
        ? `This organization's ${blocking} is still in force and depends on this migration's data. Roll the ${blocking} back first, then retry.`
        : "A migration that depends on this one is still in force. Roll that one back first, then retry.";
    },
  },
  migration_rollback_cutover_not_started: {
    title: "This organization has not been cut over",
    describe: () =>
      "It is still waiting to cut over, so there is nothing to roll back. It stays on the legacy path until the cutover runs.",
  },
  duplicate_invite: {
    title: "They already have an invite",
    describe: (error) => {
      const email = str(error, "email", "");
      return email
        ? `${email} already has a pending invite. Resend it from the Invited list instead.`
        : "A pending invite for this address already exists. Resend it from the Invited list instead.";
    },
  },
  invite_already_accepted: {
    title: "This invitation was already accepted",
    describe: () =>
      "You are already in this organization. Carry on to it, or ask an administrator to invite you again if you meant a different one.",
  },
  invite_not_ready: {
    title: "This invitation cannot be accepted yet",
    describe: () =>
      "It is waiting on something else — an approval, or a payment. Ask whoever invited you to check on it.",
  },
  invite_expired: {
    title: "This invitation has expired",
    describe: () => "Ask for a fresh one and whoever invited you can send it in one click.",
  },
  invite_not_found: {
    title: "Invite not found",
    describe: () =>
      "It may have been revoked or already accepted. Reload to see the pending invites.",
  },
  invite_throttled: {
    title: "That was just sent",
    describe: (error) => {
      const seconds = num(error, "retryAfterSeconds", 0);
      const minutes = Math.ceil(seconds / 60);
      return seconds > 0
        ? `Check the inbox — including spam — and try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`
        : "Check the inbox — including spam — before sending another.";
    },
  },
  invite_wrong_account: {
    title: "You're signed in as a different account",
    describe: (error) => {
      const hint = str(error, "invitedHint", "");
      return hint
        ? `This invitation was sent to ${hint}. Sign out and sign back in as that account to accept it.`
        : "Sign out and sign back in as the account this invitation was sent to.";
    },
  },
  invites_rate_limited: {
    // The counter is the sender's and so is the wait; the batch was not written.
    title: "Too many invites just now",
    describe: () => "None of those invites were created. Wait a while, then send the batch again.",
  },
  // ---------------------------------------------------------------------
  // Joining an organization (D12, ADR-117)
  //
  // `join_not_available` is the deliberately vague one, and it is vague on
  // purpose: it answers an organization that does not exist, one that turned
  // joining off, one whose identity provider already admits people, and an
  // address nobody has verified. Copy that told those apart would be an
  // oracle for which organizations exist and who works at them. So it names
  // the ONE thing the reader can act on — ask a colleague — and stops.
  // ---------------------------------------------------------------------
  join_not_available: {
    title: "Nothing to join with this address",
    describe: () =>
      "If you expected to find your team here, ask a colleague to send you an invitation.",
  },
  join_request_not_found: {
    title: "That request is no longer there",
    describe: () =>
      "It may have been answered or withdrawn already. Refresh to see what is waiting now.",
  },
  join_request_not_pending: {
    title: "That request was already answered",
    describe: () => "Somebody approved, rejected or withdrew it. Refresh to see where it ended up.",
  },
  judge_preview_budget_exhausted: {
    title: "Your free LangWatch Judge budget is used up",
    describe: () =>
      "This run was not judged. Upgrade your plan under Settings, Plan & billing, or pick another judge model.",
  },
  judge_preview_not_available: {
    title: "LangWatch Judge (preview) isn't available for this project",
    describe: () =>
      "It is off for this organization, or this project cannot use it yet. Pick another judge model.",
  },
  judge_preview_request_invalid: {
    title: "LangWatch Judge (preview) can't judge this run",
    describe: () =>
      "The run asked for a judgement this judge doesn't support. Pick another judge model for it.",
  },
  judge_preview_unavailable: {
    title: "LangWatch Judge (preview) couldn't answer right now",
    describe: () => "This run was not judged. Run it again, or pick another judge model.",
  },
  join_request_already_pending: {
    title: "You have already asked",
    describe: () =>
      "Your request is waiting for an administrator. You will get an email either way.",
  },
  join_request_throttled: {
    title: "Give it a moment",
    describe: (error) => {
      const seconds = num(error, "retryAfterSeconds", 0);
      if (seconds <= 0) return "Try that again shortly.";
      const days = Math.ceil(seconds / 86400);
      if (seconds >= 86400) {
        return `Try again in ${days} ${days === 1 ? "day" : "days"}.`;
      }
      const minutes = Math.ceil(seconds / 60);
      return `Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
    },
  },
  join_auto_not_licensed: {
    title: "Automatic joining needs a license",
    describe: () =>
      "Colleagues can still ask to join and you approve them. To let them in without asking, add a license.",
  },
  // Company domains only, and the copy stops there. Listing what counts as a
  // consumer mail provider would turn the refusal into a way to enumerate
  // the deny-list.
  join_auto_domain_unproven: {
    title: "That domain is not proven yet",
    describe: () =>
      "Automatic joining works for company domains that at least two of your members have verified. Personal email domains are never eligible.",
  },
  join_auto_connection_admits: {
    title: "Your identity provider already admits that domain",
    describe: () =>
      "People on it sign in through single sign-on, so there is nothing for automatic joining to add.",
  },
  join_policy_not_licensed: {
    title: "Choosing who can join needs the Enterprise plan",
    describe: () =>
      "Your organization's plan doesn't include this control. You can still invite people by email, and you can stop colleagues joining at any time. Talk to your account team about upgrading.",
  },
  team_not_in_organization: {
    title: "That team isn't in this organization",
    describe: () => "Pick a team that belongs to this organization.",
  },
  account_email_mismatch: {
    title: "The emails do not match",
    describe: () =>
      "Type the email of every account this request suspends, one per line, exactly as shown.",
  },
  account_not_suspended: {
    title: "This account is not suspended",
    describe: () => "There is no open suspension to lift for this account.",
  },
  account_suspension_decision_changed: {
    title: "The suspension changed since you signed",
    describe: () =>
      "Someone suspended or lifted this account after you signed. Review it and sign again.",
  },
  account_suspension_decision_expired: {
    title: "The passkey confirmation ran out",
    describe: () => "A suspension is signed for five minutes. Start again and sign once more.",
  },
  account_suspension_lift_unfinished: {
    title: "An earlier lift has not finished",
    describe: () =>
      "The last lift of this account finished part way. Lift it again, then suspend it.",
  },
  account_suspension_operator_refused: {
    title: "A platform operator cannot be suspended",
    describe: () => "Remove their platform operator grant first, then suspend the account.",
  },
  account_suspension_self_refused: {
    title: "You cannot suspend yourself",
    describe: () => "Another platform operator has to suspend your account.",
  },
  account_suspension_user_not_found: {
    title: "No account has this id",
    describe: () => "Check the user id and try again.",
  },
  account_under_review: {
    // A new account waits on a short review before it may spend, mint keys or send outside.
    // Reading and setting up still work; nothing the person does speeds it up.
    title: "This isn't unlocked yet",
    describe: (error) =>
      error.meta.deployment === "self_hosted"
        ? "Your account is being reviewed. This usually doesn't take long. Questions? Ask your administrator."
        : "Your account is being reviewed. This usually doesn't take long. Questions? Email support@langwatch.ai.",
  },
  banned_email_domain_invalid: {
    title: "That is not a valid domain name",
    describe: () => "Enter a domain such as spam-domain.example, without an address or a path.",
  },
  banned_email_domain_mail_provider: {
    title: "That is a consumer mail provider",
    describe: () =>
      "Banning it would refuse everyone who signs up with an address there. Ban only domains used for throwaway sign-ups.",
  },
  banned_email_domain_bare_suffix: {
    title: "That is a bare or public suffix",
    describe: () =>
      "Banning a top-level domain such as com, or a public suffix such as co.uk, would refuse everyone registered under it. Enter a domain such as spam-domain.example.",
  },
  banned_email_domain_duplicate: {
    title: "That domain is already banned",
    describe: () => "It is in the list already, with every subdomain.",
  },
  banned_email_domain_not_found: {
    title: "That domain is not banned",
    describe: () => "Someone may have unbanned it already. Reload the list.",
  },
  staff_feature_flag_mismatch: {
    title: "This approval sets another flag rule",
    describe: () =>
      "An approval to set a feature flag names exactly the flag, the value and the organizations, and this call names others.",
  },
  staff_feature_flag_organization_unknown: {
    title: "An organization does not exist",
    describe: () => "Every organization a feature flag rule names must exist on this installation.",
  },
  staff_feature_flag_rules_full: {
    title: "The flag has too many rules",
    describe: () => "A feature flag holds at most 50 targeting rules, and this would go past that.",
  },
  staff_feature_flag_unknown: {
    title: "There is no product feature flag by that name",
    describe: () =>
      "An approved agent sets only registered product flags. System flags are set in Ops.",
  },
  plus_address_domain_invalid: {
    title: "That is not a valid domain name",
    describe: () => "Enter a domain such as your-domain.example, without an address or a path.",
  },
  plus_address_domain_mail_provider: {
    title: "That is a consumer mail provider",
    describe: () =>
      "Listing it would let everyone with an address there make several accounts from one inbox. List only domains your team controls.",
  },
  plus_address_domain_bare_suffix: {
    title: "That is a bare or public suffix",
    describe: () =>
      "Listing a top-level domain such as com, or a public suffix such as co.uk, would let everyone under it make several accounts from one inbox. Enter a domain such as your-domain.example.",
  },
  plus_address_domain_duplicate: {
    title: "That domain is already on the list",
    describe: () => "It is in the list already, with every subdomain.",
  },
  plus_address_domain_not_found: {
    title: "That domain is not on the list",
    describe: () => "Someone may have removed it already. Reload the list.",
  },
  plus_address_domain_decision_used: {
    title: "This signed change was already used",
    describe: () => "Each passkey signature makes one change. Make the change again to sign it.",
  },
  plus_address_domain_decision_expired: {
    title: "The signature took too long",
    describe: () => "A signed change is good for five minutes. Make the change again.",
  },
  staff_plus_domain_mismatch: {
    title: "This approval changes other domains",
    describe: () =>
      "An approval to change plus-address domains names exactly the change and the domains it covers, and this call asks for something else.",
  },
  staff_ban_domain_mismatch: {
    title: "This approval bans other domains",
    describe: () =>
      "An approval to ban sign-up domains names exactly the domains it covers, and this call names others.",
  },
  staff_lease_account_domain_in_use: {
    title: "This account's email domain is used by an established team",
    describe: () =>
      "A lease suspends only accounts on a domain no established, shared or paying account uses.",
  },
  staff_lease_account_not_recent: {
    title: "This account is too old for a lease",
    describe: () => "A lease suspends only accounts created in the last 48 hours.",
  },
  staff_lease_account_paying: {
    title: "This account's organization has a plan or subscription",
    describe: () =>
      "A lease never suspends an account in an organization with a subscription or a paid plan, or one whose billing it cannot read.",
  },
  staff_lease_account_shared: {
    title: "This account shares an organization",
    describe: () =>
      "A lease suspends only accounts alone in their organizations, with no other member and no open invitation.",
  },
  staff_lease_account_suspended_before: {
    title: "This account was suspended before",
    describe: () =>
      "A lease never suspends again an account that was suspended before, so a person's lift stays.",
  },
  staff_lease_batch_too_large: {
    title: "Too many targets in one call",
    describe: () => "A lease call names at most 10 accounts or domains.",
  },
  staff_lease_cap_reached: {
    title: "This lease reached its hourly limit",
    describe: () => "A lease suspends at most 30 accounts and bans at most 12 domains an hour.",
  },
  staff_lease_domain_established: {
    title: "An established account uses this domain",
    describe: () =>
      "A lease bans only domains no account older than 48 hours uses, and that at most 25 accounts use.",
  },
  staff_lease_domain_in_use: {
    title: "A shared or paying account uses this domain",
    describe: () =>
      "A lease never bans a domain an account in a shared or paying organization uses.",
  },
  staff_lease_target_failed: {
    title: "This target's outcome is unknown",
    describe: () =>
      "The change failed part way for this target only, so it may or may not have taken effect. " +
      "Check its state before you try it again.",
  },
  staff_suspend_subject_mismatch: {
    title: "This approval suspends someone else",
    describe: () =>
      "An approval to suspend an account names one person, and this call names another.",
  },
  staff_suspend_subject_without_email: {
    title: "This account has no email",
    describe: () =>
      "An approval confirms each account by its email, and this one has none. Suspend it from Ops.",
  },
  user_suspended: {
    title: "This account is suspended",
    describe: () => "Lift the suspension in Ops to reactivate this account.",
  },
  user_last_platform_operator: {
    title: "This is the last platform operator",
    describe: () =>
      "Make someone else a platform operator first, then deactivate this account. An installation always keeps at least one.",
  },
  user_not_in_organization: {
    title: "They're not in this organization",
    describe: () =>
      "Only current members can be added here. Invite them to the organization first.",
  },
  group_not_in_organization: {
    title: "That group isn't in this organization",
    describe: () => "Pick a group that belongs to this organization.",
  },
  group_not_found: {
    title: "Group not found",
    describe: () => "It may have been deleted, or the id may belong to another organization.",
  },
  group_member_already_added: {
    title: "They're already in this group",
    describe: () => "Nothing to do: the group already grants them its access.",
  },
  schedule_not_found: {
    title: "That schedule no longer exists",
    describe: () => "It was removed while this page was open. Reload to see what is scheduled now.",
  },
  schedule_inactive: {
    title: "That schedule is paused",
    describe: () =>
      "Resume it before running it. Running a paused schedule would fire work you have switched off.",
  },
  schedule_already_in_flight: {
    // The conditional update found a different fencing value, which means the
    // loop moved the row between the operator reading it and acting on it.
    title: "The scheduler got there first",
    describe: () =>
      "This slot was claimed while you were looking at it, so nothing was changed. Reload to see its current state.",
  },
  schedule_run_in_progress: {
    // Distinct from `schedule_already_in_flight`: nothing raced the operator,
    // the schedule is simply mid-run. Re-arming it would hand the same slot to
    // a second worker and deliver the target twice.
    title: "That schedule is already running",
    describe: () =>
      "Wait for the current run to finish before starting another. Running it now would deliver the same work twice.",
  },
  schedule_slot_not_stale: {
    title: "That run is still current",
    describe: () =>
      "Clearing is only for a slot whose worker has stopped responding. Give this one time to finish, or wait until it goes stale.",
  },
  scim_managed_group: {
    // The group, its name and its membership come from the directory on every
    // sync, so a change made here is not merely refused, it would be undone.
    title: "Your identity provider manages this group",
    describe: () =>
      "Rename it, change its members or remove it in the directory that provisions it; changes made here would be overwritten on the next sync.",
  },
  api_key_not_in_organization: {
    title: "That API key isn't in this organization",
    describe: () => "Pick an API key that belongs to this organization.",
  },
  scope_input_mismatch: {
    // Names the FIELD, never what the credential does cover: which team or
    // organization this key can reach is the question the refusal withholds.
    // Same rule as `scope_not_in_organization` below.
    title: "That isn't the workspace this key can reach",
    describe: (error) => {
      const field = str(error, "field", "");
      return field
        ? `The ${field} in this request belongs to a different workspace than the API key. Use a key for that workspace, or remove the ${field}.`
        : "This request names a different workspace than the API key can reach. Use a key for that workspace.";
    },
  },
  scope_not_in_organization: {
    // Names the KIND of scope, never the id: the id belongs to a record in
    // another organization, which is exactly what this guard refuses to
    // confirm the existence of. Same rule as `gateway_scope_org_mismatch`.
    title: "That scope isn't in this organization",
    describe: (error) => {
      const scopeType = str(error, "scopeType", "");
      return scopeType
        ? `Pick a ${scopeType.toLowerCase()} that belongs to this organization.`
        : "Pick a scope that belongs to this organization.";
    },
  },
  role_binding_not_found: {
    title: "Role binding not found",
    describe: () => "It may have been removed already. Reload to see the current bindings.",
  },
  authz_grant_not_confirmed: {
    title: "Access could not be confirmed",
    describe: () =>
      "Your access change is still processing. Refresh to check its status before trying again.",
  },
  auth_rate_limited: {
    title: "Too many attempts",
    describe: (error) => {
      const seconds = num(error, "retryAfterSeconds", 0);
      if (seconds <= 0) return "Wait a few minutes, then try again.";
      const minutes = Math.ceil(seconds / 60);
      return minutes <= 1
        ? "Wait a minute, then try again."
        : `Wait ${minutes} minutes, then try again.`;
    },
  },
  auth_validate_rate_limited: {
    // Read by an integration probing the token check, not by a person on a
    // page: waiting out the window is the whole remedy.
    title: "Too many token checks",
    describe: () => "Wait a minute, then validate the token again.",
  },
  auth_direct_registration_unavailable: {
    title: "Sign up through your identity provider",
    describe: () =>
      "This deployment signs you in through your identity provider, so accounts are not created with a password here.",
  },
  auth_email_sending_unavailable: {
    title: "This installation does not send email",
    describe: () =>
      "Your address cannot be confirmed here until an administrator sets up an email provider.",
  },
  auth_no_address_to_confirm: {
    title: "This account has no email address",
    describe: () => "Add an email address in your account settings, then confirm it.",
  },
  auth_invalid_origin: {
    title: "LangWatch is set up for a different web address than the one you are using",
    describe: () => "Check the address and try again.",
  },
  authz_epoch_bump_failed: {
    title: "Saved, but not yet applied everywhere",
    describe: () =>
      "The access change was saved, but not every server has picked it up yet. Try again to finish it; otherwise it applies on its own within a few minutes.",
  },
  authz_ledger_unavailable: {
    title: "Access changes are paused",
    describe: () =>
      "We could not record the change just now. Nothing was applied — try again in a moment.",
  },
  authz_scope_not_found: {
    title: "Not found",
    describe: () =>
      "The project, team or organization this refers to no longer exists. Reload and try again.",
  },
  role_binding_already_exists: {
    title: "That role is already bound",
    describe: () => "An identical binding already exists, so there's nothing to add.",
  },
  role_exceeds_caller_permissions: {
    title: "You cannot give a role more access than you have",
    titleFor: titleWhenOnlyViewingIsOff("Overseer access isn't on"),
    describe: (error) => {
      const { ownLack, viewingIsOff } = missingPermissions(error);
      const viewing =
        "A role can look inside personal projects only while overseer access is on for your organization. An organization admin can request it in Settings.";
      if (ownLack.length === 0) {
        return viewingIsOff ? viewing : "You can only add permissions you hold yourself.";
      }
      const lack = `You do not hold these permissions yourself: ${ownLack.join(", ")}.`;
      return viewingIsOff ? `${lack} ${viewing}` : lack;
    },
  },
  role_is_built_in: {
    title: "Built-in roles cannot be changed",
    describe: () =>
      "Admin, Member and Viewer are fixed. Create a custom role to tailor the permissions.",
  },
  role_binding_principal_invalid: {
    title: "Choose who this role applies to",
    describe: () => "Bind it to exactly one user, group, or API key.",
  },
  org_exclusive_permission_scope: {
    // The permission key is the caller's own input, so naming it back is what
    // lets them find the offending entry in a role with a dozen permissions.
    title: "That permission is organization-wide only",
    describe: (error) => {
      const permission = str(error, "permission", "");
      return permission
        ? `"${permission}" only takes effect at organization scope. Bind it there instead.`
        : "It only takes effect at organization scope. Bind it there instead.";
    },
  },
  claude_address_unverified: {
    title: "Claude didn't confirm your email",
    describe: () =>
      "Claude didn't tell us your email address is confirmed, so we can't create an account or connect Claude with it. Sign in or sign up another way.",
  },
  auth_sign_up_restricted: {
    title: "Sign-up on this installation is by invitation",
    describe: () =>
      "Ask an administrator to invite your email address, then use the link in the invitation to create your account.",
  },
  auth_human_check_failed: {
    title: "We could not confirm you are a person",
    describe: () => "Wait for the check on this page to finish, then try again.",
  },
  auth_human_check_unavailable: {
    title: "Checking is briefly unavailable",
    describe: () => "We could not confirm you are a person just now. Try again shortly.",
  },
  auth_sign_up_challenge_failed: {
    title: "We could not confirm you are a person",
    describe: () => "Complete the check on this page, then try again.",
  },
  auth_sign_up_challenge_unavailable: {
    title: "Sign-up checking is briefly unavailable",
    describe: () => "No link was sent. Try again shortly.",
  },
  auth_sign_up_inbox_taken: {
    title: "This inbox already has an account",
    describe: () =>
      "This address reaches the same inbox as an existing account. Sign in with the address you first used.",
  },
  auth_sign_up_closed: {
    // One refusal for every sign-up the screening refuses, with no reason (ADR-223 decision 4).
    title: "Sign-ups are closed for now",
    describe: () => "No account was created.",
  },
  auth_sign_up_disposable_email: {
    title: "Please use a permanent email address",
    describe: () =>
      "Sign-up does not accept addresses from disposable email services. Use your work or personal email instead.",
  },
  organization_creation_restricted: {
    title: "Organizations here are created by an administrator",
    describe: () =>
      "Ask an administrator to invite you to an existing organization, or to create a new one for you.",
  },
  organization_slug_taken: {
    title: "That organization slug is already in use",
    describe: () => "Pick a different slug, or leave it out to generate one from the name.",
  },
  organization_suspended: {
    // Nobody in the organization is in standing (ADR-210), so no new credential may be made in it.
    title: "This organization can't create new keys",
    describe: () =>
      "None of its members is active. An administrator needs to bring a member back before new API keys, virtual keys or model providers can be created.",
  },
  scim_sync_not_found: {
    title: "Directory sync not found",
    describe: () => "This connection has not synced anyone yet. Reload to see where it stands.",
  },
  scim_token_not_found: {
    title: "SCIM token not found",
    describe: () => "It may already be revoked. Reload to see the current tokens.",
  },
  scim_connection_required: {
    // The connection is the token's whole authority, so this is a field the
    // caller left out rather than a policy refusal — say which field.
    title: "Choose a connection for this token",
    describe: () =>
      "A directory token works against one single sign-on connection. Pick the connection your identity provider syncs from.",
  },
  scim_token_too_short: {
    title: "That token is too short",
    describe: () =>
      "A token you choose yourself has to be at least 32 characters — it is the whole password your identity provider uses to reach us. Use a longer one, or let us generate it.",
  },
  scim_token_unavailable: {
    title: "Choose a different token value",
    describe: () =>
      "That value cannot be used. Pick a different one, or let us generate a token for you.",
  },
  scim_apply_not_redrivable: {
    title: "That operation cannot be sent through again",
    describe: () =>
      "Only a removal can be re-driven. For anything the directory adds or maps, its next push re-asserts what it still believes.",
  },
  scim_apply_not_retired: {
    title: "That operation is still being retried",
    describe: () =>
      "Only an operation that has stopped being retried can be sent through again. Wait for it to be retired, then re-drive it.",
  },
  scim_connection_not_found: {
    // Reads the same for a connection that never existed and one belonging to
    // somebody else, on purpose: the copy must not confirm the second.
    title: "Connection not found",
    describe: () =>
      "That single sign-on connection isn't one of this organization's. Reload to see the current connections.",
  },
  prompt_version_conflict: {
    // Two writes landed on the same version number. Nothing the customer got
    // wrong, so the copy says what to do rather than what failed.
    title: "That version already exists",
    describe: () =>
      "Another change to this prompt landed first. Reload the prompt and restore the version again.",
  },
  scim_protocol_refusal: {
    // A provisioning tool reads this, not a person: the refusal comes back at
    // the status SCIM names, and the detail is the protocol's own sentence.
    title: "The directory request was refused",
    describe: () =>
      "Your identity provider's SCIM call was refused. Check the directory token it presents and the connection that token was issued for.",
  },
  scim_write_outside_connection: {
    // The identity provider is pointed at the wrong connection. Nothing about
    // the person is wrong, so the fix is in the provider's configuration.
    title: "That person belongs to another connection",
    describe: () =>
      "Each directory token only manages the people its own connection provisioned. Use the token issued for the connection this person came from.",
  },
  insufficient_permissions: {
    // Names the permission when the server sent one, for the same reason
    // `project_permission_denied` does: "ask an admin for access" is an
    // errand with no address, whereas the exact grant can be forwarded as-is.
    title: "You don't have access to this",
    describe: (error) => {
      const permission = str(error, "required_permission", "");
      return permission
        ? `Ask an organization admin to grant you "${permission}".`
        : "Ask an organization admin for access.";
    },
  },
  enterprise_plan_required: {
    title: "This needs the Enterprise plan",
    describe: () =>
      "Your organization's plan doesn't include this. Talk to your account team about upgrading.",
  },
  evaluation_not_found: { title: "Evaluation not found" },
  evaluation_not_correctable: {
    title: "This result has no answer to correct",
    describe: () =>
      "Only a result that judged a trace can be corrected, not one that was skipped or failed.",
  },
  evaluation_example_text_unreadable: {
    title: "The text of this result can't be read",
    describe: () =>
      "An example copies the text that was judged. You may not read it in full, or it is no longer stored. Your correction is saved.",
  },
  evaluation_log_results_too_large: {
    title: "That batch of results is too large",
    describe: (error) => {
      const maxBytes = error.meta.maxBytes;
      const limit =
        typeof maxBytes === "number"
          ? `One batch carries at most ${Math.floor(maxBytes / 1024 / 1024)} MB. `
          : "";
      return `${limit}Send fewer results per batch, and send images as links or dataset attachments instead of inline data.`;
    },
  },
  project_permission_denied: {
    // Names the permission when the server sent one: "ask an admin for access"
    // is an errand with no address, whereas "ask an admin for `datasets:manage`"
    // is a message they can forward as-is.
    title: "You don't have access to this",
    describe: (error) => {
      if (str(error, "denialReason", "") === "braids-kept-to-organisation-admins") {
        return "Your organisation keeps braids to its admins, so only they can create, change or remove them. Ask an organisation admin.";
      }
      if (isPersonalProjectPrivate(error)) return personalProjectPrivate(error);
      const permission = str(error, "permission", "");
      return permission
        ? `Ask an organization admin to grant you "${permission}" on this project.`
        : "Ask an organization admin to grant you access to this project.";
    },
  },
  evaluation_report_unavailable: {
    title: "The result could not be saved",
    describe: () =>
      "The evaluation ran, but its result could not be recorded just now. Send the same request again in a few seconds.",
  },
  engine_not_realtime: {
    title: "This evaluation cannot run as a guardrail",
    describe: () =>
      "It reads stored traces, so it cannot answer while a request is running. Use an LLM judge, a decision, code or a specialised evaluator as the guardrail.",
  },
  evaluation_response_timeout: {
    title: "The judge took too long to answer",
    describe: () =>
      "The judge did not finish before a plain JSON request had to close. The judge keeps going, and its result may still be recorded. To wait for the grade, send Accept: text/event-stream, or grade traces with online evaluations.",
  },
  evaluation_trace_not_evaluatable: {
    title: "This trace cannot be evaluated",
    describe: () =>
      "The trace has no content an evaluator can read. Pick another trace, or wait for this one to finish arriving.",
  },
  permission_denied: {
    // The ADR-092 engine's one denial code (authorize() / .permission()). Names
    // the permission when the server sent one, same reasoning as
    // `project_permission_denied`: the exact grant can be forwarded as-is.
    // Lite-member denials carry their own client modal via the middleware's
    // cause; this copy is what everyone else reads.
    title: "You don't have access to this",
    describe: (error) => {
      if (isPersonalProjectPrivate(error)) return personalProjectPrivate(error);
      const permission = str(error, "permission", "");
      return permission
        ? `Ask an organization admin to grant you "${permission}".`
        : "Ask an organization admin for access.";
    },
  },
  grant_exceeds_caller_permissions: {
    title: "You cannot grant more access than you have",
    titleFor: titleWhenOnlyViewingIsOff("This role can't be given here"),
    describe: (error) => {
      const { ownLack, viewingIsOff } = missingPermissions(error);
      // True at every door: one that takes no person refuses it with overseer access on too.
      const viewing =
        "It looks inside other people's personal projects, so it needs overseer access. An organization admin can request that in Settings. Once it is on, an admin can give the role to a person, on the whole organization.";
      if (ownLack.length === 0) {
        return viewingIsOff
          ? viewing
          : "This role includes permissions you do not hold at that scope.";
      }
      const lack = `This role includes permissions you do not hold at that scope: ${ownLack.join(", ")}.`;
      return viewingIsOff ? `${lack} ${viewing}` : lack;
    },
  },
  grant_limit_reached: {
    title: "This organization has reached its grant limit",
    describe: (error) => {
      const limit = num(error, "limit", 0);
      return limit > 0
        ? `An organization can hold up to ${limit} grants. Revoke unused grants and try again.`
        : "Revoke unused grants and try again.";
    },
  },
  grant_not_found: {
    title: "Grant not found",
    describe: () => "It may have been revoked already. Reload to see the current access.",
  },
  grant_principal_not_found: {
    title: "That person, group or API key is not in this organization",
    describe: () => "Pick someone who belongs to this organization.",
  },
  grant_role_not_found: {
    title: "That role does not exist",
    describe: () => "It may have been deleted. Pick a role from the current list.",
  },
  grant_scope_not_allowed: {
    title: "This role can only be granted on the organization",
    describe: () =>
      "It includes a permission that only takes effect organization-wide. Grant it on the organization instead.",
  },
  grant_scope_not_found: {
    title: "That team or project is not in this organization",
    describe: () => "Pick a team or project that belongs to this organization.",
  },
  grant_scope_personal_workspace: {
    title: "Personal workspaces cannot be shared",
    describe: () =>
      "A personal workspace has exactly one member, its owner. Create a shared team to collaborate.",
  },
  grant_expiry_in_past: {
    title: "That expiry date has already passed",
    describe: () =>
      "Access can only be set to end at a future date. Pick a later one and try again.",
  },
  grant_validation_failed: {
    // The engine's grant write surface (attach/update/revoke/replace) rejects
    // duplicates, cross-organization role references, and bindings at scopes
    // that can't hold them. The wire meta varies per rejection, so the copy
    // stays general; the admin UI narrates specifics inline (stage D).
    title: "That role change isn't valid",
    describe: (error) =>
      strEq(error, "reason", "viewer-right-fixed")
        ? "The right to look inside personal projects is set when a role is created. To change it, create a new role. To take the right from somebody, remove this role from them."
        : "Check the role, the scope, and whether an equivalent binding already exists, then try again.",
  },
  health_check_failed: {
    // Raised by /api/health/* probes when the canary work they exercise
    // (trace ingestion, evaluation, workflow) does not complete. Read by
    // monitoring bots far more often than people; the copy exists for the
    // human who follows the alert in.
    title: "A health check failed",
    describe: () =>
      "Part of LangWatch didn't respond to its own health probe. We're on it — no action is needed from you.",
  },
  offboard_incomplete: {
    // The offboarding transaction proves the member's access resolves to
    // nothing before committing; when the proof fails everything rolls back,
    // so nothing was half-removed.
    title: "Offboarding didn't finish",
    describe: () =>
      "Nothing was changed — the removal was rolled back. Try again, and contact support if it keeps failing.",
  },
  cannot_impersonate_admin: {
    // A deliberate denial, not a mistake to correct: admin-to-admin
    // impersonation is refused so the audit trail stays attached to whoever
    // actually acted. Saying "check your input" would invite a retry that is
    // designed never to work.
    title: "Admins can't be impersonated",
    describe: () => "This is only available for accounts that aren't admins.",
  },
  cannot_impersonate_deactivated_user: {
    title: "This account is deactivated",
    describe: () => "Its sessions were revoked on purpose. Reactivate the account first.",
  },
  user_platform_operator_email_locked: {
    title: "An operator's email address can't change",
    describe: () =>
      "Revoke their platform operator role on the Operators page first, then change the address.",
  },
  user_to_impersonate_not_found: {
    title: "User not found",
    describe: () => "They may have been removed since this page loaded.",
  },
  // The operator console's own four refusals. The reader is an operator with a
  // destructive action in front of them, so each one says which condition was
  // not met and what to do next, and none of them offers a plain retry.
  ops_operator_session_required: {
    title: "You need to be signed in",
    describe: () => "Nothing was changed. Sign in again, then try this action.",
  },
  ops_search_query_required: {
    title: "Enter something to search for",
    describe: () => "Type a search query or pick a tenant, then search the event log again.",
  },
  ops_subscription_already_active: {
    // An organization holds one active plan; a second leaves seat changes unable to pick one.
    title: "This organization already has an active subscription",
    describe: () => "Nothing was saved. Edit that one, or cancel it first.",
  },
  ops_impersonated_operator_refused: {
    // The audit trail would name the account being impersonated, not the
    // person doing the work, which is why this is refused rather than allowed.
    title: "This can't be run while impersonating",
    describe: () => "Stop impersonating and sign in as yourself to run it.",
  },
  one_password_in_production: {
    title: "The service isn't configured correctly",
    describe: () =>
      "A development-only secrets source was enabled on a production deployment. An operator needs to remove it before the service can start.",
  },
  online_evaluation_backfill_amount_required: {
    title: "An amount is needed",
    describe: () => "Enter the most this backfill may spend, then start it again.",
  },
  online_evaluation_backfill_changed: {
    title: "The evaluation changed",
    describe: () =>
      "It was edited after its traces were counted. Check the new count and cost, then start it again.",
  },
  online_evaluation_backfill_not_found: {
    title: "Backfill not found",
    describe: () => "This backfill does not exist. Reload the page to see the latest one.",
  },
  online_evaluation_backfill_preview_busy: {
    title: "The traces were counted too often",
    describe: () => "Wait a minute, then count them again.",
  },
  online_evaluation_backfill_refused: {
    title: "This evaluation cannot be backfilled",
    describe: () =>
      "Only an evaluation that is turned on, has a query and judges arriving traces can be backfilled.",
  },
  online_evaluation_backfill_running: {
    title: "A backfill is already running",
    describe: () => "Stop the running backfill or wait until it is done, then start a new one.",
  },
  online_evaluation_backtest_column_missing: {
    title: "A column is missing",
    describe: () =>
      "The dataset has no column with that name. Pick the columns again and run the backtest.",
  },
  online_evaluation_backtest_dataset_not_found: {
    title: "Dataset not found",
    describe: () => "The dataset was not found. It may have been archived. Pick another one.",
  },
  online_evaluation_backtest_topics_unsupported: {
    title: "Topics cannot be backtested on past traces",
    describe: () =>
      "Topic clustering finds topics over a whole window, not a verdict per trace. Use Your traces to group the latest window.",
  },
  online_evaluation_review_batch_closed: {
    title: "This review batch is finished",
    describe: () => "Start a new batch to review more results.",
  },
  online_evaluation_review_batch_not_found: {
    title: "Review batch not found",
    describe: () => "Reload the page to see the current batch.",
  },
  online_evaluation_review_correction_changed: {
    title: "The corrections of this result changed",
    describe: () =>
      "Your review was not kept. Read the corrections shown now, then review the result again. If you corrected it more than once, delete one correction in its trace.",
  },
  online_evaluation_review_no_results: {
    title: "No results to review yet",
    describe: () =>
      "The current version of this evaluation has not judged a trace in the last 30 days. Come back once it has.",
  },
  online_evaluation_review_unfinished: {
    title: "Review a few more results first",
    describe: (error) =>
      `A batch finishes after ${num(error, "required", 20)} reviews. ${num(error, "remaining", 0)} left.`,
  },
  online_evaluation_test_unavailable: {
    title: "Testing is not available yet",
    describe: () =>
      "Testing an online evaluation before saving it is not available for this project yet.",
  },
  one_password_unavailable: {
    title: "Secrets are unavailable",
    describe: () =>
      "The development secrets source could not be read. Sign in to it and try again.",
  },
  online_evaluations_editor_not_enabled: {
    title: "Online evaluation results aren't switched on here",
    describe: () => "This project doesn't have the new online evaluations yet.",
  },
  staff_copy_source_invalid: {
    title: "The copy's source session is not valid",
    describe: () =>
      "An organization copy names its source session by that session's own ops token, and this one was not recognised.",
  },
  staff_copy_scope_missing: {
    title: "This approval does not cover a copy",
    describe: () =>
      "A copy needs one approval for copy:source on the source organization and one for copy:target on the target, each naming the other organization.",
  },
  staff_copy_same_organization: {
    title: "The source and target are the same organization",
    describe: () => "A copy goes from one organization into a different one.",
  },
  staff_copy_approvals_mismatch: {
    title: "The two approvals do not belong together",
    describe: () => "Both approvals of a copy must come from the same agent and the same operator.",
  },
  staff_copy_direction_mismatch: {
    title: "The two approvals name different copies",
    describe: () =>
      "Each approval of a copy names the other organization, and these two do not name each other.",
  },
  staff_copy_window_closed: {
    title: "The source approval is no longer live",
    describe: () =>
      "Both approvals of a copy must be live at the same time, and the source one expired, ended or was revoked.",
  },
  staff_access_unavailable: {
    title: "Staff access is not available here",
    describe: () =>
      "This request came from a LangWatch staff key, and this server cannot record it, so it was refused.",
  },
  staff_access_revoked: {
    title: "This staff access was revoked",
    describe: () => "An operator ended this staff access, so its key no longer works.",
  },
  staff_access_expired: {
    title: "This staff access has ended",
    describe: () => "Staff access lasts one hour and this one has run out.",
  },
  staff_access_ip_mismatch: {
    title: "This key is used from another address",
    describe: () => "Staff access is pinned to the address that redeemed it.",
  },
  staff_access_operator_lost: {
    title: "The approver is no longer an operator",
    describe: () =>
      "The operator who approved this access no longer holds the platform operator grant, so it stopped.",
  },
  staff_spend_not_approved: {
    title: "This access cannot start or change runs",
    describe: () =>
      "Runs, evaluators, monitors, scenarios and dashboards spend the organization's money, and this access was approved without that. It may change datasets only.",
  },
  staff_content_not_approved: {
    title: "This access cannot read content",
    describe: () =>
      "Run results and stored files hold what the organization's users wrote, and this access was approved without content.",
  },
  staff_function_unknown: {
    title: "No such ops function",
    describe: () =>
      "The function name is not in the registry. List the functions to see every name.",
  },
  staff_function_not_approved: {
    title: "This function was not approved",
    describe: () =>
      "A staff session calls only the functions its approval named. Ask for a new approval that names it.",
  },
  staff_function_scope_mismatch: {
    title: "This function needs another scope",
    describe: () =>
      "Lookup and platform functions need ops:read; organization functions need an organization scope.",
  },
  staff_function_bad_input: {
    title: "The function input is not valid",
    describe: () =>
      "The input does not match the function's schema, or its time range is longer than 31 days.",
  },
  staff_function_bad_cursor: {
    title: "The page cursor is not valid",
    describe: () => "Pass the nextCursor of the previous page of this same function, unchanged.",
  },
  staff_function_not_found: {
    title: "Not found in this organization",
    describe: () =>
      "The project or record the function asked for is not in the approved organization.",
  },
  staff_observability_busy: {
    title: "This store is busy",
    describe: () => "It is at its limit of reads at once: one in a session, a few in all.",
  },
  staff_observability_not_configured: {
    title: "This store is not configured",
    describe: () => "This deployment names no address for the store.",
  },
  staff_observability_store_unavailable: {
    title: "The store did not answer",
    describe: () => "The store failed, refused the read or took too long.",
  },
  staff_trace_busy: {
    title: "Another trace query is running",
    describe: () => "Trace queries run one at a time in a session and a few at a time in all.",
  },
  staff_trace_too_large: {
    title: "The trace is too large to read",
    describe: () => "The trace store answered more than one read takes.",
  },
  staff_trace_query_refused: {
    title: "The TraceQL query is refused",
    describe: () =>
      "The query could not be read, or asks for a field or stage trace functions do not answer.",
  },
  staff_traces_not_configured: {
    title: "Traces are not configured",
    describe: () => "This deployment names no trace store for staff access to read.",
  },
  staff_trace_store_unavailable: {
    title: "The trace store did not answer",
    describe: () => "The trace store failed or took too long.",
  },
  staff_write_not_allowed: {
    title: "Staff access cannot make this change",
    describe: () =>
      "Staff access never removes or switches off a record, and only changes what it was approved for.",
  },
  staff_webhook_not_allowed: {
    title: "Staff access cannot send data to a webhook",
    describe: () =>
      "Staff access may set up email and Slack automations, but never one that sends data to a URL it names.",
  },
  staff_access_audit_unavailable: {
    title: "Staff access could not be recorded",
    describe: () =>
      "Every staff request is recorded before it runs, and the record could not be written, so the request was refused.",
  },
  already_redeemed: {
    title: "This request was already used",
    describe: () =>
      "An approved request gives out its key once, and this one was already redeemed.",
  },
  staff_access_not_configured: {
    title: "Staff access is not set up on this server",
    describe: () =>
      "The server has no public base URL, so it cannot build the approval link an operator opens.",
  },
  staff_access_already_ended: {
    title: "This session already ended",
    describe: () =>
      "The session was revoked, expired or ended by its agent, so there is nothing to revoke.",
  },
  staff_access_confirmation_mismatch: {
    title: "Confirmation did not match",
    describe: () => "Type the words exactly as shown to revoke every staff session.",
  },
  invalid_code_verifier: {
    title: "The code verifier does not match",
    describe: () =>
      "The agent that redeems a request must present the verifier behind the challenge it sent.",
  },
  organization_ambiguous: {
    title: "Several organizations match",
    describe: () =>
      "More than one organization answers to that slug or name. Name the one you mean by its id.",
  },
  organization_name_mismatch: {
    title: "The organization name does not match",
    describe: () => "This approval needs the organization's name typed exactly as shown.",
  },
  passkey_required: {
    title: "Add a passkey first",
    describe: () => "Staff access is approved with a passkey, and this account has none.",
  },
  staff_access_rate_limited: {
    title: "Too many access requests",
    describe: () => "An agent may make fifteen access requests an hour.",
  },
  request_not_pending: {
    title: "This request was already decided",
    describe: () => "Someone approved or denied this access request already.",
  },
  request_expired: {
    title: "This request expired",
    describe: () => "An access request waits ten minutes for an approval.",
  },
  request_not_approved: {
    title: "This request is not approved",
    describe: () => "Only an approved access request can be redeemed.",
  },
  ops_confirmation_required: {
    title: "Confirm before running this",
    describe: () => "This action can't be undone, so it has to be confirmed first.",
  },
  ops_feature_flag_unknown: {
    title: "That flag isn't one we know",
    describe: (error) => {
      const key = str(error, "key", "");
      return key
        ? `Nothing is set up under "${key}". Check the spelling, or pick one from the list.`
        : "Check the spelling, or pick one from the list.";
    },
  },
  resource_limit_exceeded: {
    title: "You've hit a plan limit",
    // Names the allowance and where it stands, because "a plan limit" leaves
    // the reader to guess which of several they just met. The seat allowances
    // get the reversible alternative too: an admin who hits one is usually
    // working down to their plan, and "upgrade" is the answer they came here to
    // avoid. Most seat refusals arrive as the upgrade modal rather than a toast,
    // and it says the same thing.
    describe: (error) => {
      const limitType = str(error, "limitType", "");
      const creationLabel = CREATION_LIMIT_LABELS[str(error, "countedAs", "") || limitType];
      if (limitType === "scenarioRuns") {
        const max = num(error, "max", 0);
        const included = max > 0 ? `${max} ${creationLabel}` : "a monthly number of scenario runs";
        return `Your plan includes ${included} and this month's are used. Upgrade your plan to keep running scenarios, or wait for the count to start again next month.`;
      }
      if (creationLabel) {
        const max = num(error, "max", 0);
        const included = max > 0 ? `${max} ${creationLabel}` : creationLabel;
        return `Your plan includes ${included}. Upgrade to create more. Everything you already have keeps working.`;
      }
      const label = SEAT_LIMIT_LABELS[limitType];
      if (!label) return "Upgrade your plan to raise it.";
      return `Your plan's ${label} are all in use. Upgrade to raise the allowance, or disable a membership from the members page to free one, which is reversible.`;
    },
  },
  // Browser-telemetry ingest (ADR-058). These answer the RUM endpoint rather
  // than a screen, so the reader is usually an engineer with the network tab
  // open — the copy names what the endpoint refused and what changes it.
  rum_ingest_disabled: {
    title: "Browser telemetry isn't enabled",
    describe: () => "Turn on browser monitoring for this project to collect it.",
  },
  rum_payload_invalid: {
    title: "That telemetry report couldn't be read",
    // The old line restated the title in HTTP vocabulary and left the reader
    // with nothing to do. A mismatched payload shape is almost always an old
    // SDK, so say that.
    describe: () => "Update the LangWatch browser SDK to the latest version, then try again.",
  },
  rum_payload_too_large: {
    title: "That telemetry report is too big",
    describe: () => "Send smaller batches of browser spans.",
  },
  rum_rate_limited: {
    title: "Too many telemetry reports",
    describe: () =>
      "Browser monitoring is sending faster than we accept. It will resume on its own.",
  },
  // ---- REST API credentials ----
  // Raised by the organization-scoped REST boundary, which an integration
  // calls with an API key rather than a session. The copy points at the key
  // because that is the only thing the caller can fix.
  missing_credentials: {
    title: "This request carried no API key",
    describe: () => "Send an organization API key as Authorization: Bearer <api-key>.",
  },
  config_claims_secret: {
    title: "The service isn't configured correctly",
    describe: () =>
      "A configuration value was declared where a secret belongs. An operator needs to correct the deployment before the service can start.",
  },
  config_collision: {
    title: "The service isn't configured correctly",
    describe: () =>
      "Two parts of the deployment give one setting two different meanings. An operator needs to correct the deployment before the service can start.",
  },
  config_refused: {
    title: "The service isn't configured correctly",
    describe: () =>
      "One or more required settings are missing or invalid. An operator needs to correct the deployment before the service can start.",
  },
  contested_credentials: {
    title: "This request carried more than one credential",
    describe: () => "Send exactly one: either an API key or a signed-in session, not both.",
  },
  invalid_credentials: {
    // Deliberately says nothing about which credential class the route
    // wanted. A key of the wrong class gets `credential_class_mismatch` and
    // is told so exactly; naming a class here as well would send everyone
    // holding a typo or a revoked key to swap a working credential.
    title: "That API key was not accepted",
    describe: () =>
      "Check the key is current and copied in full. If it was revoked or rotated, create a new one in Settings > API Keys.",
  },
  project_required: {
    // The key itself is fine. Saying "not accepted" here sends the caller to
    // rotate a working credential when all the request lacks is a project.
    title: "This request needs a project",
    describe: () =>
      "The API key reaches more than one project. Send the project id in the X-Project-Id header, or pass --project to the CLI.",
  },
  credential_class_mismatch: {
    // Both classes are named, because the fix is to swap one for the other
    // and a caller holding several keys cannot otherwise tell which is which.
    title: "That's the wrong kind of API key for this endpoint",
    describe: (error) => {
      const required = str(error, "required", "");
      return required === "organization_api_key"
        ? "This endpoint needs an organization API key, created in Settings > API Keys. The key sent belongs to a single project."
        : "Send the credential class this endpoint accepts. Organization API keys are created in Settings > API Keys.";
    },
  },
  cross_origin_refused: {
    // Seen by a developer poking the endpoint from elsewhere, never by the
    // victim of the cross-site request it exists to stop.
    title: "This endpoint only accepts requests from the LangWatch app",
    describe: () =>
      "Browser-session endpoints refuse requests from other origins. Use the API with an API key instead.",
  },
  // ---- scenario run parameters ----
  scenario_parameter_unknown: {
    // The lists and the target are our own names, not free text: the run
    // dialog needs to show the rejected name so the typo is visible, the
    // declared ones so the customer can see what they meant to write, and the
    // target because a run against another agent can accept the same name.
    title: "Nothing in this run declares a parameter by that name",
    describe: (error) => {
      const unknown = strList(error, "unknownKeys");
      const declared = strList(error, "declaredNames");
      const target = str(error, "targetLabel", "");
      const source = target
        ? `by any scenario in this run, and not by ${target}`
        : "by any scenario in this run, and not by the agent it runs against";
      const rejected =
        unknown.length > 0
          ? `${listLabels(unknown)} ${unknown.length === 1 ? "isn't" : "aren't"} declared ${source}.`
          : `One of the values supplied isn't declared ${source}.`;
      return declared.length > 0
        ? `${rejected} You can set ${listLabels(declared)}.`
        : `${rejected} This run declares no parameters at all.`;
    },
  },
  scenario_target_not_found: {
    title: "That agent or prompt is no longer available",
    describe: () =>
      "The scenario points at an agent or prompt that was removed or can no longer run. Pick another one and run it again.",
  },
  scenario_test_suite_not_found: {
    title: "That test suite isn't available",
    describe: () => "It may have been archived or removed. Reload, then pick a test suite again.",
  },
  scenario_batch_stopped: {
    title: "This run was stopped",
    describe: () => "Its run was stopped before it started. Run it again to start a new one.",
  },
  scenario_folder_slug_unavailable: {
    title: "That test suite name isn't available",
    describe: () => "Choose a different name and try again.",
  },
  scenario_generation_failed: {
    title: "Scenario generation failed",
    describe: () => "Try generating the scenario again.",
  },
  scenario_generation_timed_out: {
    title: "Scenario generation timed out",
    describe: () => "Try again in a moment, or shorten the request.",
  },
  scenario_generate_rate_limited: {
    // The author-assist spends a model call per click; the counter is the
    // project's because the invoice is.
    title: "Too many generations just now",
    describe: () => "Wait a minute, then ask the author-assist again.",
  },
  scenario_not_found: {
    title: "That test case isn't available",
    describe: () => "It may have been archived or removed. Reload and try again.",
  },
  scenario_parameter_missing: {
    title: "This run is missing a parameter value",
    describe: (error) => {
      const missing = strList(error, "names");
      const plural = missing.length > 1;
      const subject =
        missing.length > 0
          ? `${listLabels(missing)} ${plural ? "have no values" : "has no value"}.`
          : "A parameter the scenario reads has no value.";
      const remedy = plural
        ? "Set values for this run, or give each parameter a default on the scenario."
        : "Set a value for this run, or give the parameter a default on the scenario.";
      return `${subject} ${scenarioFieldLabel(error)} reads ${plural ? "them" : "it"}. ${remedy}`;
    },
  },
  scenario_parameter_values_too_large: {
    title: "This run's parameter values are too large",
    describe: (error) => {
      const limit = num(error, "limit", 65_536);
      return `A run's parameter values, the scenario's defaults included, are limited to ${limit} bytes in total. Supply smaller values for this run, or trim the scenario's defaults.`;
    },
  },
  scenario_parameter_option_invalid: {
    // The name and the options are declared configuration, not free text:
    // the dialog shows what the parameter accepts next to the refused value.
    title: "This value is not one of the parameter's options",
    describe: (error) => {
      const name = str(error, "name", "");
      const options = strList(error, "options");
      const subject = name
        ? `The value supplied for ${name} is not one it accepts.`
        : "The value supplied is not one the parameter accepts.";
      return options.length > 0
        ? `${subject} Choose one of ${listLabels(options)}.`
        : `${subject} Choose one of its declared options.`;
    },
  },
  scenario_parameter_required: {
    title: "This run is missing a required parameter value",
    describe: (error) => {
      const missing = strList(error, "names");
      const plural = missing.length > 1;
      const subject =
        missing.length > 0
          ? `${listLabels(missing)} ${plural ? "are required and have no values" : "is required and has no value"}.`
          : "A required parameter has no value.";
      return `${subject} Set ${plural ? "values" : "a value"} for this run, or give ${plural ? "them" : "it"} a default where the parameter is declared.`;
    },
  },
  scenario_parameter_template_invalid: {
    title: "This scenario's text couldn't be filled in",
    describe: (error) =>
      `${scenarioFieldLabel(error)} references a parameter in a way we can't read. Check it is written as params.name, then try again.`,
  },
  scenario_red_team_config_mismatch: {
    title: "This scenario's red team settings don't match its kind",
    describe: () =>
      "A red team scenario needs an attack goal and OWASP ids, and a standard scenario takes none. Set the kind and the attack together, then try again.",
  },
  scenario_reserved_set_id: {
    title: "This run can't be saved to that set",
    describe: () =>
      "That set belongs to LangWatch and holds a run plan's results. Leave the set empty for a one-off run, or give the run a set name of your own.",
  },
  scenario_run_export_unauthenticated: {
    title: "Log in to export simulation runs",
    describe: () => "Your session has expired. Log in and try the export again.",
  },
  scenario_run_export_forbidden: {
    title: "You can't export this project's simulation runs",
    describe: () => "Ask an admin for access to simulations on this project.",
  },
  scenario_run_rejected: {
    title: "This run cannot start as asked",
    describe: () =>
      "Check the scenario, its parameters and the target the run points at, then try again.",
  },
  // A simulation run and the batch it belongs to are addressed by id from the
  // REST surface and from the run drawer, and both go the same way: archived,
  // or filed under a project this caller is not reading. Naming which would
  // confirm whose ids exist, and the caller acts on either the same way.
  simulation_run_not_found: {
    title: "That simulation run isn't available",
    describe: () => "It may have been archived or removed. Reload and try again.",
  },
  batch_run_not_found: {
    title: "That batch isn't available",
    describe: () => "It may have been archived or removed. Reload to see the current runs.",
  },
  // ---- secret run parameters ----
  // Only names reach these strings. The value is the thing the whole feature
  // exists to keep out of anything a person or a log can read.
  scenario_secret_parameter_missing: {
    title: "This run needs a secret value",
    describe: (error) => {
      const missing = strList(error, "names");
      const plural = missing.length > 1;
      const subject =
        missing.length > 0
          ? `${listLabels(missing)} ${plural ? "are secret parameters" : "is a secret parameter"} with no value.`
          : "A secret parameter has no value.";
      return `${subject} A secret has no default, so ${plural ? "each value" : "the value"} has to be typed in for this run.`;
    },
  },
  scenario_secret_parameter_conflict: {
    title: "One name is secret in one scenario and plain in another",
    describe: (error) => {
      const names = strList(error, "names");
      const subject =
        names.length > 0
          ? `${listLabels(names)} ${names.length > 1 ? "are" : "is"} declared secret by one scenario in this run and plain by another.`
          : "A name is declared secret by one scenario in this run and plain by another.";
      return `${subject} Declare it the same way in every scenario, or rename one of them, then start the run again.`;
    },
  },
  scenario_secret_parameter_in_text: {
    title: "A scenario reads a secret parameter in its own text",
    describe: (error) => {
      const names = strList(error, "names");
      const subject =
        names.length > 0
          ? `${scenarioFieldLabel(error)} reads ${listLabels(names)}, which ${names.length > 1 ? "are secret parameters" : "is a secret parameter"}.`
          : `${scenarioFieldLabel(error)} reads a secret parameter.`;
      return `${subject} A secret reaches the target as secrets.name and cannot be written into the scenario text, because that text is recorded with the run.`;
    },
  },
  scenario_field_unknown: {
    // The names are our own identifiers, not free text: the editor shows the
    // refused name beside the ones the suite declares so the typo is visible.
    title: "This scenario carries a value for a field its test suite does not declare",
    describe: (error) => {
      const unknown = strList(error, "identifiers");
      const declared = strList(error, "declared");
      const subject =
        unknown.length > 0
          ? `${listLabels(unknown)} ${unknown.length > 1 ? "are" : "is"} not declared by the test suite.`
          : "The value names a field the test suite does not declare.";
      const hint =
        declared.length > 0 ? ` It declares ${listLabels(declared)}.` : " It declares no fields.";
      return `${subject}${hint} Add the field to the test suite, or remove the value.`;
    },
  },
  scenario_field_type_invalid: {
    title: "A field value does not match the type its test suite declares",
    describe: (error) => {
      const identifier = str(error, "identifier", "");
      const type = str(error, "type", "");
      const subject = identifier
        ? `The value of ${identifier} cannot be read as ${type || "its declared type"}.`
        : "One value cannot be read as the type the test suite declares.";
      return `${subject} Enter a value of that type, or leave the field empty.`;
    },
  },
  scenario_stale_version: {
    // Nothing was written: the save is refused before the update, so the copy
    // can promise the customer's own edit is still theirs to redo.
    title: "This test case changed since you loaded it",
    describe: () => "Reload to pick up the latest version, then make your change again.",
  },
  scenario_version_not_found: {
    title: "That version is not available",
    describe: () =>
      "It may have been removed. Open the history to see what this scenario still has.",
  },
  // ---- billing ----
  billing_customer_email_required: {
    title: "Add a billing email first",
    describe: () => "Billing needs an email address on the account before this can go through.",
  },
  billing_facts_unavailable: {
    // An ops read of billing on a deployment that runs no subscriptions or holds no Stripe key.
    title: "Billing facts are not available here",
    describe: (error) =>
      strEq(error, "reason", "no_payment_provider")
        ? "This deployment has no payment provider configured, so it has no Stripe prices to read."
        : "This deployment does not bill through LangWatch Cloud, so it holds no subscriptions or prices to read.",
  },
  billing_only_keeps_billing: {
    // Billing is the whole of a Billing-only membership (ADR-205); without it nothing is taken away.
    title: "A Billing-only member always pays",
    describe: () =>
      "Billing only is the whole of their membership. To stop them paying, remove them from the organization, or move them to a seat role first.",
  },
  billing_only_no_team_access: {
    // The Billing-only person reaches the plan and invoices, never a project (ADR-205).
    title: "A Billing-only member joins no team",
    describe: () =>
      "Billing only covers the plan, the card and the invoices. To give them a team, invite them with a seat role, or change a current member's role to a seat role first.",
  },
  billing_plan_price_missing: {
    // fault: platform. The plan the customer picked has no price set up on our
    // side, so there is nothing for them to correct — and telling them to
    // "check their input" would send them hunting for a field that isn't wrong.
    title: "This plan isn't ready to buy yet",
    describe: () => "We've been notified. Contact support if you need it sooner.",
  },
  billing_price_catalogue_too_large: {
    // fault: platform. An ops read of the price catalogue; answering part of it would mislead.
    title: "The price catalogue is too large to read",
    describe: () =>
      "The Stripe account holds more prices than this read covers, so it answers none rather than part of them.",
  },
  billing_currency_unsupported: {
    // Account state, not an outage, and not fixable from the UI: the account is
    // locked to a currency we don't price plans in, so retrying never helps.
    title: "This plan isn't available in your billing currency",
    describe: () => "Contact support and we'll get you onto the right plan.",
  },
  credit_amount_below_minimum: {
    // ADR-250: the smallest purchase is $10, named by the dialog's own limit.
    title: "That amount is below the minimum",
    describe: (error) =>
      `Credits are sold from $${num(error, "minimumUsd", 10)}. Choose a larger amount.`,
  },
  credit_amount_above_maximum: {
    title: "That amount is above the maximum",
    describe: (error) =>
      `Credits are sold up to $${num(error, "maximumUsd", 5000).toLocaleString("en-US")} at a time. Choose a smaller amount, or buy twice.`,
  },
  auto_top_up_threshold_out_of_range: {
    // ADR-253: the threshold runs from $5 up to the top-up amount.
    title: "That auto top-up threshold is out of range",
    describe: (error) =>
      `Choose a threshold from $${num(error, "minimumUsd", 5)} up to the amount you add ($${num(error, "maximumUsd", 10)}).`,
  },
  auto_top_up_limit_out_of_range: {
    title: "That monthly limit is out of range",
    describe: (error) =>
      `Choose a monthly limit from the amount you add ($${num(error, "minimumUsd", 10)}) up to $${num(error, "maximumUsd", 50000).toLocaleString("en-US")}.`,
  },
  auto_top_up_unavailable: {
    title: "Auto top-up is not available here",
    describe: () =>
      "Auto top-up is not available for this organization yet. Buy credits without it, or contact support.",
  },
  credits_unavailable: {
    title: "Prepaid credits are not available here",
    describe: (error) =>
      strEq(error, "reason", "not_cloud")
        ? "Prepaid credits are sold on LangWatch Cloud only."
        : "Prepaid credits are not available for this organization yet. Contact support if you need them.",
  },
  billing_customer_deleted: {
    // fault: platform. Our stored billing profile points at a record the
    // provider has deleted. Nothing the customer can do, and retrying is not
    // it — recovery is an operator action.
    title: "This account's billing profile isn't active",
    describe: () => "We've been notified. Contact support to get set back up.",
  },
  billing_provider_unavailable: {
    // fault: provider. Only raised for rate limiting or an unreachable
    // provider, so waiting genuinely is the action — and nothing happened,
    // which is the first thing anyone wants to know.
    title: "Billing is busy right now",
    describe: () => "Nothing was charged. Try again in a moment.",
  },
  billing_quote_expired: {
    // fault: customer. Nothing broke — the dialog sat open long enough that
    // the amount we quoted is no longer the amount that would be charged, so
    // we refuse rather than charge a different number than the one on screen.
    // The action is to reopen, which is a real action the customer can take.
    title: "This quote is out of date",
    describe: () => "Nothing was charged. Close this and open it again to see the current amount.",
  },
  seat_billing_unavailable: {
    // fault: provider. The payment provider didn't answer. Nothing was
    // charged, and saying so is the first thing anyone wants to know.
    title: "Seat billing is unavailable right now",
    describe: () => "Nothing was charged. Try again in a moment.",
  },
  seat_quantity_below_in_use: {
    // fault: customer. The seat count asked for is below the seats of that kind
    // in use (full seats never below one), so nothing changed or was charged.
    title: "That's too few seats",
    describe: (error) => {
      const minimum = num(error, "minimum", 0);
      const kind = strEq(error, "seat", "developer") ? "developer " : "";
      return minimum > 0
        ? `Nothing changed. Choose at least ${minimum} ${kind}${minimum === 1 ? "seat" : "seats"}.`
        : `Nothing changed. Choose at least as many ${kind}seats as are in use.`;
    },
  },
  subscription_already_active: {
    // fault: customer. A checkout was asked for while a plan is live, so we
    // started nothing. Plan changes and cancelling go through the billing
    // portal, which an organization administrator opens.
    title: "This organization already has a plan",
    describe: () =>
      "Nothing was charged. Ask an organization admin to change the plan from the billing settings.",
  },
  subscription_ambiguous: {
    // fault: platform. Two live plans on one account, which only an operator
    // can have created and only an operator can resolve. Nothing was charged,
    // and that is the first thing the customer wants to know on a money path.
    title: "Seat changes need a hand from us",
    describe: () =>
      "Nothing was charged and nothing changed. Our team has to sort out your plan first. Contact support if it can't wait.",
  },
  subscription_not_linked: {
    // fault: platform. The plan is active but our record of it was never
    // connected to the billing provider's, so seat changes can't be made from
    // the app. Waiting doesn't fix it — reconnecting is an operator action —
    // so the copy must not suggest retrying.
    title: "Seat changes need a hand from us",
    describe: () =>
      "Your plan is active, but seat updates aren't available from here yet. Contact support and we'll finish the setup.",
  },
  subscription_sync_failed: {
    // fault: platform. Our copy of the plan is behind the payment provider's;
    // it usually catches up on its own, so the action is to wait and reload.
    title: "Your plan details are out of date",
    describe: () =>
      "We've been notified, and this usually catches up on its own. Reload in a few minutes.",
  },
  usage_report_failed: {
    // fault: platform. Reporting usage is ours to get right.
    title: "Couldn't build that usage report",
    describe: () => "We've been notified. Try again in a moment.",
  },
  /**
   * A capability this deployment did not compose, reached anyway.
   *
   * Not a blip and not the customer's doing: the process answering was built
   * without the service behind this door, so a retry lands on the same answer.
   * The copy says the deployment lacks it rather than that something failed,
   * because "try again" would be an invitation to keep pressing.
   */
  secret_absent: {
    title: "The service isn't configured correctly",
    describe: () =>
      "A required secret is not set on this deployment. An operator needs to provide it before the service can start.",
  },
  secret_claimed_twice: {
    title: "The service isn't configured correctly",
    describe: () =>
      "Two parts of the service each claim the same credential. An operator needs to resolve which one owns it before the service can start.",
  },
  secret_sealed: {
    title: "Something went wrong on our side",
    describe: () =>
      "The service asked for a secret at the wrong time. This is a fault on our side.",
  },
  secret_undeclared: {
    title: "Something went wrong on our side",
    describe: () =>
      "The service asked for a secret it never declared. This is a fault on our side.",
  },
  secrets_preflight_failed: {
    title: "The service isn't configured correctly",
    describe: () =>
      "One or more required secrets are not set on this deployment. An operator needs to provide them before the service can start.",
  },
  database_busy: {
    title: "We're busy right now",
    describe: () =>
      "Too many requests reached the database at once. Wait a few seconds and try again.",
  },

  service_unavailable: {
    title: "This deployment doesn't offer that",
    describe: () =>
      "The service behind this action isn't part of this deployment. Ask whoever runs it whether it can be enabled.",
  },
  session_is_current: {
    title: "That is the browser you are using",
    describe: () =>
      "Signing out of this one is a different action. Use the sign-out control instead.",
  },

  subscription_service_unavailable: {
    // Not a blip: this is raised only when a Stripe-dependent action runs on a
    // self-hosted deployment, where there is no billing provider at all. The
    // old "try again in a moment" invited the customer to keep retrying a
    // permanent condition.
    title: "Billing isn't available here",
    describe: () => "This is a self-hosted deployment, so plans are managed outside the app.",
  },

  // ---- analytics ----
  analytics_aggregate_unattended_read: {
    // A scheduled report or alert runs with no person behind it, so there is
    // no grant to read the member projects through. The chart still works
    // when someone opens it.
    title: "Reports and alerts aren't available on a group project yet",
    describe: () =>
      "Open the chart on the group project to see it, or set the report or alert up on a member project.",
  },
  analytics_filter_key_required: {
    title: "This filter needs a key",
    describe: (error) =>
      `"${safeProse(str(error, "filterField", "This filter"))}" filters by a key, ` +
      "such as a metadata key or a metric, so a plain list can't be applied. " +
      "Pick the key, then the values.",
  },
  analytics_filter_value_unsupported: {
    title: "This filter value isn't one of its options",
    describe: (error) =>
      `"${safeProse(str(error, "filterField", "This filter"))}" accepts only its option values, ` +
      "such as true or false. Pick one of the options listed for it.",
  },
  analytics_series_percentage_unsupported: {
    // A percentage is the series divided by the same measurement without the
    // series' own filters. A per-entity measurement (average per user, sum per
    // thread) also changes which entities exist once filtered, so the two
    // halves stop being comparable — the author has to drop one of the two.
    title: "This series can't be shown as a percentage",
    describe: () =>
      "Turn the percentage toggle off for this series, or remove its per user, per thread or per customer breakdown.",
  },
  // ---- identity ----
  identity_verification_invalid: {
    title: "That verification link didn't work",
    describe: () =>
      "Open the newest verification email and finish confirming from the place where you requested it.",
  },
  identity_verification_expired: {
    title: "That verification link has expired",
    describe: () => "Request a new verification email and use the newest link.",
  },
  // Deliberately NOT "didn't work" and not "expired": the link is still good
  // and the person did nothing wrong, so the copy asks for the one thing that
  // actually resolves it rather than sending them back to their inbox for a
  // new email they do not need.
  identity_verification_not_settled: {
    title: "We're still confirming that address",
    describe: () =>
      "Your confirmation went through and we're finishing up. Open the same link again in a moment.",
  },
  identity_identifier_already_held: {
    title: "That address is already on your account",
    describe: () =>
      "You can already sign in with it. To add another way in, use a different address.",
  },
  identity_identifier_not_found: {
    title: "That sign-in method is no longer on your account",
    describe: () => "Refresh the page to see your current sign-in methods, then try again.",
  },
  identity_identifier_not_verifiable: {
    title: "That sign-in method can't be verified right now",
    describe: () =>
      "It is already verified, or it was removed. Refresh the page to see its current state.",
  },
  // ADR-128 §12. Both are races rather than mistakes: a review queue is read
  // by people, and the world moves between reading it and clicking.
  identity_match_suggestion_not_found: {
    title: "That match suggestion is no longer there",
    describe: () =>
      "Somebody may have confirmed it already, or it stopped being suggested. Reload to see the current list.",
  },
  identity_already_linked: {
    title: "This person is already linked to an account",
    describe: () =>
      "Someone linked them while this list was open. Reload to see who they are linked to.",
  },
  identity_erased: {
    title: "This person has been erased",
    describe: () =>
      "Their details were removed at their request, so they can no longer be linked to an account. Reload to see the current list.",
  },
  identity_primary_must_demote_first: {
    title: "Your primary sign-in method can't be removed",
    describe: () => "Make another verified sign-in method primary first, then remove this one.",
  },
  identity_primary_requires_verified: {
    title: "Only a verified sign-in method can be primary",
    describe: () => "Verify this sign-in method first, then make it primary.",
  },
  identity_detach_strands_user: {
    // Covers both shapes of the same problem: nothing verified left at all,
    // and nothing left that a recovery message could reach. The remedy is
    // the same either way, so the copy names the one that always works.
    title: "You'd have no way back into your account",
    describe: () =>
      "This is your last way in, or the last one we could reach you at. Add a verified email address first, then remove this one.",
  },
  // better-auth's own code, raised by the passkey-removal guard in
  // `modules/identity/process/src/services/better-auth-identity-storage.service.ts`
  // on the mounted `/passkey/delete-passkey` route, which is not translated
  // into one of our own subclasses. See `app-codes.ts` for why it is spelled
  // SCREAMING_CASE rather than our usual snake_case.
  //
  // Its sibling `MFA_REQUIRED_BY_ORGANIZATION` guards `/two-factor/disable`,
  // which has no route here yet: nothing raises it, so its copy was removed
  // rather than left to read as coverage we do not have. It comes back with
  // the two-step-verification gate.
  LAST_WAY_IN: {
    title: "You'd have no way back into your account",
    describe: () => "That is the only way into this account. Add another way to sign in first.",
  },
  identity_mfa_code_invalid: {
    // Deliberately says nothing about whether two-step verification is even
    // set up on this account. A wrong code and a code for an enrollment
    // nobody holds read identically here, on purpose.
    title: "That code didn't work",
    describe: () => "Check your authenticator app for the current code and enter it again.",
  },
  identity_mfa_enrollment_expired: {
    title: "That setup took too long",
    describe: () => "Start setting up two-step verification again, and scan the new code.",
  },
  identity_mfa_locked_out: {
    title: "Too many incorrect codes",
    describe: () =>
      "Wait a few minutes and try again. If you've lost your authenticator, use a backup code or ask an administrator to reset it.",
  },
  identity_mfa_backup_codes_exhausted: {
    title: "You've used every backup code",
    describe: () =>
      "Sign in with your authenticator app and generate a new set, or ask an administrator to reset two-step verification for you.",
  },
  identity_mfa_password_invalid: {
    title: "That password didn't match",
    describe: () => "Enter the password you sign in to LangWatch with, then try again.",
  },
  identity_mfa_required_by_organization: {
    title: "An organization you belong to requires two-step verification",
    describe: () =>
      "You can't turn it off while you're a member. Ask an administrator to lift the requirement, or leave the organization first.",
  },
  identity_mfa_requirement_not_licensed: {
    title: "Requiring two-step verification needs the Enterprise plan",
    describe: () =>
      "Your organization's plan doesn't include this control. Members can still set two-step verification up on their own accounts. Talk to your account team about upgrading to require it of everybody.",
  },
  identity_mfa_enrollment_required: {
    // Not an authentication failure: nobody is signed out and every other
    // organization still works. The copy has to make that obvious, or people
    // read it as a session problem and try signing in again.
    title: "This organization requires two-step verification",
    describe: () =>
      "Set up two-step verification to continue here. You're still signed in, and your other organizations are unaffected.",
  },
  identity_passkey_already_registered: {
    title: "That passkey is already on your account",
    describe: () =>
      "You can sign in with it now. To add a different one, use another device or security key.",
  },
  identity_password_rejected: {
    title: "That password wasn't accepted",
    describe: () =>
      "Choose one of at least 8 characters, with at least one character that is not a space.",
  },
  identity_password_reset_required: {
    title: "Choose a new password to sign in",
    describe: () =>
      "Your password needs to be replaced before you can use it again. We will email you a link to set a new one.",
  },
  identity_reset_link_invalid: {
    // Expired, already spent and never issued collapse to one answer on purpose.
    title: "That password reset link no longer works",
    describe: () =>
      "It may have expired or already been used. Request a new one and open the newest email.",
  },
  identity_sign_in_refused: {
    // Never says which half was wrong: specs/auth/sign-in-failure-messages.feature.
    title: "That email or password is wrong",
    describe: () =>
      "Check both and try again. If you have forgotten the password, reset it from the sign-in screen.",
  },
  identity_passkey_ceremony_failed: {
    title: "That passkey attempt didn't finish",
    describe: () =>
      "It may have been cancelled or timed out. Try again, or use another way to sign in.",
  },
  identity_passkey_not_recognized: {
    // Same answer whether the credential belongs to somebody else or to
    // nobody: this endpoint does not tell callers which passkeys exist.
    title: "We couldn't use that passkey",
    describe: () =>
      "Try again, or sign in another way and check which passkeys are on your account.",
  },
  cannot_impersonate_without_second_factor: {
    title: "Set up two-step verification first",
    describe: () =>
      "This organization requires two-step verification, so viewing it as another person requires it on your own account too.",
  },
  cannot_reimpersonate_while_impersonating: {
    title: "Stop the current impersonation first",
    describe: () =>
      "You are already viewing the product as somebody else. Return to your own account, then start the new one.",
  },
  sso_sign_in_refused: {
    title: "Single sign-on refused this sign-in",
    describe: () =>
      "Your identity provider answered, but the answer did not match a connection this organization accepts. Sign in again through your organization's single sign-on link, or ask an administrator.",
  },
  sso_test_arrival_cannot_create_organization: {
    title: "Finish setting up single sign-on first",
    describe: () =>
      "This sign-in was the test your connection needs, so it is not a new workspace. Go back to the single sign-on setup in the organization you were proving and finish activating it.",
  },
  sso_assertion_without_address: {
    title: "Your identity provider sent no email address",
    describe: () =>
      "LangWatch needs the address your identity provider holds for you to find your organization. Ask your administrator to release the email attribute to LangWatch.",
  },
  sso_setup_address_mismatch: {
    title: "That sign-in came from a different address",
    describe: () =>
      "Until this connection is live, only the person who registered it can test it, and your identity provider signed in somebody else. Sign in at your identity provider as the person who registered the connection.",
  },
  sso_domain_not_verified: {
    title: "This domain is not verified yet",
    describe: () =>
      "Single sign-on only admits people from a domain your organization has proven it owns. If you are setting up single sign-on, verify the domain in Settings > Authentication > Identity provider and try again. Otherwise, ask whoever manages single sign-on to verify it.",
  },
  sso_domain_proof_lapsed: {
    title: "This domain's proof has lapsed",
    describe: () =>
      "The DNS record that proved ownership of this domain is no longer there. Restore it, or verify the domain again, to re-enable single sign-on for it.",
  },
  sso_credentials_required: {
    title: "The connection needs its credentials",
    describe: () =>
      "Add the client ID and secret for OpenID Connect, or the signing certificate for SAML, before this connection can be registered.",
  },
  sso_issuer_mismatch: {
    // Names both addresses: they are public, and the fix is to make them equal.
    title: "The identity provider names a different issuer",
    describe: (error) =>
      `This connection expects ${str(error, "expected", "its issuer")}, and the identity provider sent ${str(error, "received", "a different one")}. Use the issuer the identity provider names. For Microsoft Entra ID that is https://login.microsoftonline.com/<tenant id>/v2.0 with the tenant id of the app registration, not a user's home tenant and not common or organizations.`,
  },
  sso_issuer_multi_tenant: {
    title: "Use your tenant's own issuer",
    describe: (error) =>
      `${str(error, "issuer", "That address")} is a Microsoft Entra ID multi-tenant endpoint, and no sign-in token carries it as the issuer. Use https://login.microsoftonline.com/<tenant id>/v2.0 with the tenant id of the app registration.`,
  },
  sso_issuer_unreachable: {
    title: "The identity provider could not be reached",
    describe: () =>
      "LangWatch could not read the provider's discovery document at the issuer address you entered. Check the address, and that the provider is reachable from the internet.",
  },
  sso_saml_metadata_invalid: {
    title: "The SAML metadata could not be read",
    describe: () =>
      "The metadata you provided is not a valid SAML identity provider document. Download it again from your provider and paste it whole.",
  },
  sso_certificate_invalid: {
    title: "The signing certificate could not be read",
    describe: () =>
      "The certificate is not a valid X.509 certificate in PEM form. Copy it again from your identity provider, including the BEGIN and END lines.",
  },
  sso_migration_finalization_blocked: {
    title: "Finishing the migration is blocked",
    describe: () =>
      "Something still has to happen before the old connection can be retired. The setup page lists what.",
  },
  sso_connection_invalid_transition: {
    title: "This single sign-on connection has moved on",
    describe: () =>
      "Someone else changed it, or it is no longer at the step this action applies to. Refresh to see where it is now.",
  },
  sso_connection_already_registered: {
    title: "This organization already has that connection",
    describe: () =>
      "Single sign-on is set up once per organization. Refresh to see the connection it already has, and change that one instead of registering another.",
  },
  sso_connection_not_found: {
    title: "That single sign-on connection is not here any more",
    describe: () =>
      "It may have been removed while this page was open. Refresh to see what your organization has now.",
  },
  sso_connection_domain_taken: {
    // Says the domain is spoken for and stops there: which organization holds
    // it is not something a second claimant is entitled to learn from a
    // refusal. Support has the history and can say more to the right person.
    title: "That domain is already verified elsewhere",
    describe: () =>
      "Another single sign-on connection has already proved ownership of this domain. Contact support to resolve the claim.",
  },
  sso_activation_domain_unproved: {
    title: "Prove a domain first",
    describe: () =>
      "Nobody can be sent to your identity provider until a domain is proved to be yours. Claim the domain and publish the record we give you.",
  },
  sso_activation_test_sign_in_missing: {
    title: "Sign in through it once first",
    describe: () =>
      "Going live rests on a sign-in that actually worked. Use the test sign-in to go to your identity provider and come back, then try again.",
  },
  sso_activation_arrivals_undecided: {
    title: "Say who this connection lets in",
    describe: () =>
      "Somebody signs in through your identity provider and you have never seen them before — they can join on a domain you verified, they can ask and wait for your approval, or they can be turned away. Choose one, then turn the connection on.",
  },
  sso_license_required: {
    title: "Single sign-on needs an active licence",
    describe: () =>
      "Activate an enterprise licence on this installation, and you can set single sign-on up here. A licence activated a moment ago reaches every server within a minute.",
  },
  sso_self_serve_unavailable: {
    title: "Setting single sign-on up yourself isn't switched on yet",
    describe: () =>
      "Talk to us and we'll set your connection up with you, or switch this on for your organization.",
  },
  sso_activation_break_glass_missing: {
    title: "Name someone who can still get in",
    describe: () =>
      "Before single sign-on decides who gets in, one person needs to be able to sign in with a password in case the identity provider stops working. Grant a way back in, then try again.",
  },
  sso_connection_activation_blocked: {
    title: "This connection isn't ready to go live",
    describe: () =>
      "Turning it on needs a verified domain, a successful test sign-in, and a way for someone to get in without the identity provider.",
  },
  sso_connection_string_edit_retired: {
    title: "Single sign-on is configured on the connection now",
    describe: () =>
      "The old domain and provider fields no longer control where anyone signs in. Change the organization's single sign-on connection instead.",
  },
  sso_connection_teardown_strands_users: {
    title: "Removing this connection would lock people out",
    describe: () =>
      "Some people can only sign in through it. Give them another verified sign-in method first, then remove it.",
  },
  sso_domain_claim_pending: {
    // Reached by one claim only now: one on a domain somebody else already
    // proved. Says the claim is being looked at and nothing about who is
    // looking or who holds the domain — neither is the reader's to know.
    title: "We're still reviewing this domain",
    describe: () =>
      "You can prove the domain as soon as the review is done. We'll let you know, and nothing else about your setup is waiting on it.",
  },
  sso_domain_lookup_failed: {
    // Deliberately NOT the words above. We did not look and find nothing —
    // we could not look, so "publish it and check again" would send an
    // administrator to change a record that is already correct. The words
    // say to try again and name no resolver, nameserver or timeout.
    title: "We couldn't check your domain just now",
    describe: () =>
      "Looking your domain's records up didn't work this time. Nothing about your setup changed — try again in a few minutes, and tell us if it keeps happening.",
  },
  sso_domain_proof_expired: {
    title: "That record has expired",
    describe: () =>
      "Ask for a fresh one and publish it — your approved domain is unaffected, and you don't start over.",
  },
  sso_domain_proof_not_found: {
    title: "We couldn't find that record yet",
    describe: () =>
      "Publish the record shown here on your domain, then check again. Changes to DNS can take a while to reach us.",
  },
  sso_connection_operator_act_required: {
    // Read by two very different people: a LangWatch operator whose session
    // is no longer on the staff list, and an organization administrator who
    // found the command another way. The words serve the second, because the
    // first can read the trace id — and they point at the thing that IS
    // available to an administrator rather than stopping at "no".
    title: "Only LangWatch can decide this",
    describe: () =>
      "Approving a domain claim and vouching for a domain are LangWatch's to do. Prove the domain by publishing the record we give you, or contact support.",
  },
  sso_saml_not_self_serve: {
    title: "SAML connections are set up with us",
    describe: () =>
      "Single sign-on you can set up yourself is OpenID Connect for now. Contact support to set up SAML and we will do it with you.",
  },
  sso_existing_account_unconfirmed: {
    title: "An account with this address already exists",
    describe: () =>
      "Its address was never confirmed, so single sign-on can be added only once your organization has verified the domain, and not while your identity provider reports the address as unverified. Sign in the way you did before, or ask whoever manages single sign-on to check both.",
  },
  sso_member_deactivated: {
    title: "Your access has been turned off",
    describe: () =>
      "Your organization's directory has turned off your access. Ask an administrator of your organization.",
  },
  identity_link_proposal_not_found: {
    title: "That waiting sign-in is no longer there",
    describe: () =>
      "It was decided or withdrawn since this page was loaded. Reload the person and look at what is waiting now.",
  },
  identity_link_proposal_resolved: {
    title: "Somebody already decided this sign-in",
    describe: (error) => {
      const outcome =
        str(error, "decidedOutcome", "decided") === "confirmed" ? "confirmed" : "rejected";
      const by = str(error, "decidedByActorId", "");
      return by
        ? `It was ${outcome} by ${by}. Reload the person to see what changed, and talk to them before deciding anything else here.`
        : `It was ${outcome} already. Reload the person to see what changed.`;
    },
  },
  identity_link_proposed: {
    title: "An administrator needs to confirm this sign-in",
    // Deliberately says nothing about whether an account exists, who holds the
    // address, or what the evidence was. This is answered to whoever arrived,
    // and that is not necessarily the owner of the address.
    describe: () =>
      "Your workspace administrator has been asked to confirm it. Try again once they have.",
  },
  identity_jit_disabled: {
    title: "This workspace does not create accounts automatically",
    describe: () => "Ask a workspace administrator to invite you, then sign in again.",
  },
  identity_unsupported_storage_query: {
    title: "We couldn't read your sign-in methods",
    describe: () =>
      "Nothing was changed, and we've been alerted. Try again in a moment, and contact support if it keeps happening.",
  },
  // Raised when the account was refused before any of it was recorded, so the
  // copy can promise nothing was half-created — that promise is the whole
  // reason the refusal is loud rather than a silent partial success.
  identity_engine_unavailable: {
    title: "We couldn't finish setting up your account",
    describe: () =>
      "Nothing was created, and we've been alerted. Try again in a moment, and contact support if it keeps happening.",
  },
  identity_email_in_use: {
    title: "That email address is already in use",
    describe: () =>
      "Another account already holds it. Sign in with that account, or use a different address here.",
  },

  // ---- governance ----
  agent_registry_entry_not_found: {
    title: "Agent not found in the registry",
    describe: () => "No agent in this organisation's registry has that id.",
  },
  agent_stop_already_open: {
    title: "This agent already has an open stop",
    describe: () =>
      "Approve, deny or restore the stop that is open before you request another one.",
  },
  agent_stop_not_found: {
    title: "Stop not found",
    describe: () => "No kill switch stop in this organisation has that id.",
  },
  agent_stop_not_pending: {
    title: "This stop is no longer waiting for an approval",
    describe: () => "Someone already approved or denied it. Reload to see its status.",
  },
  agent_stop_not_restorable: {
    title: "This stop cannot be restored",
    describe: () => "Only a quarantined stop, or one that failed, can be restored.",
  },
  agent_stop_not_retryable: {
    title: "This stop cannot be retried",
    describe: () => "Only a stop that is quarantined, or one that failed, can be stopped again.",
  },
  agent_stop_plan_changed: {
    title: "The stop plan changed",
    describe: () => "Someone edited this agent's stop plan. Check the targets again, then confirm.",
  },
  agent_stop_plan_conflict: {
    title: "Someone else saved this stop plan",
    describe: () => "Your changes were not saved. Reload the plan, then make your changes again.",
  },
  agent_stop_plan_empty: {
    title: "This agent has no stop plan",
    describe: () =>
      "Add a serving endpoint, a Bedrock agent alias or a virtual key to its stop plan first.",
  },
  agent_stop_self_approval: {
    title: "The credential that requested a stop cannot approve it",
    describe: () => "Ask another person or API key with governance:manage to approve it.",
  },
  agent_stop_target_invalid: {
    title: "A stop plan target is not valid",
    describe: () =>
      "Each target must name a Databricks source, an AWS connection or a virtual key of this organisation.",
  },
  agent_stop_target_not_found: {
    title: "A stop plan target does not exist",
    describe: () =>
      "The Bedrock agent alias or serving endpoint was not found. Check its region, ids or name.",
  },
  governance_aws_connection_in_use: {
    title: "This AWS connection is still in use",
    describe: () =>
      "A stop plan target or a stop that is not restored yet signs with it. Remove those targets or restore the stop first.",
  },
  governance_aws_connection_not_found: {
    title: "AWS connection not found",
    describe: () => "No AWS connection in this organisation has that id.",
  },
  anomaly_rule_not_found: {
    title: "Anomaly rule not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  ingestion_source_not_found: {
    title: "Ingestion source not found",
    describe: () => "It may have been archived. Reload to see the current list.",
  },
  instant_eval_already_finished: {
    title: "That run is already over",
    describe: () => "There is nothing left to cancel.",
  },
  instant_eval_classifier_not_configured: {
    title: "Instant Evals need a judge on this installation",
    describe: () =>
      "Instant Evals are on for this project, but this installation has nothing to judge with yet. Ask whoever runs it to connect it to LangWatch with a license that includes Instant Evals.",
  },
  instant_eval_classifier_unavailable: {
    title: "The judgements couldn't be made right now",
    describe: () => "The query ran, but nothing could be judged. Try again in a moment.",
  },
  instant_eval_decision_model_key_invalid: {
    title: "The Instant Evals model's key couldn't be used",
    describe: () =>
      "Your model provider refused the key for this project's Instant Evals model, or it has none. Check it in Settings > Model Providers.",
  },
  instant_eval_decision_model_not_found: {
    title: "The Instant Evals model wasn't found",
    describe: () =>
      "Your model provider could not find the model or deployment set for this project's Instant Evals. Check its name in Settings > Model Providers.",
  },
  instant_eval_estimate_unavailable: {
    title: "We couldn't work out the size of this run",
    describe: () => "The estimate failed on our side. Try again, or start the run without one.",
  },
  instant_eval_free_budget_exhausted: {
    title: "Your free Instant Evals budget is used up",
    // Both numbers are on the error, and the reader is deciding whether to
    // upgrade, so the sentence says what the free allowance was and where
    // upgrading is done rather than leaving them to find the plan page.
    describe: (error) => {
      const budget = error.meta.budgetUsd;
      const allowance = typeof budget === "number" ? `$${budget.toFixed(2)}` : "the free";
      return `Organizations without a paid plan can judge up to ${allowance} of text in total. Upgrade your plan under Settings, Plan & billing to keep running Instant Evals.`;
    },
  },
  instant_eval_gateway_budget_exceeded: {
    title: "A gateway budget stopped Instant Evals",
    // The budget is one the customer set to block, so the way out is theirs:
    // raise or remove it. The scope says whose budget it is.
    titleFor: (error) => {
      const owner = budgetMetaWord(error, "scope", BUDGET_SCOPE_OWNERS);
      return owner ? `${owner} gateway budget stopped Instant Evals` : undefined;
    },
    describe: () =>
      "The budget is set to block once it is reached, and Instant Evals count against it. Raise or remove it under AI Gateway, Budgets to keep judging.",
  },
  instant_eval_memory_judge_in_production: {
    title: "This installation's Instant Evals judge is for development only",
    describe: () =>
      "The installation is set to a stand-in judge that cannot run in production. Ask whoever runs it to configure a real judge.",
  },
  instant_eval_not_enabled: {
    title: "Instant Evals aren't available yet",
    describe: () =>
      "Instant Evals are off for this organization. Ask an organization admin how to switch them on, or contact us.",
  },
  instant_eval_not_found: {
    title: "That run doesn't exist",
    describe: () => "The run may have been deleted, or the id may belong to another project.",
  },
  instant_eval_opt_in_not_offered: {
    title: "Ask us to switch Instant Evals on",
    // Hosted off is not something to ask for: the organization's own decision model is the way.
    titleFor: (error) =>
      error.meta.deployment === "hosted_off"
        ? "LangWatch's hosted model is off for this organization"
        : undefined,
    describe: (error) => {
      if (error.meta.deployment === "hosted_off") {
        return "Run Instant Evals on your own decision model: pick one in the Instant Evals column of Default models.";
      }
      return error.meta.deployment === "self_hosted"
        ? "A self-hosted install gets Instant Evals from its license, or from whoever runs it when it has its own judge key, never from this switch. Contact us to add them to your license."
        : "LangWatch switches Instant Evals on for an enterprise plan. Contact us to get them.";
    },
  },
  instant_eval_query_budget_exceeded: {
    title: "That's too much text to judge in one query",
    describe: () =>
      "Ask for fewer rows, or extract less text from each one. To judge the whole selection, run it as a job instead.",
  },
  instant_eval_query_invalid: {
    title: "That query can't run as a job",
    describe: (error) => {
      const parameters = error.meta.parameters;
      // The named parameters are the whole of the fix, so the copy repeats them
      // rather than sending the reader back to the statement to guess which
      // ones a job cannot fill.
      return Array.isArray(parameters) && parameters.length > 0
        ? `Remove ${parameters.join(", ")} from the query and run it again.`
        : "Edit the query and run it again.";
    },
  },
  instant_eval_query_missing_columns: {
    title: "That query is missing what a run needs",
    describe: (error) =>
      error.meta.isEvalFunctionMissing === true
        ? "Add an eval function to the query's SELECT list, such as eval(...) over the text you want judged."
        : "Add TraceId to the query's SELECT list so each judgement can be tied back to its trace.",
  },
  instant_eval_questions_too_long: {
    title: "Those questions leave no room for the text",
    describe: () =>
      "The questions alone fill what the judge can read at once. Shorten them, or ask fewer of them in one query.",
  },
  instant_eval_row_cap_exceeded: {
    title: "That's more rows than one run may judge",
    describe: (error) => {
      const cap = error.meta.cap;
      const maxCap = error.meta.maxCap;
      if (typeof cap !== "number") return "Ask for fewer rows.";
      // Two different asks: below the ceiling an upgrade lifts it, at the
      // ceiling nothing does, and saying "upgrade" there would sell something
      // that changes nothing.
      return typeof maxCap === "number" && cap < maxCap
        ? `This plan judges up to ${cap.toLocaleString()} rows in one run. Lower the limit, or upgrade to judge up to ${maxCap.toLocaleString()}.`
        : `A run judges up to ${cap.toLocaleString()} rows. Split the selection across more than one run.`;
    },
  },
  instant_eval_spend_not_recorded: {
    title: "The judgement couldn't be recorded",
    describe: () =>
      "The judgement was made, but we couldn't record it right now. Try again in a moment.",
  },
  instant_eval_stalled: {
    title: "This Instant Eval stopped before it finished",
    describe: () =>
      "Its judgements stopped arriving, so we ended it. What was judged is kept. Retry it to judge the rest.",
  },
  impersonation_cannot_change_credentials: {
    // A deliberate denial, like the admin-to-admin impersonation one: how an
    // account signs in belongs to its owner, and support access must never
    // mint or replace a credential on it.
    title: "Not available while impersonating",
    describe: () =>
      "Leave impersonation first. How this account signs in can only be changed by its owner.",
  },
  impersonation_cannot_mint_credential: {
    // No permission unlocks this, so the copy must not name one to ask for.
    title: "Not available while impersonating",
    describe: () =>
      "Leave impersonation first. Only the member can create or rotate their own keys.",
  },
  ingestion_key_not_found: {
    title: "Ingestion key not found",
    describe: () =>
      "That key is not one of yours, or it was already removed. Refresh the list and try again.",
  },
  ingestion_key_revoke_incomplete: {
    title: "Some keys could not be revoked",
    describe: (error) => {
      const survivors = error.meta.survivors;
      const named =
        Array.isArray(survivors) && survivors.length > 0
          ? ` Still live: ${survivors.map((label) => String(label)).join(", ")}.`
          : "";
      return `No new key was minted because the previous keys for this source could not all be revoked.${named} Try again; keys already revoked stay revoked.`;
    },
  },
  ingestion_key_session_revoked: {
    title: "This device is signed out",
    describe: () =>
      "The CLI session on this machine was signed out, so it cannot mint an ingestion key. Run `langwatch login --device` and try again.",
  },
  ingestion_key_source_not_allowed: {
    title: "This source is set up from the CLI",
    describe: (error) => {
      const sourceType = error.meta.sourceType;
      const tool = typeof sourceType === "string" ? sourceType : "this tool";
      return `A key for ${tool} is minted on the machine that runs it. Run \`langwatch instrument\` there, or connect a source a template names.`;
    },
  },
  ingestion_key_workspace_missing: {
    title: "Finish setting up your workspace",
    describe: () =>
      "Your personal workspace is not ready yet. Sign in again and retry the connection.",
  },
  ingestion_source_cap_reached: {
    title: "You've hit the limit for ingestion sources",
    describe: () => "Archive one you no longer use, or upgrade your plan to raise the limit.",
  },
  ingestion_source_disabled: {
    title: "This ingestion source is disabled",
    describe: () =>
      "An admin turned this source off, so it takes no new events. Set it back to active to resume.",
  },
  ingestion_source_unauthorized: {
    title: "That ingestion source secret wasn't recognized",
    describe: () =>
      "Check that the exporter sends the secret shown for this source, and that it posts to this source's own address.",
  },
  ingestion_rate_limited: {
    title: "Too many requests from this sender",
    describe: () => "Slow down, then send again once the Retry-After wait has passed.",
  },
  ingestion_wrong_endpoint: {
    title: "This source can't send to that address",
    describe: () => "Send this source's data to the address shown in its setup instructions.",
  },
  ingestion_receiver_unavailable: {
    title: "We couldn't accept that data just now",
    describe: () => "Nothing was recorded. Send the same request again in a moment.",
  },
  agent_listing_unavailable: {
    // fault: platform, and the copy is written to match. Nothing reached a
    // provider here — the ask could not be recorded at all — so there is no
    // outcome landing later, no half-finished sync, and nothing already on
    // the page is affected.
    //
    // It deliberately does not say "try again". Both causes are settings of
    // the install rather than moments: this deployment does not run the
    // pipeline that carries listings, or the organization has no governance
    // project for the request to be tenanted to. Pressing the button a second
    // time changes neither, and copy that implied otherwise would send an
    // admin round a loop that cannot end.
    title: "Agent sync isn't switched on for this organization",
    describe: () =>
      "Your providers weren't asked, so no agent list is on the way. Ask your administrator to switch it on, or contact support — trying again won't help until they do.",
  },
  platform_health_subsystem_not_found: {
    title: "No such subsystem",
    describe: () =>
      "Ask for one of the subsystems this platform reports on, or drop the name to get the whole platform.",
  },
  platform_health_unhealthy: {
    title: "The platform is not healthy",
    describe: () =>
      "At least one subsystem did not answer. The report lists every subsystem and what each one said.",
  },
  platform_operator_last_holder: {
    title: "This is the last platform operator",
    describe: () =>
      "Make someone else a platform operator first, then remove this one. An installation always keeps at least one.",
  },
  platform_operator_self_grant: {
    title: "You cannot make yourself a platform operator",
    describe: () => "Ask an existing platform operator to grant you the role.",
  },
  platform_operator_user_not_found: {
    title: "No active user has that address",
    describe: () =>
      "Only an existing, active account with a verified address can be made a platform operator; on LangWatch Cloud, only a staff account.",
  },
  platform_permission_not_assignable: {
    title: "Operations permissions cannot be added to a role",
    describe: () =>
      "Operations access belongs to platform operators only. Remove those permissions from the role and save again.",
  },
  user_token_required: {
    title: "Sign in to do this",
    describe: () =>
      "This action requires a personal, user-bound API key. Project API keys can't administer organization governance templates — sign in and use a personal key instead.",
  },
  personal_virtual_key_label_taken: {
    // Scoped to the reader's own keys: two people in one organization may both
    // have a "default", so the sentence says "you", not "someone".
    title: "That label is taken",
    describe: () => "You already have a personal key with this label. Pick a different one.",
  },
  no_eligible_model_providers: {
    // Nothing the reader can fix from where they are standing — minting the key
    // needs a provider credential their organization has not added — so the
    // copy names who to ask rather than offering a retry.
    title: "No model provider is set up yet",
    describe: () =>
      "Ask an admin to add a model provider to your organization, then create the key again.",
  },
  routing_policy_has_no_providers: {
    title: "That routing policy has no providers",
    describe: (error) => {
      const name = str(error, "routingPolicyName", "");
      return name
        ? `Add at least one model provider to "${name}", then use it here.`
        : "Add at least one model provider to it, then use it here.";
    },
  },
  routing_policy_must_have_provider: {
    title: "This routing policy needs a provider",
    describe: () => "Add at least one model provider before saving.",
  },
  routing_policy_must_have_scope: {
    title: "This routing policy needs a scope",
    describe: () => "Choose where it applies before saving.",
  },
  routing_policy_model_must_be_concrete: {
    // Names the value the customer typed, because "one specific model" on its
    // own leaves them looking at a field that reads fine to them.
    title: "Pick one specific model",
    describe: (error) => {
      const value = str(error, "value", "");
      return value
        ? `"${value}" can point at a different model over time. Choose an exact model instead.`
        : "A name that moves, like the newest of a family, changes what runs without anyone editing this. Choose an exact model instead.";
    },
  },

  // ---- data privacy ----
  // A rule hangs on a scope — an organization, department, team or project.
  // All four can be renamed, archived or deleted while the settings page is
  // open, and the page's own chip picker is the thing that goes stale, so the
  // copy sends the reader back to it rather than leaving them to guess.
  data_privacy_scope_target_not_found: {
    title: "That scope is gone",
    describe: () =>
      "It was removed, or it moved to another organization. Reload the page and pick a scope that is still there.",
  },
  data_privacy_scope_outside_organization: {
    title: "That scope belongs to another organization",
    describe: () =>
      "A privacy rule can only be set on scopes in the same organization as this project. Reload the page and pick one from this organization.",
  },
  data_privacy_scope_write_forbidden: {
    // `meta.requiredPermission` is the exact permission the tier demands, so
    // the reader can ask an admin for the right thing rather than "access".
    title: "You can't change privacy at this level",
    describe: (error) => {
      const permission = str(error, "requiredPermission", "");
      const need = permission ? `You need ${permission} here.` : "";
      return `${need} Ask an administrator, or set the rule on a scope you manage.`.trim();
    },
  },
  data_privacy_api_key_add_forbidden: {
    // ADR-208: the caller may edit this rule and keep its keys; only adding one is refused.
    title: "Only an organization admin can add an API key",
    describe: () =>
      "You can still change this rule and keep the keys it names. Ask an organization admin to add the key.",
  },
  data_privacy_config_invalid: {
    // `meta.reason` is the service's own line naming the offending pattern.
    // It is the only part the reader can act on, so it is what they read.
    title: "That privacy rule can't be saved",
    describe: (error) =>
      safeProse(str(error, "reason", "")) ||
      "One of its patterns was rejected — it is unsafe, or it matches far more than it should. Check the custom patterns and exceptions, then try again.",
  },
  data_privacy_department_scope_unavailable: {
    title: "Departments can't carry a privacy rule",
    describe: () =>
      "Set the rule on the organization, a team or a project instead — every project in the department will follow the one you pick.",
  },
  data_privacy_pii_model_scope_needs_strict: {
    title: "That rule doesn't send text to the PII model",
    describe: () =>
      "Model fields and skipped categories only apply to a rule at the Strict or Custom level. Set that level on the rule first, or pick the rule that already sets it.",
  },
  data_privacy_read_around_staff_only: {
    title: "LangWatch sets these patterns",
    describe: () =>
      "The patterns deep detection reads around are set by LangWatch. Contact support@langwatch.ai to add or change them. You can keep them as they are, or take them off the rule. Nothing was changed.",
  },
  model_call_incomplete: {
    title: "The model could not finish this call",
    describe: () =>
      "It was charged for the work already done; the usage in the answer shows how much. Check it before sending the call again.",
  },
  pii_checks_not_paid: {
    title: "PII checks are a paid feature",
    describe: (error) => {
      if (error.meta.reason === "monthly_maximum_reached")
        return "This month's maximum for PII checks is reached. Checks run again next month (UTC). Contact support@langwatch.ai to raise the maximum. Nothing was charged.";
      return error.meta.reason === "not_chargeable"
        ? "PII checks cannot be charged on this organization's plan yet. Contact support@langwatch.ai to turn them on. Nothing was charged."
        : "PII checks are a paid feature on this plan. An organization admin can accept the price in Settings, Data privacy. Nothing was charged.";
    },
  },
  pii_check_terms_unread: {
    title: "Couldn't check the price of PII detection",
    describe: () => "Nothing was changed. Try again in a moment.",
  },
  pii_checks_price_admin_only: {
    title: "The price of PII checks is not accepted yet",
    describe: () =>
      "An organization admin accepts it in the app, where a PII check is switched on. An API key cannot. Nothing was changed.",
  },
  pii_checks_price_already_accepted: {
    title: "The price for PII checks is already accepted",
    describe: () =>
      "An organization admin accepted the price for PII checks, so they cannot be kept free. Nothing was changed.",
  },
  models_playground_not_enabled: {
    title: "The Playground isn't on for this organisation yet",
    describe: () =>
      "It opens once LangWatch models and prepaid credits are switched on, on LangWatch cloud. Nothing was charged.",
  },
  pii_credits_required: {
    title: "PII calls need prepaid credits",
    describe: () =>
      "This organization has no credits left for PII Redaction 1. Add credits in Plan & billing, then send the call again. Nothing was charged.",
  },
  pii_financing_acceptance_required: {
    title: "An admin must accept paying for PII redaction",
    describe: () =>
      "LangWatch has been paying for this organization's PII redaction. Changing its PII settings moves it to the paid price, which an organization admin accepts in Settings, then Data privacy. The PII settings were not changed.",
  },
  pii_financing_not_chargeable: {
    title: "We cannot charge for this on your plan yet",
    describe: () =>
      "Your PII settings were not changed and still apply. We will contact you to set it up, or write to support@langwatch.ai.",
  },
  pii_names_payment_required: {
    // `meta.reason` says whether credits help: they do not where the model is not offered.
    title: "Hiding names needs a paid plan",
    titleFor: (error) =>
      error.meta.reason === "no_credits" ? "Hiding names needs credits or a paid plan" : undefined,
    describe: (error) =>
      error.meta.reason === "no_credits"
        ? "Ask an organization admin to add credits or upgrade in Settings, then Plan & billing, and save again. The PII rule was not changed."
        : "Ask an organization admin to upgrade in Settings, then Plan & billing, and save again. The PII rule was not changed.",
  },
  pii_names_price_not_accepted: {
    title: "An organization admin must accept the price first",
    describe: () =>
      "Ask an organization admin to accept the price of the LangWatch PII Redaction Model in Settings, then Data privacy, and save again. The PII rule was not changed.",
  },
  pii_price_not_accepted: {
    title: "PII Redaction 1 isn't switched on yet",
    describe: () =>
      "An organization admin must accept its price in the Data privacy settings before PII calls run. Nothing was charged.",
  },
  pii_model_plan_required: {
    title: "PII detection needs a paid plan",
    titleFor: (error) =>
      error.meta.selfHosted === true ? "PII detection needs an Enterprise licence" : undefined,
    describe: (error) =>
      error.meta.selfHosted === true
        ? "Add an Enterprise licence to this server to use it."
        : "Upgrade your plan to use it.",
  },
  pii_text_too_long: {
    title: "That text is too long for PII detection",
    describe: () =>
      "PII detection takes at most 1,000,000 characters per text. Split it into shorter parts and check each one.",
  },

  // ---- data retention ----
  data_retention_not_on_plan: {
    title: "Retention settings need a paid plan",
    describe: () =>
      "Every project keeps data for the platform default until the organization upgrades.",
  },
  data_retention_length_above_plan_maximum: {
    // `meta.maximumDays` is the ceiling this plan sells; a shorter length saves.
    title: "That retention length is too long for this plan",
    describe: (error) => {
      const maximum = num(error, "maximumDays", 0);
      return maximum > 0
        ? `The longest length on this plan is ${maximum} days. Pick that or shorter, or contact us about Enterprise.`
        : "Pick a shorter retention length, or contact us about Enterprise.";
    },
  },
  data_retention_scope_write_forbidden: {
    // `meta.requiredPermission` is the exact permission the tier asks for, so
    // the reader can ask an administrator for the right thing.
    title: "You can't change retention at this level",
    describe: (error) => {
      const permission = str(error, "requiredPermission", "");
      const need = permission ? `You need ${permission} here.` : "";
      return `${need} Ask an administrator, or set the length on a scope you manage.`.trim();
    },
  },
  data_retention_billed_through_billing: {
    title: "This retention length is billed",
    describe: () =>
      "Keeping data longer than 90 days adds storage to the organization's bill, so it needs subscription:manage. Ask a billing administrator, or pick 90 days or less.",
  },
  data_retention_not_billed: {
    title: "This retention length isn't billed",
    describe: () =>
      "Only a length that adds storage to the bill is set through billing. Save this length from the data retention settings instead.",
  },
  data_retention_disable_forbidden: {
    title: "Keeping data forever isn't available",
    describe: () =>
      "Only platform administrators can turn retention off. Pick a retention length instead.",
  },
  data_retention_scope_target_not_found: {
    title: "That scope is gone",
    describe: () =>
      "It was removed, or it moved to another organization. Reload the page and pick a scope that is still there.",
  },
  data_retention_mutation_in_progress: {
    // A state, not a breakage: an earlier retroactive update is still
    // rewriting rows. Waiting is a real action, and the page lists the running
    // updates beside this message.
    title: "An earlier retention update is still running",
    describe: () =>
      "Wait for it to finish, or stop it from the list of running updates, then start this one again.",
  },

  // ---- datasets ----
  dataset_attachment_too_large: {
    title: "That file is too large",
    describe: (error) => {
      const maxBytes = error.meta.maxBytes;
      return typeof maxBytes === "number"
        ? `Pick a file under ${Math.round(maxBytes / 1024 / 1024)} MB.`
        : "Pick a smaller file.";
    },
  },
  dataset_inline_file_unreadable: {
    title: "A file in this row could not be read",
    describe: (error) => {
      const column = str(error, "column", "");
      return column
        ? `The content in "${column}" is not a readable file. Upload the file again, or put a link in the cell.`
        : "The content is not a readable file. Upload the file again, or put a link in the cell.";
    },
  },
  dataset_page_too_large: {
    title: "That page is too large to load",
    describe: (error) => {
      const suggestedLimit = error.meta.suggestedLimit;
      return typeof suggestedLimit === "number"
        ? `Ask for ${suggestedLimit} rows per page instead.`
        : "Ask for fewer rows per page.";
    },
  },
  dataset_row_too_large: {
    title: "A row is too large",
    describe: (error) => {
      const maxBytes = error.meta.maxBytes;
      const limit =
        typeof maxBytes === "number" ? ` over ${Math.floor(maxBytes / 1024 / 1024)} MB` : "";
      return error.meta.measure === "uploaded"
        ? `One row in the file is${limit || " too large"}. Split the row, or attach its files instead of writing them into the row.`
        : `One row is${limit || " too large"}. Set the column type to image or file so its files are stored beside the row.`;
    },
  },
  dataset_too_large_to_read_inline: {
    title: "This dataset is too large to load at once",
    describe: () => "Read it page by page, or download it as a file.",
  },
  dataset_attachment_type_refused: {
    // `meta.refused` is our own list of media types, not customer input. The
    // copy names the kinds of file someone recognises rather than the list,
    // which is long and reads as jargon next to a cell.
    title: "That kind of file isn't accepted",
    describe: () =>
      "Web pages, scripts and scalable vector images cannot be attached. Pick a picture, a document, an audio file or a video.",
  },
  dataset_attachment_unavailable: {
    // The reference in the cell no longer reads back: the object was removed,
    // or the bytes never landed. Uploading again is a real action, so this is
    // not the "we've been notified" shape.
    title: "That attachment could not be read",
    describe: (error) => {
      const name = str(error, "fileName", "");
      return name
        ? `"${name}" is no longer available. Upload it again, then run the row.`
        : "It is no longer available. Upload it again, then run the row.";
    },
  },
  dataset_attachment_reference_refused: {
    title: "That file can't be attached here",
    describe: () =>
      "Attach a file uploaded to this project for dataset cells, of a type the column accepts, then save again.",
  },
  dataset_import_source_refused: {
    title: "That file can't be imported",
    describe: () =>
      "Upload a CSV, JSON or JSONL file to this project for dataset import, then try again.",
  },
  dataset_upload_not_pending: {
    title: "There is nothing to retry",
    describe: () =>
      "This dataset has no failed or stuck import. Upload the file again to add its rows.",
  },
  dataset_invalid_column: {
    title: "That column is not in this dataset",
    describe: () => "Add the column to the dataset, or remove it from the row, and try again.",
  },
  dataset_name_taken: {
    title: "That name is taken",
    describe: () => "Pick a different name for this dataset.",
  },
  developer_seat_no_shared_access: {
    // Not a field to correct: the seat sets the ceiling. The scope can be a
    // team, a project or the organization, so the copy names the seat.
    title: "A Developer seat has no shared access",
    describe: (error) => {
      const scopeName = str(error, "scopeName", "");
      const scope = scopeName ? ` on "${scopeName}"` : "";
      return `A Developer seat works in its own project only, so no role can be given${scope}. Move them to a Member seat to give them shared access.`;
    },
  },
  developer_seat_restricted: {
    // A Developer seat reaches its own project only (ADR-143). No admin can
    // grant a role here, so the copy names the seat rather than a permission.
    title: "This is outside your Developer seat",
    describe: () =>
      "A Developer seat works in your own project only. Ask an admin for a Member seat if you need shared projects.",
  },
  developer_seats_unavailable: {
    // No Developer seat price is configured for the subscription's currency and interval.
    title: "Developer seats aren't sold on this plan yet",
    describe: () => "Nothing was charged. Contact us at sales@langwatch.ai to add Developer seats.",
  },
  dataset_column_type_change_unsupported: {
    // Customer fault in the ADR-045 sense: they asked for something the format
    // can't do, and there is a way to get where they were going.
    title: "That column's type can't be changed",
    describe: () => "Add a new column with the type you need, then move the values across.",
  },
  dataset_conflict: {
    title: "That conflicts with another dataset",
    describe: () => "Pick a different name, or reload to see the dataset as it is now.",
  },
  dataset_not_retryable: {
    title: "There's nothing to retry",
    describe: () => "This dataset has no failed import to run again.",
  },
  dataset_too_large_to_edit_columns: {
    // A limit, not a breakage: the change would rewrite more rows than one edit can hold.
    title: "This dataset is too large to change column types",
    describe: () => "Make the dataset smaller, or add a new column with the type you need.",
  },
  stored_object_files_rate_limited: {
    title: "Too many files opened at once",
    describe: () => "Wait a moment, then open the file again.",
  },
  image_proxy_rate_limited: {
    title: "Too many pictures loaded at once",
    describe: () => "Wait a moment, then load the page again.",
  },
  stored_object_write_conflict: {
    // Every row write lost to another writer; nothing failed, so a retry settles it.
    title: "The file changed while we were updating it",
    describe: () => "Try again in a moment.",
  },
  dataset_not_ready: {
    // A state, not a breakage — the rows are still being prepared. Waiting is
    // a real action, so this is not the "we've been notified" shape.
    title: "This dataset isn't ready yet",
    describe: () => "It's still being prepared. Wait a moment, then try again.",
  },
  dataset_stale_columns: {
    title: "This dataset's columns have changed",
    describe: () => "Reload to pick up the current columns, then make your change again.",
  },
  dataset_too_large_to_search: {
    // A limit, not a breakage: the search would have had to read more of the
    // dataset than one search reads. Saying so beats returning the matches
    // found before giving up, which reads as a complete answer and is not one.
    // Paging still works, so the copy points at the way through.
    title: "This dataset is too large to search",
    describe: () => "Page through the rows, or split the dataset into smaller ones.",
  },
  dataset_not_found: {
    title: "That dataset is gone",
    describe: () =>
      "It was archived, or it belongs to another project. Reload the list and pick one that is still there.",
  },
  dataset_version_not_found: {
    title: "That dataset version is gone",
    describe: () =>
      "The dataset has no version with that number, or retention removed it. Open the history and pick one that is listed.",
  },
  dataset_version_restore_unsupported: {
    title: "This dataset can't be restored here",
    describe: () =>
      "It is kept in the older single-file layout. Copy the dataset to a new one first, then restore there.",
  },
  dataset_version_too_large: {
    title: "That version is too large to read at once",
    describe: () => "Page through the version's rows instead, or ask for a larger dataset limit.",
  },
  dataset_chunk_too_large: {
    title: "That value is too large to save",
    describe: () => "Shorten the value in this row, then save again.",
  },
  dataset_batch_too_large: {
    title: "That batch is too large",
    describe: (error) => {
      const maxEntries = str(error, "maxEntries", "");
      return maxEntries
        ? `A dataset batch accepts at most ${maxEntries} entries under this plan. Split it into smaller batches.`
        : "Split the batch into smaller ones and try again.";
    },
  },
  dataset_duplicate_record_id: {
    title: "Two rows share the same identifier",
    describe: () =>
      "Every row needs its own identifier. Give one of them a different identifier, then save again.",
  },
  dataset_record_id_taken: {
    title: "Another dataset already holds that row",
    describe: () =>
      "A row identifier can belong to one dataset only. Give the row a new identifier, then save again.",
  },
  dataset_too_large_to_export: {
    title: "This dataset is too large to export here",
    describe: () =>
      "Export it in pages instead, or filter it down to the rows you need and export those.",
  },
  demo_bot_declined: {
    title: "The demo bot turned this call away",
    describe: () =>
      "The sample hotel bot refuses about half its calls on purpose, so your project shows failures too. Send the call again.",
  },
  department_not_found: {
    title: "That department is gone",
    describe: () =>
      "It was removed, or it belongs to another organization. Reload the list and pick one that is still there.",
  },
  department_assignment_target_not_found: {
    // `meta.target` says which of the three the caller picked, so the copy
    // names it rather than saying "the thing you picked".
    title: "That is no longer in this organization",
    describe: (error) => {
      const target = str(error, "target", "");
      const subjects: Record<string, string> = {
        user: "That person is",
        team: "That team is",
        project: "That project is",
      };
      const subject = subjects[target] ?? "What you picked is";
      return `${subject} no longer in this organization, so it cannot be put in a department. Reload and try again.`;
    },
  },
  private_model_endpoint_not_found: {
    // Also the answer for another organization's endpoint or binding: the copy must not say
    // whether one exists elsewhere.
    title: "Private endpoint not found",
    describe: () =>
      "It may have been removed, or it isn't available in this organization. Reload to see the current list.",
  },
  private_model_endpoints_unavailable: {
    // fault: platform. The organization bound private endpoints, but the deployment cannot sign
    // them for the engine, so the call is refused instead of going out over public DNS.
    title: "Your private endpoints can't be reached right now",
    describe: () =>
      "Nothing was sent. An administrator has to finish setting up private endpoints on this deployment.",
  },
  private_dataplane_unavailable: {
    // fault: platform. The organization keeps its data on its own servers and this
    // deployment cannot reach them; nothing is served from the shared ones instead.
    title: "Your organization's data store can't be reached",
    describe: () =>
      "Nothing was read or saved. An administrator has to restore the connection to your organization's own data store.",
  },
  storage_not_writable: {
    // fault: platform. Storage for this deployment was never provisioned, so
    // retrying changes nothing and there is no customer-side setting to fix.
    // Which directory and which variables an operator has to set are in the
    // tips and in the server log, not here.
    title: "Storage for this workspace isn't set up",
    describe: () =>
      "Nothing was saved. An administrator has to set up storage before rows can be added.",
  },
  storage_credentials_refused: {
    // fault: platform. The deployment's own storage key or identity was turned
    // away; only an administrator can change it, and the tips say where.
    title: "Storage turned this workspace's credentials away",
    describe: () =>
      "Nothing was read or saved. An administrator has to check the storage credentials this deployment uses.",
  },
  storage_permission_denied: {
    // fault: platform. The identity signs in but holds no data access; the
    // role to grant is in the tips, for the administrator.
    title: "Storage won't let this workspace read or save files",
    describe: () =>
      "Nothing was read or saved. An administrator has to give this deployment's storage identity access to its files.",
  },
  export_failed: {
    // fault: platform. The export ran on our side and did not finish, so the
    // copy has to say nothing was changed — an export that half-worked is the
    // thing a customer will assume otherwise.
    title: "That export didn't finish",
    describe: () => "Nothing was changed. Try again, or export a smaller slice.",
  },

  // ---- shared trace links (ADR-057) ----
  // The first five answer the anonymous share surface, so the reader is a
  // recipient who did nothing wrong and cannot fix the link — the copy points
  // them back at whoever shared it. `share_link_not_found` deliberately reads
  // the same whether the token never existed, sharing was switched off, or the
  // trace is gone: the server collapses all three so a prober learns nothing,
  // and the copy must not undo that by hinting which happened.
  share_link_not_found: {
    title: "This shared link isn't available",
    describe: () =>
      "It may have been removed, or sharing has been turned off. Ask whoever shared it for a new link.",
  },
  share_link_forbidden: {
    // 401, not 403: the viewer is invited to sign in rather than told the link
    // is dead. Copy works for the anonymous prober and the wrong-account member
    // alike.
    title: "You need access to view this",
    describe: () =>
      "This link is limited to certain people. Sign in with an account that can see it.",
  },
  share_link_expired: {
    title: "This shared link has expired",
    describe: () => "Ask whoever shared it for a new link.",
  },
  share_link_exhausted: {
    title: "This shared link has already been viewed",
    describe: () =>
      "It was set to open a limited number of times. Ask whoever shared it for a new link.",
  },
  share_trace_pinned: {
    title: "This trace is currently shared",
    describe: () => "Disable the share before unpinning.",
  },
  share_read_rate_limited: {
    title: "This shared trace is busy right now",
    describe: () => "It's being opened a lot at the moment. Wait a few seconds, then refresh.",
  },
  // The one sharer-facing code here: raised when someone tries to mint a trace
  // link while the project has sharing switched off.
  trace_sharing_disabled: {
    title: "Sharing is turned off for this project",
    describe: () => "Ask a project admin to turn on trace sharing before creating a link.",
  },
  trace_deleted: {
    title: "This trace was deleted forever",
    describe: () => "It was erased on a GDPR request, so there is nothing to restore.",
  },
  no_matching_traces: {
    title: "No trace carries this user ID",
    describe: () => "Nothing was filed. Check the user ID as your SDK sends it.",
  },

  // ---- suites (run plans) ----
  suite_template_not_found: {
    title: "That suite template doesn't exist",
    describe: () => "Pick a template from the list of templates, then try again.",
  },
  suite_not_found: {
    title: "Run plan not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  suite_name_taken: {
    title: "That name is already taken",
    describe: () => "Pick a different name for this run plan.",
  },
  suite_all_scenarios_archived: {
    title: "Every scenario in this run plan is archived",
    describe: () => "Edit the plan to include active scenarios.",
  },
  suite_all_targets_archived: {
    title: "Every target in this run plan is archived",
    describe: () => "Edit the plan to include active targets.",
  },
  suite_invalid_scenario_references: {
    title: "This run plan points at scenarios that no longer exist",
    describe: () => "Edit the plan to remove them.",
  },
  suite_invalid_target_references: {
    title: "This run plan points at targets that no longer exist",
    describe: () => "Edit the plan to remove them.",
  },
  suite_scope_empty: {
    title: "This run plan covers no test case",
    describe: () => "Its scope matches nothing right now. Widen it in the plan, then run again.",
  },
  suite_scope_not_allowed: {
    title: "A test suite takes no scope",
    describe: () =>
      "It runs the scenarios filed in it. File scenarios into it to change what it covers.",
  },
  suite_targets_required: {
    title: "Choose an agent to run against",
    describe: () => "This run has no agent or prompt to test yet. Choose one, then run again.",
  },
  suite_field_identifier_invalid: {
    title: "That field name cannot be used",
    describe: (error) => {
      const identifier = str(error, "identifier", "");
      const lead = identifier ? `${identifier} is not a usable name.` : "";
      return `${lead} Field names start with a lowercase letter and use only lowercase letters, digits and underscores, and cannot be situation, criteria, name, input or output.`.trim();
    },
  },
  suite_field_identifier_duplicate: {
    title: "Two fields share a name",
    describe: (error) => {
      const identifier = str(error, "identifier", "");
      return identifier
        ? `${identifier} is declared more than once. Give each field its own name.`
        : "Give each field its own name.";
    },
  },
  suite_field_in_use: {
    title: "An evaluator still reads this field",
    describe: (error) => {
      const identifier = str(error, "identifier", "this field");
      return `Change the evaluator mappings that read ${identifier} first, then remove the field.`;
    },
  },
  suite_evaluator_not_found: {
    title: "That evaluator is not in this project",
    describe: () => "It may have been deleted. Pick an evaluator from the list, then save again.",
  },
  suite_evaluator_mapping_invalid: {
    title: "An evaluator mapping points at something the run cannot read",
    describe: (error) => {
      const input = str(error, "input", "");
      const lead = input ? `The mapping of ${input} ` : "One mapping ";
      return `${lead}names a source the run does not provide, or a field the test suite does not declare. Open the evaluator and pick another source.`;
    },
  },
  suite_evaluator_mappings_missing: {
    // The run is refused before anything is queued, so the copy can send the
    // customer to the evaluator instead of warning about a half-started run.
    title: "An evaluator is missing required mappings",
    describe: (error) => {
      const inputs = strList(error, "inputs");
      const subject =
        inputs.length > 0
          ? `${listLabels(inputs)} ${inputs.length > 1 ? "have" : "has"} no source yet.`
          : "A required input has no source yet.";
      return `${subject} Configure the missing mappings on the evaluator, then run again.`;
    },
  },

  // ---- annotations & review queues ----
  annotation_annotator_reference_invalid: {
    // `meta.annotator` is the raw reference the caller sent, which is an id
    // with a prefix on it — nothing a reader recognises, so it stays out of
    // the sentence and the copy names the two things they can pick instead.
    title: "That annotator isn't valid",
    describe: () => "Assign this to a person on the team, or to an annotation queue.",
  },
  annotation_queue_item_not_found: {
    title: "That queue item isn't here",
    describe: () =>
      "It may already be done, or it may have been assigned to someone else. Reload to see what's still in your queue.",
  },
  annotation_queue_name_reserved: {
    title: "That name is reserved",
    describe: () => "Pick a different name for this annotation queue.",
  },
  annotation_queue_name_taken: {
    title: "That name is taken",
    describe: () =>
      "Another annotation queue in this project already uses it. Pick a different name.",
  },

  // ---- weekly digest emails ----
  digest_member_address_missing: {
    title: "Member has no email address",
    describe: () =>
      "This member has no email address, so a test can't be sent to them. Send it to yourself instead.",
  },
  digest_member_deactivated: {
    title: "Member is deactivated",
    describe: () =>
      "This member's account is deactivated, so no test is sent to them. Send it to yourself instead.",
  },
  digest_member_not_found: {
    title: "Member not found",
    describe: () =>
      "Only active members of this organization can get a test digest. Pick someone else.",
  },
  digest_impersonation_refused: {
    title: "Can't change this while impersonating",
    describe: () => "Email preferences belong to the person. Stop impersonating to change them.",
  },
  digest_link_invalid: {
    title: "This link isn't valid",
    describe: () => "It may have expired or been changed. Use the link from the latest email.",
  },
  digest_nothing_to_send: {
    title: "Nothing to send this week",
    describe: () =>
      "This member's weekly email has no new items to show this week, so nothing was sent.",
  },
  digest_links_unavailable: {
    title: "Unsubscribe links are unavailable",
    describe: () => "This is on our side. Try again later.",
  },
  digest_operator_address_missing: {
    title: "Your account has no email address",
    describe: () => "Add an email address to your account, then send the test again.",
  },
  digest_member_tests_rate_limited: {
    title: "Too many test digests just now",
    describe: () =>
      "This organization made five test digest requests this hour. Wait an hour, then ask again.",
  },
  digest_owner_tests_rate_limited: {
    title: "Too many test digests just now",
    describe: () => "Wait an hour, then ask again.",
  },
  digest_owner_unavailable: {
    title: "No owner configured",
    describe: () => "This is on our side. Try again later.",
  },
  digest_person_not_found: {
    title: "No account with that email",
    describe: () => "No LangWatch account uses that email address. Check it and try again.",
  },
  digest_member_unsubscribed: {
    title: "Member opted out",
    describe: () => "This member opted out of the digest, so no test is sent. Pick someone else.",
  },
  digest_public_base_url_missing: {
    title: "Public address not configured",
    describe: () => "This is on our side. Try again later.",
  },
  digest_unsubscribe_rate_limited: {
    // Read on the digest's unsubscribe page, by someone with no session and nothing to fix.
    title: "Too many attempts just now",
    describe: () => "Wait a minute, then open the link again.",
  },

  // ---- automations & notifications ----
  automation_not_found: {
    title: "Automation not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  automation_webhook_upsert_required: {
    // The refusal exists because this write cannot carry a checked, encrypted
    // destination. That is a fact about how the destination is stored, not
    // something to explain: the reader gets the place that can do it.
    title: "Webhook automations can't be created this way",
    describe: () =>
      "Set this one up on the automations page, where the destination is checked before it's saved.",
  },
  automation_dataset_unavailable: {
    // Raised at dispatch, not on save: the automation was valid when saved and
    // its dataset has since gone, or lost every column the mapping names.
    title: "This automation's dataset is unavailable",
    describe: () =>
      "The dataset it adds traces to was removed, or no longer has the columns it maps. Edit the automation to pick a dataset and mapping that exist.",
  },
  automation_filters_unsupported: {
    // `meta.fields` holds the field names that no longer match anything. They
    // are our vocabulary, not the author's, so the copy says the shape of the
    // problem and leaves the reader in the filter editor where the fields are
    // named for them.
    title: "This automation needs a supported filter",
    describe: () =>
      "None of the filters on it can be matched, so it would fire on nothing. Add a supported filter, then save.",
  },
  automation_trace_filter_invalid: {
    title: "That filter query isn't valid",
    // `meta.reason` is the filter parser's own line about the author's query
    // ("Invalid filter syntax", "Too many filter conditions"). It names WHERE
    // the query went wrong, which the generic sentence cannot, and it is our
    // prose — clamped like every other server-authored sentence here.
    describe: (error) => safeProse(str(error, "reason", "")) || "Check the query and try again.",
  },
  graph_alert_channel_unsupported: {
    title: "A graph alert can only send a notification",
    describe: () => "Choose email, Slack, or a webhook.",
  },
  graph_alert_threshold_required: {
    title: "This alert needs a threshold",
    describe: () =>
      "Pick the series to watch, the comparison, the value, and the time period it applies to.",
  },
  graph_alert_severity_required: {
    title: "This alert needs a severity",
    describe: () => "Say how urgent it is, so it reaches the right people.",
  },
  scenario_event_archive_scope_invalid: {
    title: "Choose what to archive",
    describe: () => "Specify the scenario run or scenario set to archive.",
  },
  replay_already_running: {
    title: "A replay is already running",
    describe: () => "Wait for the current replay to finish, or cancel it before starting another.",
  },
  replay_start_failed: {
    title: "Replay could not be started",
    describe: () => "Try again. If the problem continues, check the replay service logs.",
  },
  report_schedule_missing: {
    title: "This report has no schedule",
    describe: () => "Edit it and pick when it should be sent, then resume it.",
  },
  report_held_for_owner: {
    title: "This report is held",
    describe: () => "Nothing was sent. It goes out again once the project's owner saves it.",
  },
  report_channel_unsupported: {
    title: "A report cannot be delivered that way",
    describe: () => "Reports are delivered by email or to Slack. Pick one of those channels.",
  },
  test_fire_rate_limited: {
    // Hygiene on the test button rather than anti-abuse — the recipient is
    // always the person pressing it — so the copy is a short wait, not a
    // warning.
    title: "Too many test sends just now",
    describe: () => "That one wasn't sent. Wait a minute, then try again.",
  },
  trace_export_rate_limited: {
    // A full-project export is a full-store scan, so the copy says both the
    // wait and that nothing was produced.
    title: "Too many exports just now",
    describe: () =>
      "That export didn't start. Wait for a running export to finish — or a minute — then try again.",
  },
  unsubscribe_rate_limited: {
    // Read on the unsubscribe page, by someone with no session and nothing to
    // fix. Waiting is the whole remedy.
    title: "Too many requests just now",
    describe: () => "Wait a minute, then open the link again.",
  },
  unsubscribe_link_invalid: {
    title: "This unsubscribe link doesn't work",
    describe: () =>
      "It may have expired, or been cut short by the email client. Use the link in the most recent email, or change what you get from your notification settings.",
  },
  template_not_found: {
    title: "Template not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  template_immutable: {
    // A refusal by design, so no retry is offered — only the way around it.
    title: "This template can't be edited",
    describe: () => "It's one of the built-in ones. Duplicate it, then edit your copy.",
  },
  template_validation_error: {
    title: "This template isn't valid",
    // The parser's position is the whole value of this error — the customer
    // wrote the template — but it is still server-supplied prose, so it is
    // clamped like every other sentence that isn't authored in this file.
    describe: (error) =>
      safeProse(str(error, "syntaxError", "")) || "Check the template and try again.",
  },
  invalid_email_recipient: {
    title: "That email address isn't valid",
    describe: (error) => {
      const recipient = str(error, "recipient", "");
      return recipient ? `We can't send to "${recipient}".` : "";
    },
  },
  invalid_action_params: {
    title: "This action isn't configured correctly",
    describe: () => "Check its settings and try again.",
  },
  missing_slack_webhook: {
    title: "Slack webhook missing",
    describe: () => "Paste a Slack incoming webhook URL to continue.",
  },
  missing_slack_bot_token: {
    title: "Slack isn't connected",
    describe: () => "Connect Slack before sending to a channel.",
  },
  slack_integration_invalid_token: {
    title: "Slack didn't accept that token",
    // `meta.slackError` is the code Slack's auth.test answered with, and only
    // a few of them tell the customer anything they can act on. The rest read
    // as provider slugs, so they stay in the log line and this falls back to
    // the general instruction.
    describe: (error) => {
      switch (str(error, "slackError", "")) {
        case "token_revoked":
          return "That token was revoked in Slack. Reinstall the app and paste the new token.";
        case "account_inactive":
          return "That Slack app was removed from the workspace. Reinstall it and paste the new token.";
        default:
          return "Slack says this token isn't valid. Check you copied the whole Bot User OAuth token (it starts with xoxb-), or reinstall the app to get a new one.";
      }
    },
  },
  slack_integration_missing: {
    title: "This automation has no Slack connection",
    describe: () =>
      "Pick a Slack connection in its delivery settings, or add one in the project's integration settings.",
  },
  slack_connection_exists: {
    title: "That Slack secret is already saved",
    // The name is customer-authored, so it is clamped like any other prose.
    describe: (error) => {
      const name = safeProse(str(error, "connectionName", ""));
      return name
        ? `It is already saved as "${name}". Use that connection instead.`
        : "It is already saved as another connection. Use that one instead.";
    },
  },
  slack_connection_in_use: {
    title: "Automations still use this Slack connection",
    describe: (error) => {
      const count = num(error, "dependentAutomations", 0);
      if (count === 1) return "1 automation delivers through it and would stop.";
      if (count > 1) return `${count} automations deliver through it and would stop.`;
      return "Automations deliver through it and would stop.";
    },
  },
  missing_annotator: {
    title: "No annotator assigned",
    describe: () => "Add at least one annotator to the queue.",
  },
  notification_delivery_error: {
    title: "We couldn't deliver that notification",
    // The one registry entry that prefers the server's words to its own — and
    // they are still OUR words. `explainSlackPostError` is a switch over the
    // Slack error codes we recognise that returns a sentence written here, in
    // this repo, for that code ("the bot isn't in that channel. Invite it with
    // /invite @LangWatch"); Slack's own prose never reaches `customerMessage`,
    // and an unrecognised code returns null so this falls through to the line
    // below. Structured error for a known cause, in other words, authored the
    // same as every other entry — it just happens to be authored next to the
    // delivery adapter, which is the only place that knows the code list.
    //
    // Clamped like any server-authored sentence; nothing to scrub, because
    // nothing here originated with the provider.
    describe: (error) =>
      safeProse(str(error, "message", "")) || "Check the destination and try again.",
  },
  test_fire_unavailable: {
    title: "Test message not sent",
    // `meta.reason` is the sentence the service wrote for this exact scenario
    // ("This automation has no email recipients to test-fire to.") — it names
    // WHICH piece is missing, which the generic line cannot. It is also the
    // error's own message, authored server-side, never relayed.
    describe: (error) => {
      const reason = safeProse(str(error, "reason", ""));
      if (reason) return reason;
      const channel = str(error, "channel", "");
      return channel
        ? `Configure the ${channel} destination first.`
        : "Configure the destination first.";
    },
  },
  tracked_event_invalid: {
    title: "The event could not be recorded",
    describe: () =>
      "The event body is not valid JSON or does not match the event's shape. " +
      "Check the event type and its fields, then send it again.",
  },
  trigger_action_unsupported: {
    title: "This automation cannot do that",
    describe: () =>
      "Graph alerts and scheduled reports send a notification — by email, " +
      "Slack or webhook. To collect traces instead, build an automation on a " +
      "trace filter.",
  },
  trigger_action_immutable: {
    title: "The delivery channel is fixed",
    describe: () =>
      "An automation keeps the channel it was created with, because the " +
      "credentials it holds belong to that channel. Create a new automation " +
      "on the channel you want.",
  },

  trigger_action_params_unknown_fields: {
    title: "Some of those fields are not part of this channel",
    // Both lists are the caller's own vocabulary: what it sent, and what this
    // channel has. Naming them is the whole remediation — a misspelt field is
    // invisible otherwise.
    describe: (error) => {
      const fields = strList(error, "fields");
      const accepted = strList(error, "accepted");
      const named = fields.length > 0 ? `${fields.join(", ")}. ` : "";
      return accepted.length > 0
        ? `${named}This channel reads: ${accepted.join(", ")}.`
        : `${named}Check the fields against the channel you are configuring.`;
    },
  },

  trigger_rule_fields_misplaced: {
    title: "The rule belongs in its own field",
    describe: (error) => {
      const where = str(error, "expectedField", "");
      return where
        ? `State it in "${where}" rather than inside the delivery ` +
            "configuration, which is only about where the message goes."
        : "State it in its own field rather than inside the delivery " +
            "configuration, which is only about where the message goes.";
    },
  },

  trigger_test_fire_rate_limited: {
    title: "That is a lot of test fires",
    // `meta.resetAt` is the instant the window ends, which is the one thing
    // the caller wants: how long to wait. A window that has already passed by
    // the time this renders reads as "try again", not as a negative wait.
    describe: (error) => {
      const resetAt = error.meta.resetAt;
      const seconds =
        typeof resetAt === "number"
          ? Math.ceil((resetAt - nowInstant().epochMilliseconds) / 1000)
          : 0;
      return seconds > 0
        ? `This project has sent as many as a minute allows. Try again in ${seconds} second${seconds === 1 ? "" : "s"}.`
        : "This project has sent as many as a minute allows. Try again now.";
    },
  },

  trigger_graph_immutable: {
    title: "This alert stays on its graph",
    describe: () =>
      "An alert keeps the graph it was created on. Create an alert on the " +
      "graph you want and delete this one.",
  },

  trigger_kind_immutable: {
    title: "This cannot become a different kind of automation",
    describe: () =>
      "An automation that watches traces, one that watches a graph and a " +
      "report are set up differently. Create the one you want and delete this one.",
  },

  trigger_filter_key_required: {
    title: "This condition needs a key",
    describe: (error) =>
      `"${safeProse(str(error, "filterField", "This field"))}" selects by a key, ` +
      "such as a monitor or a metadata key, so a plain list matches nothing. " +
      "Pick the key, then the values.",
  },

  trigger_filter_monitor_required: {
    title: "Key this condition by a monitor",
    describe: () =>
      "Evaluation results carry the id of the monitor that ran, not the " +
      "evaluator's, so this condition would match nothing. Choose the " +
      "monitor instead.",
  },

  trigger_filter_query_invalid: {
    title: "This trace query could not be read",
    describe: () =>
      "Check it against the query syntax the traces view uses. It was not " +
      "saved, so nothing has changed.",
  },

  trigger_filter_value_unmatchable: {
    title: "This condition can never match",
    describe: (error) =>
      `"${safeProse(str(error, "filterField", "This field"))}" holds a value no ` +
      "evaluation result can have, so the automation would never fire. Pick a " +
      "state from the list, or give a score range as two numbers, the lower first.",
  },

  graph_alert_incomplete: {
    title: "This automation is missing something it needs",
    // `meta.reason` carries the sentence the service wrote for the exact
    // missing piece — the rule, the severity, the channel — which the
    // generic line cannot name.
    describe: (error) =>
      safeProse(str(error, "reason", "")) ||
      "Add the rule it fires by, the severity it fires at and a channel that " + "can notify.",
  },

  report_incomplete: {
    title: "This report is missing something it needs",
    describe: () =>
      "Say what it sends — a dashboard, a graph or a trace query — and the " +
      "schedule it sends on.",
  },

  webhook_header_values_required: {
    title: "Send the header values with the new destination",
    describe: () =>
      "Header values belong to the endpoint they authenticate against, so " +
      "they are not carried over to a new one. Include each header's value " +
      "in the same request as the new URL.",
  },

  trigger_query_invalid: {
    title: "This query could not be read",
    describe: () =>
      "Check it against the LangWatchQL syntax the query editor uses. It was not saved, so " +
      "nothing has changed.",
  },

  trigger_query_unavailable: {
    title: "Automations written as a query are not on for this project",
    describe: () => "Say which traces it is about with filterQuery or filters instead.",
  },

  trigger_query_unsupported: {
    title: "An automation cannot run this query yet",
    describe: (error) =>
      ({
        view: "Read FROM traces or FROM evaluations.",
        shape: "Select TraceId to fire once per row, or a value aliased AS value.",
        limit: "Leave the LIMIT out: an automation fires on every row its query matches.",
        window: "Bound the value's window with the dashboard period parameters.",
        group: "Select every GROUP BY column beside the value.",
        trace_id: "Select TraceId: this query is matched once a minute by its traces.",
      })[str(error, "reason", "")] ?? "Select TraceId and keep to simple conditions.",
  },

  trigger_microbatch_limit: {
    title: "This project has the most once-a-minute automations it may run",
    describe: (error) =>
      `A project can run up to ${num(error, "limit", 10)} automations checked once a minute, ` +
      "and this save would go over. Delete one on the Automations page, save fewer, or keep " +
      "this one to conditions LangWatch can check as each trace settles.",
  },

  trigger_value_alert_limit: {
    title: "This project has the most value alerts it may run",
    describe: (error) =>
      `A project can run up to ${num(error, "limit", 25)} alerts on a value, such as a pass ` +
      "rate, and this save would go over. Delete one on the Automations page or save fewer.",
  },

  trigger_value_alert_action_unsupported: {
    title: "An alert on a value only notifies",
    describe: () => "Send it by email, to Slack or to a webhook.",
  },

  trigger_value_alert_rule_invalid: {
    title: "The value alert's rule does not match its query",
    describe: (error) => {
      const reason = str(error, "reason", "");
      if (reason === "missing") {
        return "State valueAlert: the operator, the threshold and the window in minutes.";
      }
      if (reason === "batch_without_evaluation") {
        return "A batch alert follows one online evaluation: pick the evaluation, with no graph.";
      }
      return "Leave valueAlert out, or select a value AS value in the query.";
    },
  },

  trigger_query_changed: {
    title: "The query just changed",
    describe: () =>
      "Someone saved another query while this automation was being switched on. Check the query " +
      "and try again.",
  },

  trigger_query_conflict: {
    title: "Send the query on its own",
    describe: () =>
      "A query is the whole condition, so it is not combined with filters, filterQuery, a " +
      "graph or a report.",
  },

  trigger_monitor_not_found: {
    title: "This online evaluation does not exist",
    describe: () => "Pick an online evaluation of this project, or leave monitorId out.",
  },

  trigger_monitor_mismatch: {
    title: "The query does not read this evaluation's results",
    describe: () =>
      "A follow-up action reads FROM evaluations and names its evaluation with " +
      "EvaluatorId = '<monitorId>'.",
  },

  trigger_filters_required: {
    title: "This automation needs a condition",
    describe: () =>
      "Add a filter or a query that says which traces it is about. " +
      "Without one it would fire on every single trace.",
  },

  trigger_filters_unsupported: {
    title: "None of these conditions can be used",
    describe: () =>
      "Every condition on this automation names something this platform no " +
      "longer filters on. Add at least one condition it can act on.",
  },

  trigger_not_found: {
    title: "This automation no longer exists",
    describe: () => "It may have been deleted. Reload the list to see what is there now.",
  },

  // ==========================================================================
  // Langy.
  //
  // These entries are the authoring surface for Langy's error copy too:
  // `features/langy/logic/langyErrorExplainer.ts` reads its title and
  // description from here and keeps only the decisions it actually owns (card
  // vs inline vs suppress, which action button, whether to show the reason
  // chain). Two authorings had already contradicted each other —
  // `langy_egress_misconfigured` read "we're on it, try again shortly" here
  // and "a network policy an admin must fix" there, and only one of them was
  // true. One code, one set of words.
  // ==========================================================================
  langy_conversation_id_unadoptable: {
    title: "That conversation id can't be used",
    // The two reasons need different words because they need different fixes:
    // one is the caller's id to correct, the other is a conversation that is
    // over. Collapsing them into one sentence would tell half the readers to
    // change something that is already fine.
    describe: (error) =>
      str(error, "reason", "") === "archived"
        ? "That conversation is archived, and archived conversations can't be reopened. Start a new one."
        : "Conversation ids are 6-120 characters, using letters, numbers, dashes and underscores.",
  },
  langy_conversation_not_found: {
    title: "Conversation not found",
    describe: () => "This conversation is no longer available. Start a new chat to keep going.",
  },
  langy_conversation_not_owned: {
    title: "This conversation belongs to someone else",
    describe: () => "You can view shared conversations but only the owner can continue them.",
  },
  langy_conversation_visibility_mismatch: {
    title: "That message wasn't sent to the team chat",
    describe: () => "It was meant to be private. Start a new private chat and send it there.",
  },
  langy_attachment_refused: {
    title: "Langy can't take that file",
    describe: (error) => {
      const reason = str(error, "reason", "");
      if (reason === "not_an_image") return "Attach a PNG, JPEG, GIF or WebP image.";
      if (reason === "too_large") return "Attach an image of 5 MB or less.";
      if (reason === "too_many") return "Send at most four images in one message.";
      return "Attach the image again, then send.";
    },
  },
  langy_empty_message: {
    title: "Nothing to send",
    describe: () => "Type a message first.",
  },
  langy_idempotency_mismatch: {
    title: "That message was already sent",
    describe: () => "Refresh to see the conversation as it stands.",
  },
  langy_dispatch_rejected: {
    title: "That request couldn't be understood",
    describe: () => "Rephrase and try again.",
  },
  langy_skill_not_available: {
    title: "That capability isn't turned on yet",
    describe: (error) => {
      const skillId = str(error, "skillId", "");
      return skillId
        ? `The "${skillId}" capability isn't enabled for this project. Try describing what you want a different way.`
        : "That capability isn't enabled for this project.";
    },
  },
  langy_rate_limited: {
    // Raised when someone sends faster than their own Langy allowance. The
    // message never reached Langy, so the copy says so and gives the one
    // action that works: wait.
    title: "Too many messages just now",
    describe: () => "That one wasn't sent. Wait a few seconds, then send it again.",
  },
  // ADR-129, the developer's own folder. Every one of these is something the
  // person reading it can act on in the terminal or in the panel, which is
  // why they are named rather than left as an unknown failure.
  langy_local_workspace_offline: {
    title: "No folder is connected",
    describe: () =>
      "Langy has no folder to work in. Run `npx langwatch@latest langy --share-control` in the folder you want it to change, then approve the request in the terminal.",
  },
  langy_session_key_invalid: {
    title: "That key does not belong to this project",
    describe: () =>
      "Run `npx langwatch@latest langy --share-control` in your folder and approve the request to get a key for this project.",
  },
  langy_session_key_wrong_type: {
    title: "This key can't share a folder",
    describe: () =>
      "Only the key you get by approving a control request can. Run `npx langwatch@latest langy --share-control` and approve the request.",
  },
  langy_session_key_unbound: {
    title: "That key no longer controls a conversation",
    describe: () =>
      "The conversation it was approved for has ended or is gone. Ask Langy for the code change again and approve the new request.",
  },
  langy_local_record_not_found: {
    title: "Langy has no record of this request",
    describe: () => "It has lapsed. Ask Langy for the code change again to start a new one.",
  },
  api_key_invalid: {
    title: "That session key isn't valid",
    describe: () => "Run the command again and approve a fresh request to get a new key.",
  },
  key_type_not_allowed: {
    title: "This key can't share a folder",
    describe: () =>
      "Only the key you get by approving a control request can. Approve the request in the terminal, then try again.",
  },
  conversation_mismatch: {
    title: "That key belongs to another conversation",
    describe: () =>
      "Approve the request the conversation shows, or ask Langy for the code change again.",
  },
  cancelled: {
    title: "The request was called off",
    describe: () => "Nothing was changed. Ask Langy again when you're ready.",
  },
  langy_local_record_unreadable: {
    title: "Langy can't read this request any more",
    describe: () => "Ask Langy for the code change again to start a new one.",
  },
  langy_local_request_invalid: {
    title: "That request is not open",
    describe: () =>
      "The request to share a folder is not one you can approve. Ask Langy for the code change again to get a new one.",
  },
  langy_local_request_expired: {
    title: "That request expired",
    describe: () =>
      "A request to share a folder lasts thirty minutes. Ask Langy for the code change again to get a new one.",
  },
  langy_local_permission_timeout: {
    title: "Nobody answered the permission card",
    describe: () => "The command did not run. Send Langy a message and it will ask again.",
  },
  langy_local_skip_model_not_allowed: {
    title: "This model cannot skip permission checks",
    describe: () =>
      "Check the allowed models list in the provider settings, or answer each card as it comes.",
  },
  langy_confirmation_required: {
    title: "Waiting for your confirmation",
    describe: () =>
      "Langy asked to remove something, or to switch something on or off. It runs only after you choose Yes on the card in the conversation.",
  },
  langy_wait_expired: {
    title: "That card is not waiting any more",
    describe: (error) => {
      const outcome = str(error, "outcome", "");
      if (outcome === "answered") {
        const decision = str(error, "decision", "");
        const answer = LANGY_WAIT_ANSWERS[decision];
        return answer
          ? `You already ${answer}, and Langy carried on with that answer.`
          : "You already answered this card, and Langy carried on with that answer.";
      }
      if (outcome === "cancelled") {
        return "The turn was stopped before anyone answered. Send Langy a message to pick it up again.";
      }
      return "Langy stopped waiting for an answer. Send your answer as a message and it will pick it up.";
    },
  },
  langy_turn_in_progress: {
    title: "Langy is still replying",
    describe: () =>
      "There's already a response in progress for this conversation. Wait for it to finish before sending another message.",
  },
  langy_turn_not_stoppable: {
    title: "That reply already finished",
    describe: () => "Refresh to see the conversation as it stands.",
  },
  langy_turn_timeout: {
    title: "Langy hit its time limit",
    describe: () =>
      "This reply ran out of time. What Langy said and did so far is kept. Send a follow-up to continue.",
  },
  langy_turn_idle: {
    title: "Langy stopped responding",
    describe: () =>
      "This reply produced nothing for too long, so it was stopped. What Langy said and did so far is kept. Send a follow-up to continue.",
  },
  langy_turns_rate_limited: {
    // Per project, not per person: a turn loop spends against the project's
    // provider invoice whoever sends it. Distinct from `langy_rate_limited`,
    // the composer's per-user slow-down.
    title: "Too many Langy turns just now",
    describe: () => "That one wasn't sent. Wait a minute, then send it again.",
  },
  langy_ui_turn_inactive: {
    title: "Langy isn't replying right now",
    describe: () =>
      "Langy can only drive this page while it is answering you. Send it a message and ask again.",
  },
  langy_ui_run_conversation: {
    title: "This conversation can't change a page",
    describe: () =>
      "Langy ran this conversation on its own, so no page is open for it to change. Start a new conversation and ask there.",
  },
  langy_ui_member_denied: {
    title: "You don't have access to do this here",
    describe: () =>
      "Langy acts on a page with your own access, and it doesn't cover this. Ask an admin for the permission, then ask Langy again.",
  },
  langy_ui_action_unknown: {
    title: "Langy tried something this page doesn't do",
    describe: () =>
      "Langy asked the page for an action it doesn't offer. Ask Langy to try a different way.",
  },
  langy_ui_payload_invalid: {
    title: "Langy sent a change this page couldn't read",
    describe: () =>
      "The change didn't match what the page expects, so nothing was applied. Ask Langy to try again.",
  },
  langy_ui_experiment_required: {
    title: "Langy needs to know which evaluation to change",
    describe: () =>
      "No page was open, and Langy didn't name the evaluation to apply the change to. Ask again with the evaluation named, or open it first.",
  },
  langy_ui_page_out_of_date: {
    title: "This page is behind the saved evaluation",
    describe: () =>
      "The evaluation changed elsewhere, so this page could not save Langy's change. Reload the page and ask again.",
  },
  langy_ui_save_failed: {
    title: "Langy's change was not saved",
    describe: () =>
      "The change is on this page but could not be saved. Check your connection, then ask Langy again.",
  },
  langy_ui_no_browser: {
    title: "No page was open to make the change",
    describe: () =>
      "Langy tried to change a page you don't have open. Open the page and ask again, or ask Langy to make the change directly.",
  },
  langy_ui_timeout: {
    title: "Langy's change didn't finish",
    describe: () =>
      "Langy tried to update this page and the update didn't finish in time. Check whether the change landed before asking it to retry.",
  },
  langy_ui_handler_failed: {
    title: "Langy's change didn't apply",
    describe: () =>
      "The page couldn't carry out the change Langy asked for. Nothing else was affected. Ask Langy to try again.",
  },
  langy_agent_at_capacity: {
    title: "Langy is busy right now",
    describe: () =>
      "Too many conversations are running at once. Give it a few seconds and try again.",
  },
  langy_agent_not_configured: {
    title: "Langy isn't set up on this deployment",
    describe: () =>
      "This LangWatch install runs no Langy agent, so messages can't be answered. On a self-hosted install, enable the Langy agent and reload. In local development, run `haven up +langy` and reload the api.",
  },
  langy_agent_unavailable: {
    title: "Langy is unavailable",
    describe: () =>
      "Langy can't be reached right now. Your message is safe, so send it again in a moment.",
  },
  // The `/api/langy` key-authed surface. These reach an API caller reading a
  // JSON envelope, not a person reading a toast, so the copy names the
  // credential and the fix rather than reassuring anyone about their message.
  langy_api_credential_missing: {
    title: "No auth token",
    describe: () =>
      "This request carried no project API key. Send one as X-Auth-Token or an Authorization header.",
  },
  langy_api_credential_invalid: {
    title: "Auth token not accepted",
    describe: () =>
      "The token did not resolve to a project. Check it was copied whole and has not been revoked.",
  },
  langy_api_key_unowned: {
    title: "Key has no owner",
    describe: () =>
      "A Langy turn acts as a user, and this key has no owning user to act as. Use a personal API key instead.",
  },
  langy_api_key_no_langy_access: {
    title: "No Langy access",
    describe: () =>
      "The user who owns this key cannot use Langy in this project. A workspace admin can grant that access.",
  },
  langy_api_actor_missing: {
    title: "Key owner is gone",
    describe: () =>
      "The user who owns this key no longer exists, so the turn has no one to act as. Mint a new key under a current user.",
  },
  // An unattended turn refused before it started; the reader is whoever asked for the run.
  langy_unattended_actor_missing: {
    title: "Person no longer exists",
    describe: () =>
      "The person this run acts as no longer exists, so nothing ran. Request the run for a current member.",
  },
  langy_unattended_actor_deactivated: {
    title: "Account is deactivated",
    describe: () =>
      "The person this run acts as has a deactivated account, so nothing ran. Reactivate the account, or request the run for another member.",
  },
  langy_unattended_no_langy_access: {
    title: "No Langy access",
    describe: () =>
      "The person this run acts as cannot use Langy in this project, so nothing ran. A workspace admin can grant that access.",
  },
  langy_api_request_invalid: {
    title: "Invalid request body",
    describe: () =>
      "Some fields in this request were not valid. The error details list each one that was rejected — correct those and send it again.",
  },
  langy_agent_errored: {
    title: "Langy's reply failed",
    // When the provider's own sentence was captured, Langy's card replaces
    // this line with it (`langyErrorExplainer`) — an out-of-credits account
    // needs that sentence, not this one. This is the copy for when there is
    // nothing more specific to say.
    describe: () =>
      "Langy hit an error while writing this reply. Your message is safe — try again.",
  },
  langy_agent_session_lost: {
    title: "Langy lost its place",
    describe: () =>
      "Langy dropped this conversation before the reply finished. Send your message again to pick it back up.",
  },
  langy_worker_restarting: {
    title: "Langy restarted",
    describe: () =>
      "An update interrupted this reply. Nothing was lost, so send your message again.",
  },
  langy_turn_result_undelivered: {
    title: "Langy's answer couldn't be saved",
    describe: () =>
      "Langy finished this reply, but LangWatch was restarting and the answer could not be saved. Your message is safe, so send it again.",
  },
  langy_worker_stopped: {
    // "Worker" is ours, not the customer's — see `copywriting.md`. The
    // neighbouring `langy_worker_spawn_failed` already proves the same fact
    // can be told without it.
    title: "Langy stopped mid-reply",
    describe: () =>
      "Langy stopped before it could finish. Nothing you did is wrong and your message is safe, so try again.",
  },
  langy_worker_spawn_failed: {
    title: "Langy couldn't start up",
    describe: () =>
      "Langy failed to get going for this reply. Nothing was lost, so try again in a moment.",
  },
  langy_credential_resolution: {
    // One of three codes that all used to read "Couldn't verify your access"
    // while giving contradictory advice. The headline has to agree with the
    // remediation, or the customer picks the wrong one of the three: this is
    // the only one a fresh sign-in fixes.
    title: "Your sign-in needs refreshing",
    describe: () => "Sign out and back in, then try again.",
  },
  langy_model_not_configured: {
    title: "Choose a model for Langy",
    describe: () =>
      "Langy needs a model to run. Pick one in your project's model settings, then try again.",
  },
  langy_model_unavailable: {
    // The other half of `langy_model_not_configured`: there nothing is chosen,
    // here something is and this project cannot serve it. The gateway's own
    // `model_provider_not_bound` copy says to bind the provider to the key or
    // drop the prefix from the model name, which is correct for whoever
    // configures a virtual key and unusable in the panel, where the model came
    // from a menu.
    title: "Langy can't use that model",
    describe: () =>
      "The model chosen for Langy has no provider connected in this project. Pick another model, or connect its provider in model settings.",
  },
  langy_codex_plan_limit: {
    // fault: provider. The limit belongs to the customer's OpenAI plan, not to
    // anything LangWatch meters — so the copy must not read like our own
    // `resource_limit_exceeded`, whose fix is upgrading with us.
    title: "You've reached your OpenAI plan's limit",
    describe: () =>
      "Your OpenAI account has no allowance left for now. Wait for it to reset, or raise the limit with OpenAI.",
  },
  langy_codex_session_expired: {
    // fault: provider. Same fact as the plain gateway `codex_session_expired`
    // entry above; the panel aliases to that entry for its own lookup (see
    // `REGISTRY_CODE_ALIASES` in langy-error-explainer.ts) so it can hang a
    // "Sign in to Codex" action off the card, but this registry's `satisfies`
    // is exhaustive over every enumerated code regardless of who aliases it —
    // an agent or CLI caller reading this code raw still needs its own words.
    title: "Your Codex sign-in expired",
    describe: () =>
      "Codex runs on your OpenAI account, and its sign-in has expired. Sign in to Codex again to keep going.",
  },
  langy_model_not_allowed: {
    title: "That model isn't available here",
    describe: () =>
      "The model you picked isn't enabled for this project. Choose one of the configured models and send again.",
  },
  langy_not_enabled: {
    title: "Langy isn't available on this account",
    describe: () => "Contact support if you'd like access.",
  },
  langy_insufficient_scope: {
    title: "Langy doesn't have access here",
    describe: () =>
      "Langy doesn't have the permissions it needs in this project. Ask a workspace admin to grant them.",
  },
  langy_github_not_connected: {
    title: "Install the GitHub App to continue",
    describe: () => "Langy needs the LangWatch GitHub App installed to open pull requests.",
  },
  langy_github_repo_not_accessible: {
    title: "That repository isn't available to Langy",
    describe: () =>
      "The LangWatch GitHub App doesn't have access to that repository. Grant it access from Settings → Integrations → Configure, then try again.",
  },
  langy_egress_misconfigured: {
    // Fail-closed network policy: Langy refuses to run rather than leak. Not a
    // blip and not the customer's mistake — an admin has to fix the policy, so
    // "try again shortly" was advice that could only ever fail.
    title: "Langy is blocked by a network policy",
    describe: () =>
      "Langy's outbound network policy for this project is misconfigured, so it can't run safely. Ask a workspace admin to review it.",
  },

  // ---- AI-assisted features ----
  ai_call_failed: {
    // fault: provider. The model was asked and didn't answer usably. Switching
    // model is the action that actually changes the outcome; "we've been
    // notified" would be both wrong and useless here.
    title: "That model call didn't go through",
    describe: () => "Try again in a moment, or pick a different model.",
  },
  ai_content_filtered: {
    // fault: provider. The model settings work; the provider's content filter
    // refused this text, so pointing at the model configuration would send the
    // reader to fix something that is not broken.
    title: "The provider's content filter blocked this text",
    describe: () =>
      "Your model provider refused this text under its content policy. Other text still works. To allow it, relax the content filter on your provider's deployment.",
  },
  ai_query_provider_error: {
    // fault: provider. Same shape as above, but the reader is mid-search, so
    // rephrasing is the first thing worth trying.
    title: "Couldn't turn that into a search",
    describe: () =>
      "The model didn't return something we could use. Rephrase it, or pick a different model.",
  },

  // ---- validation ----
  validation_error: {
    title: "Check your input",
    describe: (error) => {
      // Zod flattens to the INPUT SCHEMA's property names, which are wire
      // identifiers: every procedure takes a `projectId` the customer never
      // sees. Name only fields that exist on screen, and name them the way the
      // screen does; the per-field detail has a proper home anyway
      // (applyHandledErrorToForm).
      const fieldErrors = error.meta.fieldErrors;
      if (fieldErrors && typeof fieldErrors === "object") {
        const labels = Object.keys(fieldErrors)
          .map((field) => label(USER_VISIBLE_FIELDS, field))
          .filter((entry): entry is string => !!entry);
        if (labels.length > 0) {
          return `There's a problem with ${listLabels(labels)}.`;
        }
      }
      // `formErrors` holds the issues whose `path` is empty. Most of them are
      // LangWatch's own form-level complaints, deliberately put there by a
      // service so this line can render them — but the empty path is also
      // where zod files `unrecognized_keys`, whose sentence is built from
      // SCHEMA identifiers rather than from anything the customer typed. See
      // {@link ZOD_KEY_PROSE}.
      const formErrors = error.meta.formErrors;
      if (Array.isArray(formErrors)) {
        const first = formErrors.find(
          (entry): entry is string => typeof entry === "string" && !ZOD_KEY_PROSE.test(entry),
        );
        if (first) return safeProse(first);
      }
      return "Some of the values aren't valid.";
    },
  },
  schema_failure: {
    // One offending field, as a link in a `validation_error`'s reason chain —
    // and, when a route raises it alone, an error in its own right.
    title: "Check your input",
    describe: (error) => {
      const field = label(USER_VISIBLE_FIELDS, str(error, "field", ""));
      return field ? `There's a problem with ${field}.` : "Some of the values aren't valid.";
    },
  },
  request_body_unreadable: {
    title: "The request did not arrive in full",
    describe: () => "The connection closed before the whole request was sent. Send it again.",
  },
  malformed_request: {
    title: "That request couldn't be read",
    describe: () => "Check the format of what was sent, then try again.",
  },
  unsupported_media_type: {
    title: "That request was sent in the wrong format",
    describe: () => "Send the body with the Content-Type this endpoint reads, then try again.",
  },
  // ==========================================================================
  // Hosted MCP. Read by an MCP client and the person who configured it, not on
  // a LangWatch page, so the words say what to do in the client.
  // ==========================================================================
  mcp_authorization_required: {
    title: "Sign in to use the LangWatch MCP server",
    describe: () =>
      "Connect your MCP client to LangWatch, or send an API key from Settings > API Keys as the bearer.",
  },
  mcp_invalid_token: {
    title: "Your MCP sign-in has expired",
    describe: () => "Sign in to LangWatch again from your MCP client.",
  },
  mcp_invalid_api_key: {
    title: "That API key isn't valid",
    describe: () =>
      "Check the API key your MCP client sends is current and copied in full, or create a new one in Settings > API Keys.",
  },
  mcp_grant_revoked: {
    title: "Your access to this project has ended",
    describe: () =>
      "You no longer have access to the project this sign-in was for. Ask an admin, then sign in again.",
  },
  mcp_session_not_found: {
    title: "This MCP session has ended",
    describe: () => "Your MCP client opens a new session on its own. Reconnect if it does not.",
  },
  mcp_route_not_found: {
    title: "Not found",
    describe: () => "Check the MCP server URL your client is configured with.",
  },
  mcp_metadata_unpublished: {
    title: "No document is published here",
    describe: () => "LangWatch publishes its OAuth metadata at the protected-resource path.",
  },
  mcp_session_id_required: {
    title: "That MCP request needs a session",
    describe: () => "Send an initialize request first, then the session id it returns.",
  },
  mcp_method_not_allowed: {
    title: "That method isn't supported here",
    describe: () => "Check the MCP server URL and the request your client sends.",
  },
  mcp_session_project_mismatch: {
    title: "This MCP session is for another project",
    describe: () =>
      "A session keeps the project it opened with. Open a new session with the X-Project-Id you want.",
  },
  mcp_session_limit_reached: {
    title: "Too many open MCP sessions",
    describe: (error) =>
      `This key already has ${num(error, "maxSessions", 0) || "the most"} open sessions. Close some, then try again.`,
  },
  mcp_store_unavailable: {
    title: "The MCP server is briefly unavailable",
    describe: () => "Your MCP client retries on its own. Try again in a moment.",
  },
  upgrade_in_progress: {
    title: "LangWatch is upgrading",
    describe: () =>
      "This part of LangWatch is being upgraded and will be back in a minute or two. It retries on its own.",
  },
  upgrade_not_found: {
    title: "That upgrade record wasn't found",
    describe: () => "The step or run may be from another installation. Reload the upgrades page.",
  },
  upgrade_invalid_cursor: {
    title: "That page of upgrade runs couldn't be read",
    describe: () => "Reload the upgrades page to start from the newest run.",
  },
  upgrade_plan_unavailable: {
    title: "The upgrade preview isn't available here",
    describe: () =>
      "This process was started without the release manifests a preview needs. Open the preview from the API.",
  },
  upgrade_step_not_failed: {
    title: "Only a failed step can be retried",
    describe: (error) => {
      const status = str(error, "status", "");
      return status
        ? `This step is ${status}, not failed. Reload the upgrades page to see where it stands.`
        : "This step is not failed. Reload the upgrades page to see where it stands.";
    },
  },
  // ==========================================================================
  // Codes raised by the Go services (generated into `goErrorCodes` by
  // cmd/herrgen). They reach the browser whenever the control plane proxies a
  // Go service — an `herr.E` adapts into a HandledError losslessly, so a
  // gateway or agent failure arrives here as a first-class handled error.
  //
  // Some of these can only ever happen server-to-server and no customer will
  // realistically see them. They still need copy, because the type demands it
  // and because "realistically" is doing a lot of work in that sentence.
  // ==========================================================================

  // ---- AI gateway ----
  invalid_api_key: {
    title: "That API key isn't valid",
    describe: () => "Check the key, or generate a new one in settings.",
  },
  virtual_key_revoked: {
    title: "This API key has been revoked",
    describe: () => "Generate a new one in settings.",
  },
  codex_session_expired: {
    // The gateway's own code for a dead Codex OAuth session (401). Langy has a
    // richer inline card for the same failure (`langy_codex_session_expired`
    // with a "Sign in to Codex" action); this is the plain registry copy for
    // when the gateway proxies the code to any other surface.
    title: "Your OpenAI session expired",
    describe: () =>
      "Codex runs on your OpenAI account, and its sign-in has expired. Sign in again to keep using it.",
  },
  budget_exceeded: {
    // The gateway's 402. `budget_scope` and `budget_window` are enumerated, so
    // the headline names whose limit ran out and the body says when it resets.
    title: "Your AI spending limit is reached",
    titleFor: (error) => {
      const owner = budgetMetaWord(error, "budget_scope", BUDGET_SCOPE_OWNERS);
      if (!owner) return undefined;
      const period = budgetMetaWord(error, "budget_window", BUDGET_WINDOW_ADJECTIVES);
      return `${owner} ${period ? `${period} ` : ""}AI spending limit is reached`;
    },
    describe: (error) => {
      const reset =
        budgetMetaWord(error, "budget_window", BUDGET_WINDOW_RESETS) ??
        "Requests are blocked until the limit is raised.";
      return `${reset} An admin can raise it in AI Gateway budgets.`;
    },
  },
  credits_required: {
    // The gateway's 402 for a LangWatch models call nobody pays for (ADR-252).
    title: "LangWatch models calls need prepaid credits",
    describe: () =>
      "This organization has not bought prepaid credits yet. Buy credits in Plan & billing, then send the call again. Nothing was charged.",
  },
  credits_exhausted: {
    title: "Your prepaid credits are used up",
    describe: () =>
      "This organization has no prepaid credits left for LangWatch models. Buy more in Plan & billing, then send the call again. If Auto top-up is on, check it there: it stops at its monthly limit and turns off when a card is declined. Nothing was charged.",
  },
  end_user_required: {
    title: "This key needs a user on every request",
    describe: () => "Send the OpenAI user field or the X-LangWatch-End-User-Id header.",
  },
  virtual_key_disabled: {
    title: "This key is disabled",
    describe: () => "An administrator can re-enable it; the key itself is unchanged.",
  },
  virtual_key_expired: {
    // Distinct from revoked on purpose: the key material is intact, so the
    // cheap fix is a new date rather than a new secret in every client.
    title: "This key has expired",
    describe: () => "Extend its expiration date in settings, or create a new key.",
  },
  rate_limited: {
    title: "Too many requests",
    describe: () => "Slow down for a moment, then try again.",
  },
  model_not_allowed: {
    title: "That model isn't allowed",
    describe: () => "Pick a different model, or ask an admin to allow it.",
  },
  operation_unsupported: {
    title: "That model isn't answered here",
    describe: () => "Call this model on the route it supports, or pick a different model.",
  },
  no_provider_configured: {
    title: "No model provider configured",
    describe: () => "Add a provider in settings to continue.",
  },
  model_provider_not_bound: {
    // The gateway builds the list of prefixes this key actually reaches, so
    // the reader is told what to type instead of only what failed. When the
    // message is absent (an older gateway), the generic sentence still stands.
    title: "That provider isn't bound to this key",
    describe: (error) =>
      `The model name asks for a provider this virtual key has no slot for.${reachableSentence(error)} Bind that provider to the key, or drop the prefix from the model name.`,
  },
  model_not_recognized: {
    // Different from model_provider_not_bound: there the caller named a
    // provider, here they named a model and no bound provider serves it. The
    // two fixes differ, so the two errors do.
    title: "No provider on this key serves that model",
    describe: (error) =>
      `No provider bound to this virtual key declares that model.${reachableSentence(error)} Add the model to the provider that serves it, or name the provider in the model string.`,
  },
  model_provider_routing_handle_invalid: {
    title: "That routing handle can't be used",
    describe: (error) =>
      strEq(error, "problem", "reserved")
        ? "That name already means a provider type, so requests using it would be ambiguous. Choose a different name."
        : "A routing handle starts with a letter or a number, then uses only letters, numbers, hyphens and underscores, up to 32 characters.",
  },
  model_provider_routing_handle_taken: {
    title: "That routing handle is already in use",
    describe: () =>
      "Another model provider in this organization uses that routing handle. A handle has to name one provider, so choose a different name.",
  },
  realtime_session_limit: {
    // The request-rate limits do not bound voice: one mint opens a call that
    // bills for as long as it runs. What frees a slot is a call ending, so
    // the copy says that rather than "slow down".
    title: "This key has all its voice calls open",
    describe: () => "Wait for a call to end, or raise the key's max open sessions in settings.",
  },
  realtime_registry_unavailable: {
    // Nothing was minted, so the reader is not holding a half-open session.
    // Saying so is what stops them looking for one.
    title: "Couldn't start the voice session",
    describe: () => "No session was created. Try again in a moment.",
  },
  voice_broker_unavailable: {
    // No call was created. This instance is full or shutting down, and
    // another one answers the retry.
    title: "Couldn't start the voice call",
    describe: () => "No call was created. Try again in a few seconds.",
  },
  guardrail_blocked: {
    title: "Blocked by a guardrail",
    describe: () => "This request didn't pass one of your configured policies.",
  },
  guardrail_upstream_unavailable: {
    // 503 from the guardrail evaluator itself, not a policy decision: the
    // request was neither allowed nor blocked, so the copy must not imply the
    // customer's content was refused.
    title: "Guardrails are temporarily unavailable",
    describe: () => "This request wasn't checked. Try again in a moment.",
  },
  policy_violation: {
    title: "Blocked by a policy",
    describe: () => "This request isn't allowed by your organization's rules.",
  },
  provider_error: {
    title: "The model provider returned an error",
    describe: () => "Try again, or switch to a different provider.",
  },
  provider_timeout: {
    title: "The model provider timed out",
    describe: () => "Try again in a moment.",
  },
  /*
   * The three below used to reach customers as provider_timeout — "try again
   * in a moment" for a settings mistake that would repeat forever. Each one
   * names the setting to change instead, and the model from `meta` where it
   * narrows the answer.
   *
   * They deliberately do NOT name the provider. `meta.provider` carries the
   * dispatch engine's own id ("vertex", "vllm"), which is not a name to show
   * anyone, and turning it into one needs a table. The app already has two and
   * they disagree: `server/modelProviders/registry` calls Bedrock "Bedrock" and
   * is what Settings → Model Providers renders, while
   * `features/onboarding/regions/model-providers/registry` calls it "AWS
   * Bedrock". A third table here would have disagreed with both, and a name the
   * customer cannot find on the page this copy sends them to is worse than no
   * name at all. Importing the one Settings renders is not open either: it
   * statically pulls the model catalog (`loadModelCatalog` → `llmModels.json`,
   * ~570 KB) into every bundle that renders an error message.
   *
   * Little is lost. The gateway's remediation tips already name the provider
   * and its credential artefact ("Vertex AI authenticates with a Google Cloud
   * service-account JSON document, not an API key…"), so the customer still
   * learns which provider failed — from the line that also tells them what to
   * do about it. Name it here once one client-safe provider-name module exists.
   */
  provider_credential_invalid: {
    // "Can't be used" rather than "not accepted": nothing reached the provider,
    // so nobody accepted or refused anything. The sibling code below is the one
    // the provider actually judged, and the two titles have to say which is
    // which or the split buys nothing.
    title: "Those provider credentials can't be used",
    describe: () =>
      "The credentials saved for this provider could not be used to authenticate. Check them in Settings → Model Providers.",
  },
  provider_credential_rejected: {
    title: "The model provider rejected its credentials",
    describe: () =>
      "The provider received the credentials and refused them, so the account behind them is what to check — not their format.",
  },
  provider_config_invalid: {
    title: "This provider is not set up to serve that model",
    // The body names the gap, so the headline has to name the same one.
    titleFor: (error) => {
      switch (str(error, "problem", "")) {
        case "api_key_missing":
          return "This provider has no API key saved";
        case "endpoint_missing":
          return "This provider has no endpoint URL saved";
        case "deployment_missing":
          return "This provider has no deployment for that model";
        case "operation_unsupported":
          return "This provider does not support this kind of request";
      }
      return undefined;
    },
    describe: (error) => {
      const model = str(error, "model", "");
      // One code, several different things to change. Telling a customer whose
      // provider was saved with no API key to "add the model" sends them to the
      // wrong field, so the gateway names the gap and each gets its sentence.
      switch (str(error, "problem", "")) {
        case "api_key_missing":
          return "This model provider is enabled with no API key saved, so the request never reached it. Add the API key in Settings → Model Providers.";
        case "endpoint_missing":
          return "This model provider has no endpoint URL saved, so there was nowhere to send the request. Add the endpoint in Settings → Model Providers.";
        case "deployment_missing":
          return model
            ? `This model provider has no deployment mapped for ${model}. Add the deployment mapping in Settings → Model Providers.`
            : "This model provider has no deployment mapped for that model. Add the deployment mapping in Settings → Model Providers.";
        case "operation_unsupported":
          return "This model provider does not support this kind of request. Pick a model from a provider that does.";
      }
      if (model) {
        return `No provider on this project is configured for ${model}. Add it to one in Settings → Model Providers.`;
      }
      return "Add the model to this provider in Settings → Model Providers, or send the request to a provider that serves it.";
    },
  },
  provider_connection_failed: {
    // Distinct from the app's `provider_unreachable`, which is a credential
    // CHECK finding nothing answering. This one is a real request that never
    // left, so the copy must not say anything about a key being unchecked.
    title: "The model provider could not be reached",
    describe: () => "Try again in a moment.",
  },
  request_abandoned: {
    title: "The request was cancelled before the provider answered",
    describe: () => "Send it again if you still need the answer.",
  },
  checkup_clickhouse_migration_failed: {
    title: "A ClickHouse migration failed",
    describe: () =>
      "A ClickHouse migration failed on at least one target. Fix the cause it names, then run the upgrade again.",
  },
  checkup_clickhouse_migrations_pending: {
    title: "ClickHouse migrations are pending",
    describe: () => "Run the ClickHouse migrations, then run the checkup again.",
  },
  checkup_clickhouse_not_configured: {
    title: "ClickHouse is not configured",
    describe: () => "Set CLICKHOUSE_URL on the app and worker deployments.",
  },
  checkup_clickhouse_unreachable: {
    title: "ClickHouse did not answer",
    describe: () => "Check CLICKHOUSE_URL and that ClickHouse accepts connections from the app.",
  },
  checkup_email_not_configured: {
    title: "Email is not configured",
    describe: () =>
      "Set EMAIL_PROVIDER to smtp, ses, sendgrid or resend with its credentials, and restart.",
  },
  checkup_gateway_control_plane_mismatch: {
    title: "The AI Gateway reports another control plane",
    describe: () => "Point the gateway's control plane URL at this app.",
  },
  checkup_gateway_unreachable: {
    title: "The AI Gateway did not answer",
    describe: () => "Check that the gateway is running and that the app can reach it.",
  },
  checkup_license_corrupted: {
    title: "The license could not be read",
    describe: () => "Enter the activation code or license key again.",
  },
  checkup_license_expired: {
    title: "The license has expired",
    describe: () => "Renew it, then enter the new activation code on the License page.",
  },
  checkup_license_invalid: {
    title: "The license does not verify",
    describe: () => "Enter the activation code or license key again, or contact support.",
  },
  checkup_lwql_not_provisionable: {
    title: "LWQL functions cannot be provisioned",
    describe: () =>
      "Set user_defined_zookeeper_path on every ClickHouse replica so functions live in Keeper.",
  },
  checkup_model_provider_refused: {
    title: "A model provider refused the test call",
    describe: () => "Check the provider's key and quota on the Model Providers page.",
  },
  checkup_no_model_provider: {
    title: "No model provider is configured",
    describe: () => "Add a model provider on the Model Providers page.",
  },
  checkup_not_self_hosted: {
    title: "The checkup is for self-hosted installs",
    describe: () =>
      "LangWatch Cloud runs these checks itself. Nothing on this page needs your action.",
  },
  checkup_postgres_migration_failed: {
    title: "A Postgres migration failed",
    describe: () => "Resolve the failed migration, then run the migrations again.",
  },
  checkup_postgres_migrations_pending: {
    title: "Postgres migrations are pending",
    describe: () => "Run the Postgres migrations, then run the checkup again.",
  },
  checkup_postgres_unreachable: {
    title: "Postgres did not answer",
    describe: () => "Check DATABASE_URL and that the database accepts connections from the app.",
  },
  checkup_redis_not_configured: {
    title: "Redis is not configured",
    describe: () => "Set REDIS_URL on the app and worker deployments.",
  },
  checkup_redis_unreachable: {
    title: "Redis did not answer",
    describe: () => "Check REDIS_URL and that Redis accepts connections from the app.",
  },
  checkup_sign_up_screening_keys: {
    title: "A sign-up screening gateway key is missing or refused",
    describe: () =>
      "Mint the key in the screening prompt project, allow the sign-up-screening model and set the secret.",
  },
  checkup_smtp_refused: {
    title: "The SMTP server refused the connection",
    describe: () => "Check the SMTP host, port and credentials.",
  },
  checkup_storage_write_failed: {
    title: "Writing to storage failed",
    describe: () =>
      "Check the bucket or path exists and that the app's credentials allow put and delete.",
  },
  chain_exhausted: {
    title: "Every provider failed",
    describe: () => "Check your provider settings, then try again.",
  },
  circuit_open: {
    title: "Paused after repeated failures",
    describe: () => "We'll retry automatically. Try again shortly.",
  },
  auth_upstream_unavailable: {
    // 503: the check itself didn't run. Nothing is wrong with the account, so
    // the copy must not read like a credential problem — the customer would
    // go and rotate a perfectly good key.
    title: "Access checks are temporarily unavailable",
    describe: () => "Nothing changed on your account. Try again in a moment.",
  },

  // ---- NLP engine ----
  invalid_workflow: {
    title: "This workflow isn't valid",
    describe: () => "Check the steps and try again.",
  },
  invalid_dataset: {
    title: "This dataset isn't valid",
    describe: () => "Check its columns and try again.",
  },
  unsupported_node_kind: {
    title: "This step isn't supported",
    describe: () => "Remove or replace it to run the workflow.",
  },
  jsonpath_no_match: {
    // The endpoint answered; only the output path missed. Copy about reaching it would be wrong.
    title: "The reply has no value at the output path",
    describe: () => "The request went through. Check the output path against the response.",
  },
  code_block_timeout: {
    title: "A code step took too long",
    describe: () => "Simplify it, or reduce how much data it processes.",
  },
  idle_timeout: {
    title: "This run timed out",
    describe: () => "Try running it again.",
  },
  child_unavailable: {
    title: "Temporarily unavailable",
    describe: () => "Try again in a moment.",
  },
  gateway_unavailable: {
    title: "Temporarily unavailable",
    describe: () => "Try again in a moment.",
  },
  upstream_http_error: {
    title: "A connected service returned an error",
    describe: (error) =>
      describeUpstreamStatus({
        error,
        whenAbsent: "Try again in a moment.",
        whenOther: "Check its configuration, then try again.",
      }),
  },
  guardrail_attach_forbidden: {
    title: "You don't have permission to attach guardrails",
    describe: () => "Ask an admin on your team for access to this project.",
  },
  guided_onboarding_path_unknown: {
    title: "This onboarding path is not one we know",
    describe: () => "Pick one of the paths the guided onboarding offers and try again.",
  },
  github_not_connected: {
    title: "GitHub is not connected",
    describe: () =>
      "Connect GitHub for this organization in Settings, Integrations. An organization admin can do it.",
  },
  github_installation_account_mismatch: {
    // The callback carried an installation on a GitHub account this flow never
    // named. Starting again from the organization's own settings is the only
    // action, and it is the one that mints a fresh, correctly bound state.
    title: "That GitHub installation belongs to a different account",
    describe: () =>
      "Start the connection again from Settings, Integrations, and pick the account you want to connect.",
  },
  github_installation_suspended: {
    // Only a person on github.com can lift a suspension, so there is nothing to
    // retry and nothing to change in LangWatch.
    title: "The GitHub connection is suspended",
    describe: () =>
      "GitHub has suspended the LangWatch app for this account. Resume it from the app's page on GitHub.",
  },
  github_repo_not_accessible: {
    title: "That repository isn't available to LangWatch",
    describe: () =>
      "The GitHub app doesn't have access to that repository. Grant it access from Settings, Integrations, Configure, then try again.",
  },
  github_rate_limited: {
    // fault: provider. Nobody did anything wrong, GitHub is simply throttling.
    title: "GitHub is rate limiting requests",
    describe: () => "Try again in a few minutes.",
  },
  github_pr_not_mapped: {
    // Two causes, one sentence each: the repository was never connected, or it
    // was and the mapping has not run yet. Both are waits, not mistakes.
    title: "That pull request isn't linked yet",
    describe: () =>
      "Connect the repository in Settings, Integrations, or wait a few minutes for the linking to catch up.",
  },
  virtual_key_not_found: {
    title: "Virtual key not found",
    describe: () =>
      "It may have been deleted, or it isn't shared with you. Reload to see the keys you can open.",
  },
  virtual_key_provider_credential_destination_refused: {
    title: "The gateway does not call that address",
    describe: () => OUTBOUND_REFUSAL_REMEDY,
  },
  virtual_key_changed: {
    title: "This virtual key changed in the meantime",
    describe: () => "Someone saved this key after you opened it. Check it and try again.",
  },
  virtual_key_expiry_in_past: {
    // Says what to do rather than what was wrong: the date is still in the
    // field, so the only useful sentence is the one that gets it saved.
    title: "That expiration date has already passed",
    describe: () => "Pick a date in the future, or choose Never so the key does not expire.",
  },
  routing_policy_required: {
    title: "Choose a routing policy",
    describe: () => "Policy routing needs a routing policy. Pick one, or switch the routing mode.",
  },
  routing_policy_conflict: {
    title: "This routing mode does not use a routing policy",
    describe: () => "Remove the routing policy, or switch the key to policy routing.",
  },
  providers_allowed_empty: {
    title: "Select at least one provider",
    describe: () =>
      "A key with no providers can serve nothing. Pick a provider, or allow all of them.",
  },
  providers_not_in_scope: {
    title: "That provider is not available to this key",
    describe: () =>
      "Choose providers from this key's own scope, or ask an admin to share the provider.",
  },
  cloud_ops_key_mismatch: {
    title: "Cloud operations cannot start",
    describe: () =>
      "The licence key for this release is missing or does not match it. Ask whoever runs this deployment to fix it.",
  },
  // Main imported this from the voice-agents flag module so the copy could not
  // drift. That import is impossible here: @langwatch/feature-flag-contract, which
  // owns the constant, already depends on @langwatch/handled-error, so importing it
  // back would be a workspace cycle. The literal is duplicated deliberately.
  voice_call_record_not_ready: {
    title: "The call record is not ready yet",
    describe: () => "The provider is still finishing this call. Try again in a moment.",
  },
  voice_agents_disabled: {
    // voiceAgents.message has zero imports of its own, so pulling it in here
    // never drags server-only Prisma code into this client-bundled registry.
    title: "Voice agents are not enabled for this project",
    describe: () => "Ask an admin to turn the feature on for this project.",
  },
  voice_key_missing: {
    title: "No key configured for this voice provider",
    describe: () => "Add a provider key for this project, then try again.",
  },
  voice_mint_failed: {
    title: "Could not start the call",
    describe: () => "The voice provider refused the request. Try again.",
  },
  voice_name_required: {
    title: "A name is required to save the agent",
    describe: () => "",
  },
  voice_phone_transport_unavailable: {
    title: "Phone targets have no browser call",
    describe: () =>
      "A phone target has no browser call. Run a scenario against the phone number instead.",
  },
  voice_recording_unavailable: {
    title: "The call recording is not available",
    describe: () => "",
  },
  voice_recording_key_missing: {
    title: "The call recording is not available",
    describe: () => "",
  },
  voice_conversation_mismatch: {
    title: "This conversation does not belong to the minted session",
    describe: () => "",
  },
  voice_session_invalid: {
    title: "The session is invalid or has expired",
    describe: () => "Start the call again.",
  },
  gateway_a2a_target_destination_refused: {
    title: "The gateway does not call that address",
    describe: () => OUTBOUND_REFUSAL_REMEDY,
  },
  gateway_a2a_target_headers_need_replacing: {
    title: "Upstream headers need replacing",
    describe: () =>
      "The upstream URL now points at a different origin, so its saved headers were not kept. Enter the headers for the new upstream, or save it with none.",
  },
  gateway_a2a_target_name_taken: {
    title: "Agent target name taken",
    describe: () => "Another agent target in this scope uses that name. Pick a different name.",
  },
  gateway_a2a_target_not_found: {
    title: "Agent target not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  gateway_cache_rule_not_found: {
    title: "Cache rule not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  gateway_guardrail_not_found: {
    title: "Guardrail not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  gateway_guardrail_project_not_found: {
    title: "Project not found",
    describe: () => "It may have been deleted, or your access to it may have been removed.",
  },
  gateway_guardrail_changed: {
    title: "This guardrail changed in the meantime",
    describe: () =>
      "Someone changed or removed this guardrail after you opened it. Reload the list and try again.",
  },
  gateway_guardrail_engine_not_allowed: {
    title: "That evaluator does not run on the gateway",
    describe: () =>
      "A guardrail holds the request until it answers, so it runs only a decision model, a specialised model or code, and a decision model does not check each streamed chunk. For an LLM judge, set a decision model in Settings > Model Providers, under Default Models, Instant Evals, then choose it in the evaluator. Otherwise choose another evaluator or another direction.",
  },
  gateway_guardrail_variables_invalid: {
    title: "Some variables have nothing to read",
    describe: () =>
      "Every variable the evaluator requires must read the input or the output of the call. The output exists only after the model call.",
  },
  gateway_guardrail_evaluator_invalid: {
    // The wire message names the stored execution mode and an internal code.
    // Neither is what the customer has to change: they pick an evaluator, and
    // the two things that make one eligible are being enabled in this project
    // and being set to run as a guardrail.
    title: "That evaluator cannot run as a guardrail",
    describe: () =>
      "A guardrail needs an evaluator that is enabled in this project and set to run as a guardrail. Turn it on for this project and set it to run as a guardrail, or choose one that already does.",
  },
  gateway_budget_cycle_anchor_invalid: {
    // Names the window back, because the fix is to change one of the two:
    // drop the anchor, or pick a window that rolls.
    title: "That window can't start on a chosen date",
    describe: (error) => {
      const window = str(error, "window", "");
      return window
        ? `A ${window.toLowerCase()} budget doesn't roll on a cycle, so it has no start date to set. Pick a minute, hour, day, week or month window, or drop the start date.`
        : "This budget doesn't roll on a cycle, so it has no start date to set. Pick a minute, hour, day, week or month window, or drop the start date.";
    },
  },
  trace_project_required: {
    // Names the one field that fixes it, since the alternative fix (an
    // administrator setting the organization's governance project up) is
    // not something the person looking at this form can do.
    title: "This key needs somewhere for its traces to land",
    describe: () =>
      "Pick the project where its traces and costs land, under Ownership. Without one its spend is invisible and no budget can cap it.",
  },
  gateway_trace_project_ambiguous: {
    // The refusal is about what the key did NOT say, so the copy has to
    // say it back: the caller believes they already picked the project.
    title: "This key doesn't say where its traces land",
    describe: (error) => {
      const scopes = num(error, "project_scope_count", 0);
      return scopes > 1
        ? `It can reach ${scopes} projects, so its traces and costs would go to none of them. Pick the one they should land in.`
        : "Pick the project where its traces and costs land. Without one they go to a hidden governance project, and every budget on the project you had in mind counts nothing.";
    },
  },
  gateway_trace_project_not_a_destination: {
    // The form is still open with the aggregate picked, so the copy says
    // what to pick instead.
    title: "That project doesn't receive traces",
    describe: () =>
      "It reads traces from other projects and has none of its own. Pick one of the projects it reads as this key's destination.",
  },
  gateway_trace_project_unknown: {
    // Says the destination is the problem, not the key, because the form
    // shows a picker and the natural reading of a refusal there is that the
    // whole key was rejected.
    title: "That project isn't in this organization",
    describe: () =>
      "Pick a project this organization owns for its traces and costs to land in. The one saved on this key no longer resolves.",
  },
  gateway_budget_scope_unreachable: {
    // Says what would have gone wrong rather than what was rejected: a budget
    // that never fires looks identical to one that was never breached, so the
    // reason this was worth refusing is the whole message.
    title: "Nothing would count against this budget",
    describe: (error) => {
      const scopeType = str(error, "scope_type", "scope");
      return `None of your keys send traffic to that ${scopeType}, so this budget would never spend and never stop anything. Put it where your keys already run, scope a key to that ${scopeType}, or save it anyway to set it up ahead of the keys that will use it.`;
    },
  },
  gateway_spend_group_by_unstable: {
    // Says what the numbers would have done, not what the walk does
    // internally: "your totals could double-count" is actionable, "the
    // cursor is not exact over a mutable group key" is not.
    title: "These totals would not add up yet",
    describe: (error) => {
      const settlesAt = str(error, "settles_at", "");
      const when = settlesAt ? ` Requests in this range finish arriving at ${settlesAt}.` : "";
      return `Recent requests can still change which model or provider they are counted under, and which time bucket they fall in, so grouping this way now could count some twice and miss others. Ask for an older range, group by key or end user instead, or allow an approximate read if you only need a rough shape.${when}`;
    },
  },
  gateway_scope_org_mismatch: {
    // Names the KIND of scope, never the id — the id belongs to a record in
    // another organization, which is exactly what this guard refuses to
    // confirm the existence of.
    title: "That scope isn't in this organization",
    describe: (error) => {
      const scopeType = str(error, "scope_type", "");
      return scopeType
        ? `Pick a ${scopeType} that belongs to this organization.`
        : "Pick a scope that belongs to this organization.";
    },
  },
  gateway_guardrail_project_mismatch: {
    title: "That guardrail is in a different project",
    describe: () =>
      "A key can only use guardrails from its own project. Pick one from this project instead.",
  },
  spend_source_unavailable: {
    // fault: platform. Says what is missing, not which engine is missing it.
    title: "Spend isn't available for this key",
    describe: () => "This deployment doesn't record spend per key, so there's no figure to show.",
  },
  sso_break_glass_expiry_out_of_range: {
    title: "Pick an end date within ninety days",
    describe: () =>
      "A way back in always ends. Choose a date in the future and no more than ninety days out, then renew it if it is still needed.",
  },
  sso_break_glass_holder_ineligible: {
    title: "That person cannot use this way back in",
    describe: () =>
      "A way back in has to name an administrator of this organization who can also sign in with a password. Pick somebody from the list.",
  },
  sso_break_glass_last_way_in: {
    title: "This is the only way back in",
    describe: () =>
      "Single sign-on is live, so removing the last way back in would lock everyone out. Grant somebody else one first.",
  },
  webhook_endpoint_not_found: {
    // An archived endpoint reads the same as one that never existed, so the
    // copy names archiving as the likely cause rather than only the typo.
    title: "That webhook endpoint isn't there",
    describe: () =>
      "It may have been archived, or the id may belong to another organization. List your endpoints to see the ones that are live.",
  },
  webhook_endpoint_invalid: {
    // Names what the endpoint form can get wrong, rather than echoing the
    // server's sentence: `meta.message` on this code can carry an internal
    // reason, and the customer channel is not where that goes.
    title: "That webhook endpoint can't be saved",
    describe: (error) => {
      if (strEq(error, "reason", "metadata_address")) {
        return "That address is reserved for the hosting platform's own services, so webhooks can't be sent to it. Use the address of your own receiving service.";
      }
      if (strEq(error, "reason", "private_address")) {
        return "That address is on a private network, so webhooks can't be sent to it. Use a publicly reachable HTTPS address.";
      }
      return "Check the address matches the destination: an HTTPS endpoint needs a URL reachable over HTTPS, and an Amazon SQS destination needs a standard queue URL plus credentials that may write to it. Then check that every subscribed event type is one the catalog lists, that the delivery controls are inside their limits, and that you are not moving an existing endpoint to another destination, which needs a new endpoint instead.";
    },
  },
  webhook_event_not_found: {
    // Says the two things a caller can act on: the log's horizon, and that
    // governance events were never in it to begin with.
    title: "That event isn't in the log",
    describe: () =>
      "It may have aged out of the events log, or it may be a budget or virtual-key event, which are delivered by webhook but not retained here.",
  },
  webhook_test_rate_limited: {
    title: "Too many test deliveries just now",
    describe: () => "That test wasn't sent. Wait a minute, then send it again.",
  },
  external_id_conflict: {
    // The id is the caller's own, so naming it back is the fastest way to see
    // which of a batch of provisioning calls collided.
    title: "That external ID is already in use",
    describe: (error) => {
      const externalId = str(error, "external_id", "");
      return externalId
        ? `Another record in this organization already uses "${externalId}". Pick a different one, or update that record instead.`
        : "Another record in this organization already uses it. Pick a different one, or update that record instead.";
    },
  },
  idempotency_error: {
    // Two refusals share one code because the caller's next move is the same
    // shape in both scenarios: stop reusing this key, or wait for the first
    // request to land. `meta.reason` is what lets the copy say which.
    title: "That idempotency key can't answer this request",
    describe: (error) =>
      str(error, "reason", "") === "in_progress"
        ? "The first request sent with this key is still running. Wait a moment, then retry with the same key."
        : "This key was already used for a different request. Send a new key, or repeat the original request exactly.",
  },
  cache_rule_not_found: {
    title: "Cache rule not found",
    describe: () => "It may have been archived by someone else.",
  },
  cache_entry_not_found: {
    // One answer for every way a read comes back empty: never written, past
    // its lifetime, dropped, or written before the instance's encryption key
    // changed. The next step is the same in all of them, so the copy names it
    // and says nothing about which one happened.
    title: "No cache entry with that name",
    describe: () =>
      "The entry was never stored, or its lifetime has passed. Produce the value again and store it.",
  },
  budget_not_found: {
    title: "Budget not found",
    describe: () => "It may have been archived by someone else.",
  },
  gateway_provider_bindings_gone: {
    // A 410 whose copy only says "gone" leaves the reader stuck. The whole
    // value of this refusal is naming where the capability moved to.
    title: "Gateway provider bindings have moved",
    describe: () =>
      "Rate limits, rotation and fallback priority now live on the model provider itself, under the Advanced (Gateway) tab.",
  },
  invalid_cursor: {
    // Restarting the walk silently would re-serve every row the caller already
    // has, so this refuses instead; the copy says what to do about it.
    title: "That page cursor isn't valid",
    describe: () => "Start the list again from the beginning and follow next_cursor from there.",
  },
  gateway_group_budget_unsupported: {
    // Refusing beats creating a cap that quietly means something else, so the
    // copy says what the budget would NOT have done — that is the whole reason
    // the request was turned down.
    title: "Per-member budgets aren't available here",
    describe: () =>
      "This deployment can only cap a group's combined spend, not each member's. Set the budget on a team or project instead.",
  },
  ssrf_blocked: {
    title: "That address isn't allowed",
    describe: () => "Use a public URL that isn't on an internal network.",
  },
  config_invalid: {
    title: "A service isn't set up correctly",
    // Deliberately says nothing more. `pkg/config` builds this error's meta by
    // resolving each failed struct field to its environment variable name, so
    // the detail here is literally a list of our env vars — the operator finds
    // them in the service logs, where they belong. This is the clearest scenario
    // in the registry of a code whose meta must never be rendered.
    describe: () => "We've been notified. Try again in a moment.",
  },
  missing_model: {
    title: "Choose a model",
    describe: describeMissingModel,
  },

  // ---- Langy agent ----
  llm_upstream_error: {
    // A mediated model call whose failure body was the PROVIDER's, not our
    // gateway's typed envelope.
    //
    // This entry used to recite the provider's own sentence from `meta.message`
    // on the theory that it is "client-facing by design — the same text the
    // SDK shows the caller". That reasoning has a hole big enough to drive a
    // credential through: it is client-facing to whoever OWNS the key, and on a
    // LangWatch-managed provider the caller is US. OpenAI answers a bad key
    // with `Incorrect API key provided: sk-proj-…`, so reciting that body puts
    // a PLATFORM credential on a customer's screen, and then into whatever they
    // paste into a support thread. Masking it first is not a fix — a
    // shape-matching scrubber only masks the shapes someone enumerated, and the
    // key that leaks is the one whose shape they missed.
    //
    // So the prose is gone and the discriminant does the work. The proxy
    // captures the provider's own `error.type` as a typed reason next to this
    // code (llmproxy.go), which is a value from a small known set rather than
    // free text — it cannot smuggle a key, and the ones we recognise map to
    // copy written here. Everything else gets the generic line: a failure we
    // cannot name is exactly the ADR-045 "unknown" scenario, and a trace id serves
    // the customer better than a sentence we cannot vouch for.
    title: "The model provider rejected that",
    // A refused key has one fix, so the headline names it like the body does.
    titleFor: (error) => {
      if (hasReasonCode(error.reasons, PROVIDER_LIMIT_CODES)) {
        return "This provider account has no allowance left";
      }
      if (hasReasonCode(error.reasons, PROVIDER_ALLOWANCE_REASONS)) {
        return "This provider account is out of credit";
      }
      // Same order as `describe`: a refused key outranks a retired model.
      if (hasReasonCode(error.reasons, PROVIDER_CREDENTIAL_REASONS)) {
        return "This provider rejected the API key";
      }
      if (hasReasonCode(error.reasons, PROVIDER_MODEL_RETIRED_REASONS)) {
        return "The model provider retired this model";
      }
      // The two failures #9442 found, each behind the same vague headline: a model the endpoint
      // does not serve, and a setting the platform sent that the model does not take.
      if (hasReasonCode(error.reasons, PROVIDER_UNSUPPORTED_PARAMETER_REASONS)) {
        return "This model can't take a setting Langy sent";
      }
      return hasReasonCode(error.reasons, PROVIDER_MODEL_MISSING_REASONS)
        ? "This model isn't available on this provider"
        : undefined;
    },
    describe: (error) => {
      if (hasReasonCode(error.reasons, PROVIDER_ALLOWANCE_REASONS)) {
        return "Your account with this model provider has no allowance left. Check its billing or usage limits, or pick a model from a different provider.";
      }
      if (hasReasonCode(error.reasons, PROVIDER_CREDENTIAL_REASONS)) {
        return "The model provider refused this key or its permissions for this model. Check the credential configured for it and that it has access to the model, or pick a different model.";
      }
      if (hasReasonCode(error.reasons, PROVIDER_MODEL_RETIRED_REASONS)) {
        return RETIRED_MODEL_DESCRIPTION;
      }
      if (hasReasonCode(error.reasons, PROVIDER_UNSUPPORTED_PARAMETER_REASONS)) {
        return "This model doesn't accept a setting Langy sent with the request. That is a LangWatch problem, not your choice of model. Pick a different model for now, and share the trace with support.";
      }
      if (hasReasonCode(error.reasons, DEPLOYMENT_MISSING_REASONS)) {
        return "This model isn't deployed on your provider's endpoint. Pick a model you have deployed, or deploy this one and list it as a custom model in Settings, then Model Providers.";
      }
      if (hasReasonCode(error.reasons, PROVIDER_MODEL_MISSING_REASONS)) {
        return "The model provider does not serve this model to this key. Check the model name, or pick a different model.";
      }
      if (hasReasonCode(error.reasons, PROVIDER_RATE_LIMIT_REASONS)) {
        return "The model provider is rate-limiting this model right now. Wait a minute and send your message again, or pick a model with more room.";
      }
      if (hasReasonCode(error.reasons, PROVIDER_OUTAGE_REASONS)) {
        return "The model provider is temporarily unavailable. Try again shortly, or pick a different model.";
      }
      if (hasReasonCode(error.reasons, PROVIDER_INVALID_REQUEST_REASONS)) {
        return "The model provider refused the request as invalid, and it refuses the same request every time. Pick a different model, or share the trace with support.";
      }
      return "Try again, or pick a different model.";
    },
  },
  llm_provider_out_of_credit: {
    // A reason under `llm_upstream_error`; read on its own only by a surface
    // that renders reasons one by one.
    title: "This provider account is out of credit",
    describe: () =>
      "The model provider took the key and refused to generate: the account behind it has no credit left. Top it up with the provider, or pick a model from a different provider.",
  },
  llm_provider_model_retired: {
    title: "The model provider retired this model",
    describe: () => RETIRED_MODEL_DESCRIPTION,
  },
  llm_provider_key_rejected: {
    title: "This provider rejected the API key",
    describe: () =>
      "The model provider says the API key is not valid. Check the key saved for it in the model provider settings.",
  },
  lwql_app_function_hydration_failed: {
    // Deliberately says nothing about retrying a different way: the query
    // itself was fine, so there is nothing for the reader to change.
    title: "We couldn't read the trace content",
    describe: () =>
      "The query ran, but we couldn't load the conversations or traces it asked for. This is a temporary problem on our side. Try again shortly, or contact support if it persists.",
  },
  lwql_app_function_key_cap: {
    title: "That's too many records to read at once",
    describe: (error) => {
      // The cap is per key kind, so the copy names the kind the run broke
      // rather than always saying "conversations": a trace or span cap
      // rejection that talks about conversations sends the reader looking in
      // the wrong place.
      const nouns: Record<string, string> = {
        thread: "conversations",
        span: "model calls",
        trace: "traces",
      };
      const noun = nouns[String(error.meta.keyKind)] ?? "records";
      const cap = error.meta.cap;
      const capped =
        typeof cap === "number"
          ? `A single run can read ${cap.toLocaleString()} ${noun}.`
          : `A single run can only read so many ${noun}.`;
      return `${capped} Lower the row limit, group the query more coarsely, or run it in pages.`;
    },
  },
  lwql_app_function_read_budget: {
    title: "That's too much trace content to read at once",
    describe: (error) => {
      const budget = error.meta.budgetBytes;
      const sized =
        typeof budget === "number"
          ? `A single run can read ${Math.round(budget / 1_000_000).toLocaleString()} MB of trace content.`
          : "A single run can only read so much trace content.";
      return `${sized} Lower the row limit, or run the query in pages.`;
    },
  },
  lwql_app_function_unavailable: {
    title: "Extraction functions aren't available here yet",
    describe: () =>
      "This deployment hasn't finished setting up the functions this query uses. Ask your workspace administrator to redeploy, or contact support.",
  },
  agent_error: {
    title: "Something went wrong mid-answer",
    describe: () => "Try asking again.",
  },
  conversation_busy: {
    title: "Still answering",
    describe: () => "Wait for the current reply to finish.",
  },
  credentials_required: {
    // A race the platform resolves on the retry, not anything the customer
    // got wrong — so the headline says "not ready yet" rather than borrowing
    // `langy_credential_resolution`'s "verify your access", which would send
    // someone off to sign out for a failure that clears by itself.
    title: "Langy wasn't quite ready",
    describe: () => "Send that again. This usually resolves itself.",
  },
  invalid_conversation_id: {
    title: "Conversation not found",
    describe: () => "This conversation link isn't one we can open. Start a new chat to keep going.",
  },
  invalid_images: {
    title: "These images can't be sent",
    describe: () => "Attach fewer or smaller images in a supported format and try again.",
  },
  agent_session_not_found: {
    title: "The session was lost",
    describe: () => "Start a new message to continue.",
  },
  max_workers_reached: {
    title: "Busy right now",
    describe: () => "Try again in a moment.",
  },
  no_free_worker_uid: {
    title: "Busy right now",
    describe: () => "Try again in a moment.",
  },
  worker_not_ready: {
    title: "Still starting up",
    describe: () => "Try again in a moment.",
  },
  worker_spawn_failed: {
    title: "Couldn't start a session",
    describe: () => "Try again in a moment.",
  },

  // ---- shared / transport ----
  bad_request: {
    title: "Check your input",
    describe: () => "Some of the values sent weren't valid.",
  },
  unprocessable_entity: {
    title: "Check your input",
    describe: () => "The request was understood, but some values aren't valid.",
  },
  payload_too_large: {
    title: "That's too large to send",
    describe: () => "Try again with less data.",
  },
  not_found: {
    title: "Not found",
    describe: () => "It may have been deleted. Reload to see the current list.",
  },
  unauthorized: {
    title: "You're not signed in",
    describe: () => "Sign in again to continue.",
  },
  internal_error: {
    title: "Something went wrong on our end",
    describe: () => "We've been notified. Try again in a moment.",
  },
  // ==========================================================================
  // Workflow node failures from the nlpgo engine (generated into
  // `nodeErrorCodes` by cmd/herrgen). These reach the customer on an
  // experiments-v3 / optimization-studio target cell; the audience is someone
  // building a workflow, so the copy points at the node they can fix.
  // `invalid_dataset`, `unsupported_node_kind` and `upstream_http_error` are
  // shared with the herr codes above and already have copy.
  // ==========================================================================

  // ---- HTTP node ----
  http_error: {
    title: "Couldn't reach the agent",
    describe: () => "Check the URL is correct and the service is reachable, then run again.",
  },
  http_executor_unavailable: {
    title: "HTTP requests are temporarily unavailable",
    describe: () => "Try again in a moment.",
  },

  // ---- LLM node ----
  llm_error: {
    title: "The model call failed",
    // The engine attaches the provider's status here whenever it got one, and
    // without reading it an expired key, a rate limit and a provider outage
    // all read "check the node's model configuration" — advice that is right
    // once in three.
    describe: (error) =>
      describeUpstreamStatus({
        error,
        whenAbsent: "Try again, or check the node's model configuration.",
        whenOther: "Check the node's model configuration, then run again.",
        whenRejected: "Check the API key for this model provider, then run again.",
      }),
  },
  llm_executor_unavailable: {
    title: "The model runner is temporarily unavailable",
    describe: () => "Try again in a moment.",
  },
  llm_model_not_set: {
    title: "This step has no model selected",
    describe: () => "Open the node and choose a model.",
  },
  workflow_model_provider_unavailable: {
    title: "A step's model provider isn't available",
    describe: (error) => {
      const provider = str(error, "provider", "");
      const subject = provider ? `The ${provider} model provider` : "The model provider";
      return error.meta.disabled === true
        ? `${subject} is switched off. Turn it on in Settings, Model Providers, or pick another model.`
        : `${subject} isn't set up for this project. Add it in Settings, Model Providers, or pick another model.`;
    },
  },

  // ---- code node ----
  code_runner_busy: {
    title: "Too many code steps are running at once",
    describe: () => "Try again in a moment.",
  },
  code_runner_error: {
    title: "The code step failed",
    describe: () => "Check the node's code and its inputs, then run again.",
  },
  code_runner_unavailable: {
    title: "The code runner is temporarily unavailable",
    describe: () => "Try again in a moment.",
  },

  // ---- evaluator node ----
  evaluator_error: {
    title: "The evaluator failed to run",
    describe: (error) =>
      describeUpstreamStatus({
        error,
        whenAbsent: "Check its configuration, then run again.",
        whenOther: "Check its configuration, then run again.",
        whenRejected: "Check the API key for this evaluator's model provider, then run again.",
      }),
  },
  evaluator_executor_unavailable: {
    title: "The evaluator runner is temporarily unavailable",
    describe: () => "Try again in a moment.",
  },
  evaluator_missing_slug: {
    title: "This evaluator isn't fully configured",
    describe: () => "Pick an evaluator type for the node.",
  },
  evaluator_unauthorized: {
    title: "Not allowed to run this evaluator",
    describe: () => "Check your access, or ask an admin on your team.",
  },
  evaluator_unconfigured: {
    title: "This evaluator isn't configured",
    describe: () => "Finish setting it up before running.",
  },

  // ---- agent node ----
  agent_workflow_error: {
    title: "The agent step failed",
    describe: (error) =>
      describeUpstreamStatus({
        error,
        whenAbsent: "Check the agent's configuration, then run again.",
        whenOther: "Check the agent's configuration, then run again.",
      }),
  },
  agent_workflow_executor_unavailable: {
    title: "The agent runner is temporarily unavailable",
    describe: () => "Try again in a moment.",
  },
  agent_unconfigured: {
    title: "This agent isn't configured",
    describe: () => "Finish setting it up before running.",
  },
  agent_unauthorized: {
    title: "Not allowed to run this agent",
    describe: () => "Check your access, or ask an admin on your team.",
  },
  agent_missing_type: {
    title: "This agent step is incomplete",
    describe: () => "Choose what the agent should do.",
  },
  agent_unknown_type: {
    title: "This agent type isn't supported",
    describe: () => "Pick a supported agent type for the node.",
  },
  agent_missing_workflow_id: {
    title: "This agent isn't linked to a workflow",
    describe: () => "Select the workflow it should run.",
  },

  // ---- custom-workflow node ----
  custom_workflow_error: {
    title: "The referenced workflow failed",
    describe: (error) =>
      describeUpstreamStatus({
        error,
        whenAbsent: "Open it to see what went wrong, then run again.",
        whenOther: "Open it to see what went wrong, then run again.",
      }),
  },
  custom_workflow_executor_unavailable: {
    title: "The workflow runner is temporarily unavailable",
    describe: () => "Try again in a moment.",
  },
  custom_unconfigured: {
    title: "This workflow step isn't configured",
    describe: () => "Finish setting it up before running.",
  },
  custom_unauthorized: {
    title: "Not allowed to run that workflow",
    describe: () => "Check your access, or ask an admin on your team.",
  },
  custom_missing_workflow_id: {
    title: "This step isn't linked to a workflow",
    describe: () => "Select the workflow it should run.",
  },

  // ---- other node failures ----
  invalid_condition: {
    title: "A condition in this workflow isn't valid",
    describe: () => "Check the branch condition and try again.",
  },
  attachment_fetch_error: {
    title: "Couldn't load an attachment",
    describe: () => "Check the file is still available, then run again.",
  },
  connect_credential_pending: {
    title: "Hosted services are still being set up",
    describe: () =>
      "Your license is valid and its key is being prepared. Try again in a few seconds.",
  },
  step_after_unknown: {
    title: "An upgrade step depends on a step that doesn't exist",
    describe: () => "This build's upgrade steps are inconsistent. Use an official image.",
  },
  step_after_cycle: {
    title: "Upgrade steps depend on each other in a loop",
    describe: () => "This build's upgrade steps are inconsistent. Use an official image.",
  },
  contract_archive_failed: {
    title: "The upgrade couldn't archive data before removing it",
    describe: () =>
      "Nothing was dropped. Check the archive destination is reachable and writable, then retry the step.",
  },
  connect_instance_required: {
    title: "This install did not identify itself",
    describe: () =>
      "Hosted services need the install's instance id with every call. Upgrade LangWatch, then try again.",
  },
  connect_license_expired: {
    title: "This license has expired",
    describe: () => "Renew the license to use hosted services again.",
  },
  connect_license_not_registered: {
    title: "This license is not set up for hosted services",
    describe: () => "Contact LangWatch to have hosted services enabled for your license.",
  },
  connect_license_revoked: {
    title: "This license is no longer active",
    describe: () => "Hosted services are closed to it. Contact LangWatch for a new license.",
  },
  connect_service_not_entitled: {
    title: "This hosted service is not part of your license",
    describe: () => "Contact LangWatch to add it to your license.",
  },
  connect_wrong_instance: {
    title: "This license is in use by another install",
    describe: () =>
      "A license works with one install. If you rebuilt or moved this one, ask LangWatch to reset the license binding.",
  },
  context_canceled: {
    title: "The run was cancelled",
    describe: () => "Start it again when you're ready.",
  },
  engine_error: {
    title: "The run couldn't be set up",
    describe: () => "Check the workflow and its dataset, then try again.",
  },
  evaluation_results_not_saved: {
    title: "The evaluation's results could not be saved",
    describe: () => "Run or stop the evaluation again in a moment.",
  },
  hosted_models_disabled: {
    title: "LangWatch's hosted models are switched off for your organization",
    describe: () =>
      "LangWatch Instant, Evals and Judge do not run for this organization. Use a model of your own, or contact LangWatch to switch them on. Nothing was charged.",
  },
  hosted_model_restricted: {
    title: "This model is not available for your organization",
    describe: () =>
      "Your organization is kept on LangWatch Instant (preview), which cannot answer this call. Use a model of your own, or contact LangWatch. Nothing was charged.",
  },
  hosted_service_unavailable: {
    title: "The hosted service did not answer",
    describe: () =>
      "Try again in a moment. A LangWatch models call that timed out may still have been charged, so check its usage first.",
  },
  secret_already_revealed: {
    title: "This key was shown once and cannot be shown again",
    describe: () => "Create a new key if you did not save it.",
  },
  secret_reveal_expired: {
    title: "This key can no longer be shown",
    describe: () => "Create a new key if you did not save it.",
  },
  secret_unreadable: {
    title: "Something went wrong on our side",
    describe: () =>
      "A project secret is stored but cannot be read on this deployment. An operator needs to check its encryption key.",
  },
  web_push_endpoint_refused: {
    title: "Push notifications aren't available in this browser",
    describe: () =>
      "This browser's push service is not one LangWatch sends to, so notifications stay in the open tab.",
  },
  unsupported_parameter: {
    title: "That provider can't honor one of your parameters",
    describe: () => "Remove the parameter named in the message, or pick a model that supports it.",
  },
  connect_budget_above_contract_maximum: {
    title: "Cap above the agreed maximum",
    describe: (error) => {
      const maximum = num(error, "maximumUsd", 0);
      return maximum > 0
        ? `The highest cap you can set is ${maximum.toFixed(2)} USD. Contact LangWatch to raise it.`
        : "Contact LangWatch to raise the maximum.";
    },
  },
  connect_budget_not_set: {
    title: "No hosted usage budget yet",
    describe: () => "Agree a hosted usage budget for this license before using hosted services.",
  },
  connect_license_required: {
    title: "A self-hosted license is required",
    describe: () => "Only a self-hosted license can change its own hosted usage cap here.",
  },
  issued_license_not_active: {
    title: "License is not active",
    describe: () =>
      "This license is no longer active. Issue a new one or reactivate it in the registry.",
  },
  issued_license_not_found: {
    title: "License not found",
    describe: () => "No license with that identity exists in the registry. Check the license id.",
  },
  legacy_project_key_ingestion_only: {
    title: "This project key can't do that",
    describe: () =>
      "The project's own key sends traces, logs, metrics and tracked events. A shared project can allow it more, a personal project cannot. For anything else, create a personal key in Settings > API Keys and use that.",
  },
  license_already_registered: {
    title: "License already registered",
    describe: () => "This license is already in the registry, so it cannot be registered again.",
  },
  license_already_reissued: {
    title: "License already reissued",
    describe: () => "This license was already reissued. Reissue its replacement instead.",
  },
  license_overage_max_requires_overage: {
    title: "Overage maximum needs overage enabled",
    describe: () =>
      "An overage maximum only applies when on-demand overage is enabled. Enable overage first.",
  },
  license_signing_not_configured: {
    title: "License signing is not set up",
    describe: () =>
      "This deployment cannot sign licenses. Configure the license signing key first.",
  },
  identity_sign_in_locked_out: {
    title: "Sign-in is temporarily held",
    describe: () =>
      "Too many failed attempts. Wait before trying again, or reset your password to prove you own the mailbox.",
  },
  identity_session_max_lifetime_too_short: {
    title: "Session lifetime is too short",
    describe: () => "Choose a maximum session lifetime that is at least the minimum allowed.",
  },
  connect_budget_exhausted: {
    title: "Hosted usage budget is spent",
    describe: () =>
      "The hosted usage budget for this license is spent. An organization admin can raise the cap in Settings, Connect.",
  },
  connect_disabled: {
    title: "Hosted services are switched off",
    describe: () => "Hosted services are switched off for this deployment.",
  },
  connect_unreachable: {
    title: "Hosted services were not reached",
    describe: (error) => {
      const host = str(error, "host", "");
      const port = typeof error.meta.port === "number" ? String(error.meta.port) : "";
      return host
        ? `LangWatch-hosted services could not be reached. Allow outbound access to ${host}${port ? ` on port ${port}` : ""}.`
        : "LangWatch-hosted services could not be reached. Allow outbound access from this install to LangWatch.";
    },
  },
  connected_billing_commit_mismatch: {
    title: "That commit is not what the license says",
    describe: () =>
      "The prepaid commit must match the license terms. Change the commit on the license first, then onboard or renew with the same figure.",
  },
  connected_billing_not_onboarded: {
    title: "This customer has no billing account",
    describe: () =>
      "Nothing has been invoiced for this customer yet. Onboard them first, or ask finance to invoice this by hand.",
  },
  connected_billing_unavailable: {
    title: "Connected billing is not available here",
    describe: () =>
      "Invoicing a connected self-hosted customer runs on LangWatch Cloud only. Do this from the LangWatch Cloud admin console.",
  },
  activation_code_already_redeemed: {
    title: "Activation code already used",
    describe: (error) => {
      const sameInstall = error.meta.sameInstall;
      if (sameInstall === true) {
        return "This code was already used on this install. Ask LangWatch for a new one.";
      }
      if (sameInstall === false) {
        return "This code was already used on another install. Ask LangWatch for a new one.";
      }
      return "This code was already used. Ask LangWatch for a new one.";
    },
  },
  activation_code_expired: {
    title: "Activation code expired",
    describe: () => "This activation code has expired. Ask LangWatch for a new one.",
  },
  activation_code_malformed: {
    title: "Not an activation code",
    describe: () => "An activation code is LW followed by sixteen characters.",
  },
  activation_code_not_found: {
    title: "Activation code not recognised",
    describe: () =>
      "This activation code is not one we issued. Check it with whoever sent it to you.",
  },
  activation_rate_limited: {
    title: "Too many activation attempts",
    describe: () => "Too many activation attempts. Try again shortly.",
  },
  upgrade_diagnostics_license_required: {
    title: "A LangWatch licence is needed to send diagnostics",
    describe: () =>
      "Download the diagnostics from the step page and send them to support@langwatch.ai instead.",
  },
  upgrade_diagnostics_rate_limited: {
    title: "Too many diagnostics sent today",
    describe: () =>
      "This install has sent its diagnostics allowance for today. Try again tomorrow.",
  },
  upgrade_diagnostics_not_found: {
    title: "Diagnostics report not found",
    describe: () => "This diagnostics report no longer exists. Reports are kept for 30 days.",
  },
  self_hosted_instance_not_found: {
    title: "Install not found",
    describe: () => "We have not heard from a self-hosted install with that id.",
  },
  connect_license_token_malformed: {
    title: "This license could not be read as a hosted-services credential",
    describe: () => "Paste the license again from the email LangWatch sent, then try again.",
  },
  sso_domain_not_eligible: {
    title: "That domain can't be used for single sign-on",
    describe: () =>
      "Use a domain your company owns, like the one in your work email addresses. Shared mail providers and domain endings can't be claimed by one company.",
  },
  sso_domain_claim_throttled: {
    title: "You've claimed a lot of domains just now",
    describe: (error) => {
      const seconds = num(error, "retryAfterSeconds", 0);
      const unaffected = "The domains you've already claimed are unaffected.";
      if (seconds <= 0) return `Try that again shortly. ${unaffected}`;
      const minutes = Math.ceil(seconds / 60);
      return `Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}. ${unaffected}`;
    },
  },
  langwatch_cloud_only: {
    title: "Only on LangWatch Cloud",
    describe: () =>
      "This is answered by LangWatch Cloud only. This installation does not receive it.",
  },
} satisfies Record<AppErrorCode | GoErrorCode | NodeErrorCode, ErrorPresentation>;

/**
 * Wire identifiers translated into the words the evaluator UI puts on screen.
 *
 * `meta.field` arrives as `candidate_a_id`; the customer is looking at a
 * column labelled "Variant A". An unmapped field means we have no idea what
 * the customer calls it, so the copy stays generic rather than guessing.
 */
const EVALUATOR_FIELD_LABELS: Record<string, string> = {
  candidate_a_id: "Variant A",
  candidate_b_id: "Variant B",
  input: "the input",
  output: "the output",
  expected_output: "the expected output",
  contexts: "the contexts",
};

/**
 * Schema keys a customer can actually see, mapped to what the screen calls
 * them.
 *
 * Anything not here is a wire identifier — `projectId`, `organizationId`,
 * `checkId` — and naming it in a toast is the same leak as showing a code
 * slug, just via `meta` instead of `message`. The keys that ARE visible still
 * are not labels: quoting `slug` back at someone who is looking at a field
 * marked "URL slug" reads as a different thing entirely, so this translates
 * the same way `EVALUATOR_FIELD_LABELS` does.
 */
const USER_VISIBLE_FIELDS: Record<string, string> = {
  name: "the name",
  slug: "the URL slug",
  email: "the email address",
  description: "the description",
  url: "the URL",
  prompt: "the prompt",
  model: "the model",
  modelOverride: "the model",
  value: "the value",
  label: "the label",
  title: "the title",
  // Fields our own forms own. Leaving these out meant every server rejection
  // on a password change, a team picker or an avatar upload degraded to the
  // anonymous "Some of the values aren't valid." — which is the one sentence
  // that cannot tell the customer where to look.
  currentPassword: "your current password",
  newPassword: "the new password",
  confirmPassword: "the confirmation",
  teamId: "the team",
  limitUsd: "the spending limit",
  imageDataUrl: "the photo",
  // Admin impersonation. The reader is a LangWatch admin, so these are the
  // words that screen uses.
  userIdToImpersonate: "the account to impersonate",
  reason: "the reason",
  resource: "the resource",
};

/**
 * Zod's own sentence for the one issue it names WIRE KEYS in.
 *
 * `unrecognized_keys` is reported with an empty `path`, so `flatten()` files it
 * under `formErrors` rather than against a field — and its message is built
 * from the schema's identifiers, never from the customer's input. Editing a
 * saved automation showed the customer `Unrecognized keys: "action",
 * "triggerKind", "customGraphId"`: three internal command-schema keys, off a
 * form that shows none of them. `USER_VISIBLE_FIELDS` exists to stop exactly
 * that leak on the `fieldErrors` side; nothing was stopping it here.
 *
 * Matched by its opening rather than by dropping `formErrors` wholesale,
 * because the same slot carries prose LangWatch AUTHORED — the governance
 * services put their whole complaint there — and that copy must still render.
 * Both zod majors open the same two words: v3 writes
 * `Unrecognized key(s) in object: 'a', 'b'` and v4 writes
 * `Unrecognized keys: "a", "b"` (singular `key` for one).
 */
const ZOD_KEY_PROSE = /^unrecognized key/i;

/** Joins labels into "a", "a and b", "a, b and c". */
function listLabels(labels: string[]): string {
  if (labels.length === 1) return labels[0]!;
  const rest = [...labels];
  const last = rest.pop();
  return `${rest.join(", ")} and ${last}`;
}

/**
 * What to do about an HTTP 402. The status comes from a provider whose account
 * ran out of credit and also from the AI gateway when an organization budget is
 * spent, so the advice names both. Shared so every surface says the same thing.
 */
export const OUT_OF_CREDIT_ADVICE =
  "Check the provider's billing and your gateway budget, then try again.";

/**
 * Body copy for a node failure that carries the upstream's HTTP status.
 *
 * `meta.upstreamStatus` is attached by Workflow's node-error contract mapper
 * for every node
 * code that can have one, precisely so these entries can use it. A status is
 * the one detail that changes what the customer should do: 401/403 is a key
 * they can fix, 429 is a wait, 5xx is the other service's problem. Naming the
 * number without the vocabulary around it keeps it useful without turning the
 * toast into a stack trace.
 */
function describeUpstreamStatus({
  error,
  whenAbsent,
  whenOther,
  whenRejected = "Check the credentials for that service, then try again.",
}: {
  error: HandledErrorShape;
  /** No status on the error at all — we know nothing more than the code. */
  whenAbsent: string;
  /** A 4xx that isn't about credentials or rate limits. */
  whenOther: string;
  /** 401/403: something we sent was refused. */
  whenRejected?: string;
}): string {
  const status = error.meta.upstreamStatus;
  if (typeof status !== "number") return whenAbsent;
  if (status === 401 || status === 403) return whenRejected;
  if (status === 402) {
    return `Its account has no credit or budget left. ${OUT_OF_CREDIT_ADVICE}`;
  }
  if (status === 429) return "It's rate limiting us. Try again shortly.";
  if (status >= 500) return "It's having trouble. Try again in a moment.";
  return whenOther;
}

/**
 * Fallback headline for a failure that arrives with NO code at all.
 *
 * Only for that scenario. `fault` is a coarse attribution with a server-side
 * default of `customer`, so using it as a headline for an unrecognised code
 * meant a platform failure whose payload predated the field read "Check your
 * input", and a customer's own Python error read "A connected service didn't
 * respond". Confidently wrong beats nothing only if it happens to be right.
 */
const FAULT_TITLES: Record<HandledErrorFault, string> = {
  customer: "Check your input",
  platform: "Something went wrong on our end",
  provider: "A connected service didn't respond",
  presumed_platform: "Something went wrong on our end",
};

/**
 * `dataset_import_stalled` → "Dataset import stalled".
 *
 * What an unrecognised code degrades to. It is a legitimate arrival — a Go
 * service or the other half of a rolling deploy can be ahead of this client —
 * and the code is the only true thing we have about it. Shown rather than
 * hidden because the customer can quote it to support and get a real answer,
 * where "Something went wrong" ends the conversation. Clamped, because the
 * code came off the same wire as everything else here.
 */
function humanizeCode(code: string): string {
  const words = safeProse(code.replace(/_/g, " "));
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface ErrorExplanation {
  title: string;
  /** Empty when there is nothing useful to add beyond the title. */
  description: string;
  /**
   * Whether this copy was written for this specific code, or is the degraded
   * form (the humanised code, or the generic unknown state). Callers use it to
   * decide whose headline wins: registered copy describes the actual failure,
   * so it beats a caller's generic one — and the degraded form does not, since
   * a caller's "Couldn't create project" at least names the action.
   */
  isRegistered: boolean;
}

/**
 * Turns a handled error into the words a customer reads.
 *
 * Never returns a server message. An unrecognised code degrades to the code
 * itself, humanised — specific and quotable to support — rather than to a
 * fault-shaped guess at what went wrong.
 */
export function explainHandledError(error: HandledErrorShape): ErrorExplanation {
  // `hasOwn`, not a bare index: `code` is untrusted, and `"toString"` or
  // `"constructor"` would otherwise resolve to an inherited Object.prototype
  // member — truthy, so it would report itself registered and render a blank
  // headline.
  const presentation = Object.hasOwn(presentations, error.code)
    ? (presentations as Record<string, ErrorPresentation>)[error.code]
    : undefined;

  if (!presentation) {
    // Fault only when the code is missing or is nothing but whitespace — the
    // one case where there is genuinely nothing specific to say.
    const humanized = humanizeCode(error.code);
    return {
      title: humanized || FAULT_TITLES[error.fault] || UNKNOWN_ERROR_PRESENTATION.title,
      // Deliberately empty, even though `meta.message` may well hold a
      // sentence.
      //
      // An unrecognised code is, by definition, the branch least able to vouch
      // for what is in that sentence: this client has no entry for the code, so
      // it does not know which service minted it, whether the prose was
      // authored for a customer, or whether it is a provider body relayed
      // through a hop we cannot see. Rendering it anyway is how an upstream's
      // words — and anything they quote — end up inside LangWatch's own error
      // chrome without a single person having read them.
      //
      // Empty is not a loss. The callers fall back to the server's first
      // remediation tip, which WAS written for this scenario, and failing that to
      // the generic line plus a trace id — the ADR-045 "unknown" path, working
      // exactly as intended. The fix for a code that lands here often is to
      // give it a registry entry, not to recite whatever it arrived with.
      description: "",
      isRegistered: false,
    };
  }

  return {
    title: presentation.titleFor?.(error) ?? presentation.title,
    description: presentation.describe?.(error) ?? "",
    isRegistered: true,
  };
}

/**
 * Explains a handled error that arrived already-serialised on an event payload
 * (a `target_result.domainError`, an evaluator `domainError`) rather than off a
 * transport envelope — the coded counterpart to reading a raw `error` string.
 */
export function explainSerializedError(domainError: SerializedHandledError): ErrorExplanation {
  return explainHandledError(handledShapeFromSerialized(domainError));
}

/**
 * Explains ANY error — handled, authored, or neither.
 *
 * This is the three-way branch, in one place. It was previously inlined in
 * `showErrorToast`, `describeError` and `<HandledErrorAlert>`, and hand-copied
 * at seven more call sites — every one of which reproduced only two of the
 * three branches and so silently threw away prose a procedure had written for
 * the user. A branch that must be repeated is a branch that will be repeated
 * wrong.
 *
 * Prefer `showErrorToast` or `<HandledErrorAlert>` where you can render
 * something; reach for this when you need the title and description apart.
 */
export function explainAnyError(error: unknown): ErrorExplanation {
  const handled = readHandledError(error);
  return handled ? explainHandledError(handled) : explainUnhandledError(error);
}

/**
 * The last two branches, for a caller that has already established there is no
 * handled payload.
 *
 * Split out so `resolveErrorCopy` can reach them without re-parsing the error
 * it just parsed. Passing a handled error here would render the generic
 * unknown state over copy the registry has — use {@link explainAnyError}
 * unless you have the `null` from `readHandledError` in hand.
 */
export function explainUnhandledError(error: unknown): ErrorExplanation {
  const authored = readAuthoredMessageOfUnhandled(error);
  return authored
    ? { ...UNKNOWN_ERROR_PRESENTATION, description: authored }
    : UNKNOWN_ERROR_PRESENTATION;
}

/** Copy for a failure with no handled payload at all. See ADR-045. */
export const UNKNOWN_ERROR_PRESENTATION: ErrorExplanation = {
  title: "Something went wrong",
  description: "We've been notified. Try again in a moment.",
  isRegistered: false,
};
