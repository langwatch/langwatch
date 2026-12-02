/**
 * The public redact API (`POST /api/v1/pii/redact`): strings through the PII redaction model,
 * numbered placeholders back, billed as trace redaction is (ADR-201). It never answers from
 * Presidio or DLP, and it stores nothing: no text, finding or mapping outlives the request.
 * Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import { randomUUID } from "node:crypto";

import {
  PII_REDACT_MAX_CHARACTERS,
  PII_REDACT_MAX_ITEMS,
  type PiiRedactEntity,
  type PiiRedactInput,
  PiiRedactInvalidTextError,
  type PiiRedactOutput,
  PiiRedactRequestTooLargeError,
  PiiRedactUnplaceableAnswerError,
  PiiRedactionModelNotAvailableError,
  PiiRedactionModelUnavailableError,
  PiiRedactionPaidPlanRequiredError,
} from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";

import { placeFindings, type PlacedFinding } from "../rules/pii-finding-placement.rules.ts";
import { numberPlaceholders } from "../rules/pii-placeholder.rules.ts";
import {
  batchesOf,
  hasLoneSurrogate,
  type PiiRedactPiece,
  piecesOf,
} from "../rules/pii-redact-batches.rules.ts";
import {
  messagesWithRedacted,
  type PiiRedactSlot,
  slotsOfMessages,
} from "../rules/pii-redact-messages.rules.ts";
import { batchCharactersOf, failureName } from "../rules/pii-redaction-model.rules.ts";
import { mappingIdFor } from "../rules/pii-typed-placeholder.rules.ts";
import type {
  PiiRedactionModelRoutingService,
  RedactApiRouting,
} from "./pii-redaction-model-routing.service.ts";
import type { PiiRedactionSpendService } from "./pii-redaction-spend.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-redact");

/**
 * Model calls one request runs at once: enough that a request at the character limit sends all
 * its batches in parallel.
 */
const CONCURRENT_CALLS = 16;

/** Counts and ids only: never a text, a value or an error message. */
type RedactLogger = {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
};

type PiiRedactDependencies = {
  model: Pick<PresidioRedactionService, "detections">;
  routing: Pick<PiiRedactionModelRoutingService, "redactApiRoutingOf">;
  spend: Pick<PiiRedactionSpendService, "record">;
  log: RedactLogger;
};

export class PiiRedactService {
  static create(
    input: Omit<PiiRedactDependencies, "log"> & { log?: RedactLogger },
  ): PiiRedactService {
    return new PiiRedactService({ ...input, log: input.log ?? logger });
  }

  private constructor(private readonly deps: PiiRedactDependencies) {}

