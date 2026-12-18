import {
  instantEvalSkipped,
  type InstantEvalJudgeApi,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import {
  SIGN_UP_DECISION_GATEWAY_MODEL,
  type SignUpScreeningGatewayKeyState,
} from "@langwatch/organization-contract";

import {
  signUpScreeningGatewayRouteOf,
  signUpScreeningSubjectOf,
  type SignUpScreeningSubject,
} from "../../rules/sign-up-screening-gateway.rules.ts";
import {
  SignUpDecisionModelChannel,
  type SignUpDecisionModelRequest,
} from "../sign-up-decision-model.channel.ts";

/** Labels the sign-ups' classify call; their limits and budget live on the gateway key. */
export const SIGN_UP_SCREENING_RATE_KEY = "platform:signup.screening";
/** Labels the companies' call, apart from the sign-ups'. */
export const SIGN_UP_COMPANY_SCREENING_RATE_KEY = "platform:signup.company_screening";

/** How long the Ops checkup waits on the gateway for one key. */
const KEY_CHECK_TIMEOUT_MS = 5_000;

/** Where the gateway is and the two keys organization holds; an unset key turns its subject off. */
export type SignUpScreeningGateway = Readonly<{
  baseUrl: string;
  signUpKey: string | undefined;
  companyKey: string | undefined;
}>;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Asks instant-eval-judge, bound rather than a peer (§5), with a decision model that points at
 * our own AI gateway's Decisions route on the screening key, on the OpenAI Decisions wire
 * (ADR-223 v22). The gateway meters the call; there is no fallback to LangWatch's own key.
 */
export class HttpSignUpDecisionModelChannel extends SignUpDecisionModelChannel {
  static create({
    judge,
    gateway,
    fetch = globalThis.fetch,
  }: {
    judge: Pick<InstantEvalJudgeApi, "classify">;
    gateway: SignUpScreeningGateway;
    /** A suite's stand-in for the network; the global fetch otherwise. */
    fetch?: Fetch;
  }): HttpSignUpDecisionModelChannel {
    return new HttpSignUpDecisionModelChannel(judge, gateway, fetch);
  }

  private constructor(
    private readonly judge: Pick<InstantEvalJudgeApi, "classify">,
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
    const subject = signUpScreeningSubjectOf({ door });
    const apiKey = this.keyOf(subject);
    if (!apiKey) return instantEvalSkipped("classifier_not_configured");
    return this.judge.classify({
      projectId:
        subject === "companies" ? SIGN_UP_COMPANY_SCREENING_RATE_KEY : SIGN_UP_SCREENING_RATE_KEY,
      text,
      questions: [question],
      signal,
      decisionModel: {
        model: SIGN_UP_DECISION_GATEWAY_MODEL,
        wire: "openai_decisions",
        providerModel: SIGN_UP_DECISION_GATEWAY_MODEL,
        endpoint: signUpScreeningGatewayRouteOf({
          baseUrl: this.gateway.baseUrl,
          route: "/decisions",
        }),
        apiKey,
        meteredBy: "gateway",
        gatewayTrace,
      },
    });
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
