/**
 * A public PII call on PII Redaction 1: refused until an admin accepted the price and until someone
 * pays (ADR-250) or a free allowance covers it (ADR 002); then priced per character, once per key.
 * Specs: specs/ai-gateway/pii-endpoints.feature, specs/strict-from-credits.feature
 */
import {
  type PiiCallInput,
  type PiiCheckRefusal,
  type PiiDetection,
  type PiiEntity,
  PiiFreeAllowanceUsedError,
  PiiChecksNotPaidError,
  PiiCreditsRequiredError,
  PiiModelUnansweredError,
  piiEntitySchema,
  PiiPriceNotAcceptedError,
  type PiiRedaction,
} from "@langwatch/data-privacy-contract";
import { LangevalsPiiDetectionError } from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { z } from "zod";

import { presidioFindingsSchema } from "../rules/pii-analysis.rules.ts";
import { PII_REDACTION_MODEL_FLAG } from "../rules/pii-redaction-model.rules.ts";
import { usageSizesOf } from "../rules/pii-redaction-outcome.rules.ts";
import { piiRedactionPriceNanoUsd } from "../rules/pii-redaction-spend.rules.ts";
import type { PiiCheckCover, PiiCheckPayerService } from "./pii-check-payer.service.ts";
import type { PiiRedactionModelAcceptanceService } from "./pii-redaction-model-acceptance.service.ts";
import type { PiiRedactionOutcomeTallyService } from "./pii-redaction-outcome-tally.service.ts";
import type { PiiRedactionPayerService } from "./pii-redaction-payer.service.ts";
import type {
  PiiRedactionAnsweredCall,
  PiiRedactionSpendService,
} from "./pii-redaction-spend.service.ts";
import type { PiiStrictFreeAllowanceService } from "./pii-strict-free-allowance.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

const NANO_USD_PER_USD = 1_000_000_000;

/** Keeps a gateway call's request id apart from any ingested record's. */
const RECORD_KEY_PREFIX = "gateway-pii:";

type PiiGatewayCallDependencies = {
  model: Pick<PresidioRedactionService, "answer">;
  acceptance: Pick<PiiRedactionModelAcceptanceService, "isAccepted">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  /** Self-hosted, the model comes with the Enterprise licence and is never priced. */
  selfHosted: boolean;
  /** Who pays for a priced call once credits are released (ADR-250); the traces routing's too. */
  payers: Pick<PiiRedactionPayerService, "paymentOf">;
  /** Who stands behind the call on Cloud, asked before anything runs. */
  checkPayers: Pick<PiiCheckPayerService, "coverOf">;
  /** The per-day usage tally staff read. */
  outcomes: Pick<PiiRedactionOutcomeTallyService, "record">;
  spend: Pick<PiiRedactionSpendService, "record" | "countUnusedAnswer">;
  /** Whether a free organization's priced call may still run (ADR 002). */
  allowance: Pick<PiiStrictFreeAllowanceService, "capOf">;
  now: () => number;
};

type Payer = Readonly<{ organizationId: string; paidOnly: boolean }>;
type AnsweredCall<Text> = { entities: PiiEntity[]; text: Text; usage: PiiDetection["usage"] };
type ModelAnswer = { findings: unknown; anonymized: unknown };

const piiEntitiesSchema = z.array(piiEntitySchema);

/** The model's findings as entities inside `text`, or no answer when they break the shape. */
function entitiesOf({ findings, text }: { findings: unknown; text: string }): PiiEntity[] {
  const parsed = presidioFindingsSchema.safeParse(findings);
  if (!parsed.success)
    throw new PiiModelUnansweredError("The PII model answered unreadable findings.");
  const entities = parsed.data.map(({ entity_type, start, end, score }) => ({
    type: entity_type,
    start,
    end,
    score,
  }));
  const outside = entities.some(({ start, end }) => start > end || end > text.length);
  if (!piiEntitiesSchema.validate(entities) || outside) {
    throw new PiiModelUnansweredError("The PII model answered unreadable findings.");
  }
  return entities;
}