  async redact(input: PiiRedactInput & { projectId: string }): Promise<PiiRedactOutput> {
    const items = input.texts?.length ?? input.messages?.length ?? 0;
    if (items > PII_REDACT_MAX_ITEMS) {
      throw new PiiRedactRequestTooLargeError({ kind: "items", limit: PII_REDACT_MAX_ITEMS });
    }
    const slots: PiiRedactSlot[] = input.messages
      ? slotsOfMessages(input.messages)
      : (input.texts ?? []).map((text, index) => ({ index, text }));
    const texts = slots.map((slot) => slot.text);
    if (batchCharactersOf(texts) > PII_REDACT_MAX_CHARACTERS) {
      throw new PiiRedactRequestTooLargeError({
        kind: "characters",
        limit: PII_REDACT_MAX_CHARACTERS,
      });
    }
    if (texts.some(hasLoneSurrogate)) throw new PiiRedactInvalidTextError();

    const routing = await this.#routingOf(input.projectId);
    if (routing.kind === "not_subscribed") throw new PiiRedactionPaidPlanRequiredError();
    if (routing.kind !== "model") throw new PiiRedactionModelNotAvailableError(routing.kind);

    const pieces = piecesOf({ texts });
    const { findings, callDurationsMs } = await this.#detect({
      texts,
      pieces,
      projectId: input.projectId,
      piiRedactionLevel: input.level === "essential" ? "ESSENTIAL" : "STRICT",
      organizationId: routing.organizationId,
    });
    const numbered = numberPlaceholders({ texts, findings, mapping: input.mapping });

    if (pieces.length > 0) {
      await this.deps.spend.record({
        organizationId: routing.organizationId,
        projectId: input.projectId,
        texts: pieces.map((piece) => piece.text),
        // Every request is its own call: two equal requests are two charges.
        recordKey: `pii-redact-api:${randomUUID()}`,
        callDurationsMs,
        priced: routing.priced,
      });
    }
    this.deps.log.info(
      {
        organizationId: routing.organizationId,
        projectId: input.projectId,
        texts: texts.length,
        characters: batchCharactersOf(texts),
        calls: callDurationsMs.length,
        entities: numbered.entities.length,
      },
      "PII redact API call",
    );

    const entities: PiiRedactEntity[] = numbered.entities.map((entity) => {
      const slot = slots[entity.index];
      return {
        ...entity,
        index: slot?.index ?? entity.index,
        ...(slot?.path === void 0 ? {} : { path: slot.path }),
      };
    });
    return {
      ...(input.messages
        ? { messages: messagesWithRedacted({ messages: input.messages, redacted: numbered.texts }) }
        : { texts: numbered.texts }),
      mapping: numbered.mapping,
      mappingId: mappingIdFor({ sent: input.mappingId }),
      entities,
    };
  }

  /** The routing, or unavailable when it cannot be read: never another detector in its place. */
  async #routingOf(projectId: string): Promise<RedactApiRouting> {
    try {
      return await this.deps.routing.redactApiRoutingOf({ projectId });
    } catch (error) {
      this.deps.log.warn(
        { projectId, outcome: "routing_error", errorName: failureName(error) },
        "PII redact API call failed",
      );
      throw new PiiRedactionModelUnavailableError();
    }
  }

  /** Every piece through the model, its findings placed back on the string it came from. */
  async #detect({
    texts,
    pieces,
    projectId,
    piiRedactionLevel,
    organizationId,
  }: {
    texts: readonly string[];
    pieces: readonly PiiRedactPiece[];
    projectId: string;
    piiRedactionLevel: "ESSENTIAL" | "STRICT";
    organizationId: string;
  }): Promise<{ findings: PlacedFinding[][]; callDurationsMs: number[] }> {
    const findings: PlacedFinding[][] = texts.map(() => []);
    const callDurationsMs: number[] = [];
    const queue = batchesOf({ pieces });
    const runOne = async (batch: PiiRedactPiece[]) => {
      const startedAt = performance.now();
      let answers: { findings: unknown; masked: unknown }[];
      try {
        answers = await this.deps.model.detections({
          texts: batch.map((piece) => piece.text),
          piiRedactionLevel,
          projectId,
        });
      } catch (error) {
        this.deps.log.warn(
          { organizationId, projectId, outcome: "error", errorName: failureName(error) },
          "PII redact API call failed",
        );
        throw new PiiRedactionModelUnavailableError();
      }
      callDurationsMs.push(Math.round(performance.now() - startedAt));
      batch.forEach((piece, i) => {
        const answer = answers[i];
        const placed = placeFindings({
          text: piece.text,
          findings: answer?.findings,
          masked: answer?.masked,
        });
        if (placed === "unplaceable") {
          this.deps.log.warn(
            { organizationId, projectId, outcome: "unplaceable" },
            "PII redact API call failed",
          );
          throw new PiiRedactUnplaceableAnswerError();
        }
        findings[piece.slot]?.push(
          ...placed.map((finding) => ({
            ...finding,
            start: finding.start + piece.offset,
            end: finding.end + piece.offset,
          })),
        );
      });
    };
    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const batch = queue[next++];
        if (batch) await runOne(batch);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENT_CALLS, queue.length) }, () => worker()),
    );
    return { findings, callDurationsMs };
  }
}
