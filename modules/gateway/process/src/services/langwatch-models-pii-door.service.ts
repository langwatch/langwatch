/**
 * The LangWatch models door's PII operations: one call on data-privacy, at most one model batch,
 * paid-only when the Playground asks (ADR-276). Spec: specs/ai-gateway/pii-endpoints.feature.
 */
import type { DataPrivacyApi, PiiCallInput } from "@langwatch/data-privacy-contract";
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { z } from "zod";

import {
  type LangwatchModelsDoorAnswer,
  refusal,
  usageWireOf,
} from "../rules/langwatch-models-door-refusals.rules.ts";

/** One PII call is one model call, at most the product's batch (the model was sized for it). */
const piiTooLongSchema = z.object({
  text: z.string().min(PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS + 1),
});

const piiSchema = z.object({
  text: z.string().min(1),
  entities: z.array(z.string().min(1)).optional(),
});

type PiiDoorCollaborators = Readonly<{ pii: Pick<DataPrivacyApi, "detectPii" | "redactPii"> }>;

export class LangwatchModelsPiiDoorService {
  static create(collaborators: PiiDoorCollaborators): LangwatchModelsPiiDoorService {
    return new LangwatchModelsPiiDoorService(collaborators);
  }

  private constructor(private readonly collaborators: PiiDoorCollaborators) {}

  /** A refused payload answers 413 or 400 before data-privacy is asked. */
  async answer({
    operation,
    organizationId,
    projectId,
    requestKey,
    payload,
    paidOnly,
  }: {
    operation: "pii-detect" | "pii-redact";
    organizationId: string;
    projectId: string;
    requestKey: string;
    payload: unknown;
    paidOnly: boolean;
  }): Promise<LangwatchModelsDoorAnswer> {
    if (piiTooLongSchema.validate(payload)) {
      const limit = PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS.toLocaleString("en-GB");
      return refusal(413, "payload_too_large", `a PII call takes at most ${limit} characters`);
    }
    const parsed = piiSchema.safeParse(payload);
    if (!parsed.success) return refusal(400, "invalid_request", "a PII call needs a text");
    const input: PiiCallInput = {
      organizationId,
      projectId,
      requestKey,
      text: parsed.data.text,
      ...(parsed.data.entities ? { entities: parsed.data.entities } : {}),
      ...(paidOnly ? { paidOnly } : {}),
    };
    const headers = { "x-langwatch-route": "pii" };
    if (operation === "pii-detect") {
      const found = await this.collaborators.pii.detectPii(input);
      return {
        status: 200,
        headers,
        body: { entities: found.entities, usage: usageWireOf(found.usage) },
      };
    }
    const redacted = await this.collaborators.pii.redactPii(input);
    return {
      status: 200,
      headers,
      body: {
        text: redacted.text,
        entities: redacted.entities,
        usage: usageWireOf(redacted.usage),
      },
    };
  }
}