/** A model failure or timeout, which the caller may retry; anything else is not the model's. */
function isModelFailure(error: unknown): boolean {
  if (error instanceof LangevalsPiiDetectionError) return true;
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

/** A detect's findings list: an empty list is a clean text, none is no answer. */
function getFindings(answer: ModelAnswer): unknown {
  if (answer.findings === undefined || answer.findings === null)
    throw new PiiModelUnansweredError();
  return answer.findings;
}

/** A redact's answer: the model's redacted text, or a failure before anything is charged. */
function redactedTextOf(answer: ModelAnswer): string {
  if (typeof answer.anonymized !== "string") throw new PiiModelUnansweredError();
  return answer.anonymized;
}

export class PiiGatewayCallService {
  static create(input: PiiGatewayCallDependencies): PiiGatewayCallService {
    return new PiiGatewayCallService(input);
  }

  private constructor(private readonly deps: PiiGatewayCallDependencies) {}

  async detect(input: PiiCallInput): Promise<PiiDetection> {
    const { entities, usage } = await this.#call({ input, readText: getFindings });
    return { entities, usage };
  }

  async redact(input: PiiCallInput): Promise<PiiRedaction> {
    const { entities, text, usage } = await this.#call({ input, readText: redactedTextOf });
    return { text, entities, usage };
  }

  /** The model's answer; a failure or timeout is a handled refusal, its details never echoed. */
  async #answer({ input, projectId }: { input: PiiCallInput; projectId: string }) {
    try {
      return await this.deps.model.answer({
        text: input.text,
        piiRedactionLevel: "STRICT",
        entities: input.entities,
        projectId,
      });
    } catch (error) {
      if (!isModelFailure(error)) throw error;
      this.#tally({ input, outcome: "error" });
      throw new PiiModelUnansweredError("The PII model failed on this call; retry it.");
    }
  }

  /**
   * Credits first (ADR-250): nobody paying refuses with pii_credits_required (402) unless a free
   * organization has allowance left (ADR 002), never on a paid-only call (ADR-276). A failed read,
   * or a bill named only on an unreadable balance, retries (ADR-250 d. 8). Off, the allowance caps.
   */
  async #refuseUnpaid({
    organizationId,
    priceNanoUsd,
    paidOnly,
  }: Payer & { priceNanoUsd: number }): Promise<void> {
    const payment = await this.deps.payers
      .paymentOf({ organizationId, paidOnly })
      .catch(() => null);
    if (payment?.kind === "paid" && !payment.balanceUnread) return;
    if (payment?.kind === "not_released" || payment?.payer === "none") {
      if (paidOnly) throw new PiiCreditsRequiredError();
      const cap = await this.deps.allowance.capOf({ organizationId, priceNanoUsd });
      if (payment.kind === "not_released") {
        if (cap === "allowance_used") throw new PiiFreeAllowanceUsedError();
        return;
      }
      if (cap === "allowance_left") return;
      throw new PiiCreditsRequiredError();
    }
    throw new PiiModelUnansweredError(
      "Who pays for this PII call could not be confirmed; nothing was charged, retry it.",
    );
  }

  /**
   * Self-hosted has no payer to look for; on Cloud the payer rules say who pays for the call. A
   * paid-only call (ADR-276) names its payer itself, so neither LangWatch nor the rules stand in.
   */
  async #coverOf({ organizationId, paidOnly }: Payer): Promise<PiiCheckCover> {
    if (this.deps.selfHosted) {
      return paidOnly
        ? { kind: "organization", checksPriceAccepted: false }
        : { kind: "langwatch", exempt: false };
    }
    return this.deps.checkPayers.coverOf({ organizationId, use: "gateway", paidOnly });
  }

  /**
   * Refuses a call no payer stands behind, counted by its reason. One whose released credits ran
   * out is told to buy more; every other, a payer that cannot be read included, answers what a
   * refused evaluator says.
   */
  async #refuseUncovered({
    input,
    reason,
  }: {
    input: PiiCallInput;
    reason: PiiCheckRefusal;
  }): Promise<never> {
    this.#tally({ input, outcome: reason });
    if (reason === "not_chargeable") {
      const { organizationId } = input;
      const payment = await this.deps.payers.paymentOf({ organizationId }).catch(() => null);
      const creditsRanOut =
        payment !== null && payment.kind !== "not_released" && payment.payer === "none";
      if (creditsRanOut) throw new PiiCreditsRequiredError();
    }
    throw new PiiChecksNotPaidError({ reason });
  }

  /** The answer's text and entities. One that cannot be read is an error, never charged. */
  #readAnswer<Text>({
    input,
    call,
    answer,
    readText,
  }: {
    input: PiiCallInput;
    call: PiiRedactionAnsweredCall;
    answer: ModelAnswer;
    readText: (answer: ModelAnswer) => Text;
  }): { text: Text; entities: PiiEntity[] } {
    try {
      const text = readText(answer);
      return { text, entities: entitiesOf({ findings: answer.findings ?? [], text: input.text }) };
    } catch (error) {
      this.#tally({ input, outcome: "error" });
      this.deps.spend.countUnusedAnswer(call);
      throw error;
    }
  }

  /** Counts one call for staff to read per day (counts only), a refused one by its reason. */
  #tally({ input, outcome }: { input: PiiCallInput; outcome: string }): void {
    const line = { texts: 1, characters: input.text.length };
    this.deps.outcomes.record({
      organizationId: input.organizationId,
      outcome,
      use: "gateway",
      sizes: usageSizesOf({ line, outcome }),
    });
  }

  /** `readText` reads the answer before the charge, so a call it refuses is never charged. */
  async #call<Text>({
    input,
    readText,
  }: {
    input: PiiCallInput;
    readText: (answer: ModelAnswer) => Text;
  }): Promise<AnsweredCall<Text>> {
    const { organizationId, projectId } = input;
    const paidOnly = input.paidOnly === true;
    const cover = await this.#coverOf({ organizationId, paidOnly });
    if (cover.kind === "traces_only" || cover.kind === "unpaid") {
      const reason = cover.kind === "unpaid" ? cover.reason : "price_not_accepted";
      return this.#refuseUncovered({ input, reason });
    }
    const free = cover.kind === "langwatch";
    // An operator's exemption asks for no price: accepting one would end what LangWatch pays.
    const needsNoAsking = cover.kind === "langwatch" ? cover.exempt : cover.checksPriceAccepted;
    if (!needsNoAsking && !(await this.deps.acceptance.isAccepted({ organizationId }))) {
      throw new PiiPriceNotAcceptedError();
    }
    const switchedOn = await this.deps.featureFlags.isEnabled(PII_REDACTION_MODEL_FLAG, {
      kind: "project",
      projectId,
      organizationId,
    });
    if (!switchedOn) {
      throw new PiiModelUnansweredError("The PII model is off for this organization.");
    }
    if (!free) {
      const priceNanoUsd = piiRedactionPriceNanoUsd({ characters: input.text.length, free });
      await this.#refuseUnpaid({ organizationId, priceNanoUsd, paidOnly });
    }

    const startedAt = this.deps.now();
    const answer = await this.#answer({ input, projectId });
    const durationMs = this.deps.now() - startedAt;
    const call = {
      organizationId,
      projectId,
      texts: [input.text],
      recordKey: `${RECORD_KEY_PREFIX}${input.requestKey}`,
      callDurationsMs: [durationMs],
      priced: !free,
      use: "gateway",
    } as const;
    const { text, entities } = this.#readAnswer({ input, call, answer, readText });
    this.#tally({ input, outcome: "ok" });

    const { billed, mayLand } = await this.deps.spend.record(call);
    const characters = input.text.length;
    // A fact refused for good is not charged, so the call answers zero; one that may still land,
    // or did, answers its price.
    const priceNanoUsd = billed || mayLand ? piiRedactionPriceNanoUsd({ characters, free }) : 0;
    return {
      entities,
      text,
      usage: { characters, costUsd: priceNanoUsd / NANO_USD_PER_USD },
    };
  }
}
