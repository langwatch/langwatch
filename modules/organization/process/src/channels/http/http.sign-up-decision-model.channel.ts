import {
  instantEvalSkipped,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import {
  SIGN_UP_DECISION_GATEWAY_MODEL,
  SIGN_UP_DECISION_OPTION_NAMES,
  signUpDecisionMessagesBodyOf,
  signUpDecisionRefuseProbabilityOf,
  type SignUpDecisionPrompt,
  type SignUpScreeningGatewayKeyState,
} from "@langwatch/organization-contract";

import {
  isGatewayBudgetRefusal,
  signUpGatewayFailureOf,
  signUpVerdictOf,
} from "../../rules/sign-up-decision-model.rules.ts";
import {
  signUpScreeningGatewayRouteOf,
  signUpScreeningSubjectOf,
  type SignUpScreeningSubject,
} from "../../rules/sign-up-screening-gateway.rules.ts";
import {
  SignUpDecisionModelChannel,
  type SignUpDecisionModelRequest,
} from "../sign-up-decision-model.channel.ts";

/** How long the Ops checkup waits on the gateway for one key. */
const KEY_CHECK_TIMEOUT_MS = 5_000;
/** The Messages API version the gateway's `/v1/messages` is spoken in. */
const ANTHROPIC_VERSION = "2023-06-01";

/** Where the gateway is and the two keys organization holds; an unset key turns its subject off. */
export type SignUpScreeningGateway = Readonly<{
  baseUrl: string;
  signUpKey: string | undefined;
  companyKey: string | undefined;
}>;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Asks Claude Haiku on AWS Bedrock in the EU through our own AI gateway's `/v1/messages`, on the
 * screening key, with a forced `answer` tool (ADR-223 v23). The gateway meters the call, sent
 * once; there is no fallback to another key or model.
 */
export class HttpSignUpDecisionModelChannel extends SignUpDecisionModelChannel {
  static create({
    gateway,
    fetch = globalThis.fetch,
  }: {
    gateway: SignUpScreeningGateway;
    /** A suite's stand-in for the network; the global fetch otherwise. */
    fetch?: Fetch;
  }): HttpSignUpDecisionModelChannel {
    return new HttpSignUpDecisionModelChannel(gateway, fetch);
  }

  private constructor(
    private readonly gateway: SignUpScreeningGateway,
    private readonly fetch: Fetch,
  ) {
    super();
  }

  async ask({
    door,
    text,
    question,
    signal,
    gatewayTrace,
  }: SignUpDecisionModelRequest): Promise<InstantEvalJudgement> {
    const apiKey = this.keyOf(signUpScreeningSubjectOf({ door }));
    if (!apiKey) return instantEvalSkipped("classifier_not_configured");
    const prompt: SignUpDecisionPrompt = {
      instructions: question.instructions,
      options: question.options.flatMap(({ name, description }) => {
        const known = SIGN_UP_DECISION_OPTION_NAMES.find((option) => option === name);
        return known ? [{ name: known, description }] : [];
      }),
    };
    let response: Response;
    try {
      response = await this.fetch(
        signUpScreeningGatewayRouteOf({ baseUrl: this.gateway.baseUrl, route: "/messages" }),
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "anthropic-version": ANTHROPIC_VERSION,
            "content-type": "application/json",
            traceparent: gatewayTrace.traceparent,
            "x-langwatch-metadata": JSON.stringify(gatewayTrace.metadata),
          },
          body: JSON.stringify(
            signUpDecisionMessagesBodyOf({ model: SIGN_UP_DECISION_GATEWAY_MODEL, prompt, text }),
          ),
          signal,
        },
      );
    } catch (failure) {
      if (signal.aborted) throw failure;
      return instantEvalSkipped("classifier_provider_unavailable");
    }
    const answer: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const isBudgetExceeded = response.status === 402 && isGatewayBudgetRefusal(answer);
      return instantEvalSkipped(signUpGatewayFailureOf({ status: response.status, isBudgetExceeded }));
    }
    const refuseProbability = signUpDecisionRefuseProbabilityOf({ body: answer });
    if (refuseProbability === undefined) return instantEvalSkipped("classifier_failed");
    return {
      verdicts: [signUpVerdictOf({ questionId: question.id, refuseProbability })],
      inputTokens: tokensOf({ answer, field: "input_tokens" }),
      outputTokens: tokensOf({ answer, field: "output_tokens" }),
      isTextTruncated: false,
    };
  }

  hasKeyFor(subject: SignUpScreeningSubject): boolean {
    return this.keyOf(subject) !== undefined;
  }

  /** The key's model list: refused, missing the screening alias, or listing it. */
  async checkKey(subject: SignUpScreeningSubject): Promise<SignUpScreeningGatewayKeyState> {
    const apiKey = this.keyOf(subject);
    if (!apiKey) return "not_set";
    try {
      const response = await this.fetch(
        signUpScreeningGatewayRouteOf({ baseUrl: this.gateway.baseUrl, route: "/models" }),
        {
          method: "GET",
          headers: { authorization: `Bearer ${apiKey}` },
          redirect: "error",
          signal: AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS),
        },
      );
      if (response.status === 401 || response.status === 403) return "invalid";
      if (!response.ok) return "unreachable";
      return listsScreeningModel(await response.json()) ? "valid" : "no_model";
    } catch {
      return "unreachable";
    }
  }

  private keyOf(subject: SignUpScreeningSubject): string | undefined {
    const key = subject === "companies" ? this.gateway.companyKey : this.gateway.signUpKey;
    return key?.trim() ? key : undefined;
  }
}

/** A token count the answer's usage reports, or zero. */
function tokensOf({
  answer,
  field,
}: {
  answer: unknown;
  field: "input_tokens" | "output_tokens";
}): number {
  if (typeof answer !== "object" || answer === null || !("usage" in answer)) return 0;
  const { usage } = answer;
  if (typeof usage !== "object" || usage === null || !(field in usage)) return 0;
  const count: unknown = Reflect.get(usage, field);
  return typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : 0;
}

function listsScreeningModel(body: unknown): boolean {
  if (typeof body !== "object" || body === null || !("data" in body)) return false;
  const { data } = body;
  return (
    Array.isArray(data) &&
    data.some(
      (model: unknown) =>
        typeof model === "object" &&
        model !== null &&
        "id" in model &&
        model.id === SIGN_UP_DECISION_GATEWAY_MODEL,
    )
  );
}
