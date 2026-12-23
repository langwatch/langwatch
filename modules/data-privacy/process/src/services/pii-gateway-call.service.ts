/**
 * A public PII call on PII Redaction 1: refused until an admin accepted the price and until someone
 * pays (ADR-250) or a free allowance covers it (ADR 002); then priced per character, once per key.
 * Specs: specs/ai-gateway/pii-endpoints.feature, specs/strict-from-credits.feature
 */
import {
  type PiiCallInput,
  type PiiDetection,
  type PiiEntity,
  PiiFreeAllowanceUsedError,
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
import {
  PII_REDACTION_MODEL_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
} from "../rules/pii-redaction-model.rules.ts";
import { piiRedactionPriceNanoUsd } from "../rules/pii-redaction-spend.rules.ts";
import type { PiiRedactionModelAcceptanceService } from "./pii-redaction-model-acceptance.service.ts";
import type { PiiRedactionPayerService } from "./pii-redaction-payer.service.ts";
import type { PiiRedactionSpendService } from "./pii-redaction-spend.service.ts";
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
  spend: Pick<PiiRedactionSpendService, "record">;
  /** Whether a free organization's priced call may still run (ADR 002). */
  allowance: Pick<PiiStrictFreeAllowanceService, "capOf">;
  now: () => number;
};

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
  }: {
    organizationId: string;
    priceNanoUsd: number;
    paidOnly: boolean;
  }): Promise<void> {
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

  /** `readText` reads the answer before the charge, so a call it refuses is never charged. */
  async #call<Text>({
    input,
    readText,
  }: {
    input: PiiCallInput;
    readText: (answer: ModelAnswer) => Text;
  }): Promise<AnsweredCall<Text>> {
    const { organizationId, projectId } = input;
    if (!(await this.deps.acceptance.isAccepted({ organizationId }))) {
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
    const paidOnly = input.paidOnly === true;
    const free =
      !paidOnly &&
      (this.deps.selfHosted ||
        (await this.deps.featureFlags.isEnabled(PII_REDACTION_MODEL_FREE_FLAG, {
          kind: "organization",
          organizationId,
        })));
    if (!free) {
      const priceNanoUsd = piiRedactionPriceNanoUsd({ characters: input.text.length, free });
      await this.#refuseUnpaid({ organizationId, priceNanoUsd, paidOnly });
    }

    const startedAt = this.deps.now();
    const answer = await this.#answer({ input, projectId });
    const durationMs = this.deps.now() - startedAt;
    const text = readText(answer);
    const entities = entitiesOf({ findings: answer.findings ?? [], text: input.text });

    const { billed, mayLand } = await this.deps.spend.record({
      organizationId,
      projectId,
      texts: [input.text],
      recordKey: `${RECORD_KEY_PREFIX}${input.requestKey}`,
      callDurationsMs: [durationMs],
      priced: !free,
    });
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
