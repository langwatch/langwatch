import {
  getModelsForProvider,
  isPickableCatalogModel,
  type ModelProvider,
  type ModelProviderUncheckedReason,
} from "@langwatch/model-provider-contract";

/**
 * Probe outcomes a ping must not run after: the runtime falls back to the host key for a row that
 * carries none, so a generation would pass on a credential this row does not hold.
 */
export const UNPINGABLE_CREDENTIALS: readonly ModelProviderUncheckedReason[] = [
  "no_credential",
  "credential_masked",
];

/** How many models a ping tries while the provider answers that a model no longer exists. */
export const PING_MODEL_ATTEMPTS = 4;

/** A 404 names a model the provider retired, not a credential it refused. */
export function isRetiredModelReply({ status }: { status: number | undefined }): boolean {
  return status === 404;
}

type PingRefusal = "credit" | "usage_limit" | "auth" | "other";

function bareModelId(id: string): string {
  return id.split("/").slice(1).join("/");
}

/**
 * The models a ping may run on this row, cheapest text-only catalogue chat model first, then the
 * row's own. A model that answers in audio or images returns no text to a one-token generation.
 * Empty when neither names one. Spec: specs/model-providers/credential-validation.feature
 */
export function findPingModels(row: Pick<ModelProvider, "provider" | "customModels">): string[] {
  const prefix = `${row.provider}/`;
  const named = row.customModels.map(({ id }) =>
    id.startsWith(prefix) ? id.slice(prefix.length) : id,
  );
  const chatModels = getModelsForProvider(row.provider).filter((model) => model.mode === "chat");
  const answersInMedia = new Set(
    chatModels
      .filter((model) => model.supportsAudioOutput || model.supportsImageOutput)
      .map((model) => bareModelId(model.id)),
  );
  const catalogued = chatModels
    .filter(
      (model) => !answersInMedia.has(bareModelId(model.id)) && isPickableCatalogModel(model.id),
    )
    .filter((model) => named.length === 0 || named.includes(bareModelId(model.id)))
    .toSorted(
      (a, b) =>
        (a.pricing.inputCostPerToken ?? Number.POSITIVE_INFINITY) -
        (b.pricing.inputCostPerToken ?? Number.POSITIVE_INFINITY),
    );
  const matched = new Set(catalogued.map((model) => bareModelId(model.id)));

  return [
    ...catalogued.map((model) => bareModelId(model.id)),
    ...new Set(named.filter((id) => !matched.has(id) && !answersInMedia.has(id))),
  ];
}

/** The words a provider refused a generation with, classified. */
export function classifyPingRefusal({
  status,
  body,
}: {
  status: number | undefined;
  body: string;
}): PingRefusal {
  const text = body.toLowerCase();
  if (
    /insufficient_quota|no credits remaining|billing|exceeded your current quota|payment required/.test(
      text,
    )
  ) {
    return "credit";
  }
  if (/usage_limit_reached|usage limit|plan limit|quota exceeded/.test(text)) {
    return "usage_limit";
  }
  if (status === 401 || status === 403 || /invalid[_ ]api[_ ]key|unauthorized/.test(text)) {
    return "auth";
  }
  return "other";
}

/** What a failed generation said, read off whatever the AI SDK threw. */
export function readPingFailure(error: unknown): {
  status: number | undefined;
  message: string;
  responseBody: string;
  thrownAs: string;
} {
  const status =
    error instanceof Error && "statusCode" in error && typeof error.statusCode === "number"
      ? error.statusCode
      : undefined;
  const responseBody =
    error instanceof Error && "responseBody" in error && typeof error.responseBody === "string"
      ? error.responseBody
      : "";
  let message = "";
  if (error instanceof Error) message = error.message;
  else if (typeof error === "string") message = error;
  const thrownAs = error instanceof Error && error.name ? error.name : typeof error;
  return { status, message, responseBody, thrownAs };
}

/** The gateway's address normalised to /v1, the root its Responses endpoint hangs off. */
export function ensureGatewayV1BaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}
