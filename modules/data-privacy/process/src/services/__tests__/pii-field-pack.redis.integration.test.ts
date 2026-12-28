/**
 * @vitest-environment node
 * Two processes over one Redis: the second redacts a span with the same listed values from the
 * first one's answers, with no model call. The model is the only stand-in.
 * Spec: modules/data-privacy/specs/pii-model-field-scope.feature
 */
import { PLATFORM_DEFAULT_DATA_PRIVACY } from "@langwatch/data-privacy-contract";
import { createTenantId } from "@langwatch/eventing";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DataPrivacyResolutionFake } from "../../app/__tests__/data-privacy.fixture.ts";
import { RedisPiiPieceAnswerRepository } from "../../repositories/redis/redis.pii-piece-answer.repository.ts";
import { pieceAnswerKeyOf, piiPieceAnswerKey } from "../../rules/pii-piece-answers.rules.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import { DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH } from "../pii-redaction-policy.service.ts";
import { PROJECT_ID, setup } from "./pii-redaction-model.split-setup.fixture.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const RUN = `${Date.now()}`;
const PREFIX = "data-privacy:pii-piece-answer:";

/** Six listed values, unique to this run so no earlier run's answers are found. */
const TURN: Record<string, string> = {
  description: `Card payment ${RUN} at the supermarket`,
  counterparty: "Jan de Vries",
  user_name: `Maria Jansen ${RUN}`,
  city: `Amsterdam ${RUN}`,
  reference: `invoice ${RUN}`,
  note: `paid on time ${RUN}`,
};

function spanOf(spanId: string): OtlpSpan {
  const messages = [{ role: "user", content: JSON.stringify(TURN) }];
  return {
    traceId: `trace-${spanId}`,
    spanId,
    name: "classify",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 0, high: 0 },
    attributes: [
      { key: "gen_ai.input.messages", value: { stringValue: JSON.stringify(messages) } },
    ],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

describe.skipIf(!redisUrl)("listed values' answers over Redis", () => {
  let redis: RedisConnection;

  beforeAll(async () => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    await redis.ping();
  });

  /** Each listed value's Redis key, under its field. */
  const keys = Object.entries(TURN).map(
    ([field, text]) =>
      PREFIX +
      pieceAnswerKeyOf({
        key: piiPieceAnswerKey("test-key-pepper"),
        model: "test-model",
        scope: { projectId: PROJECT_ID, piiRedactionLevel: "STRICT", field },
        text,
      }),
  );

  afterAll(async () => {
    await redis?.del(...keys);
    await redis?.quit();
  });

  /** One process: the model graph over the shared Redis, under a six-field rule. */
  function processOverRedis() {
    const process = setup({
      planted: [{ value: "Maria Jansen", entity: "PERSON", score: 0.9 }],
      pieceAnswers: RedisPiiPieceAnswerRepository.create({ redis }),
    });
    const service = OtlpSpanPiiRedactionService.create({
      transport: process.analysis,
      isLangevalsConfigured: async () => true,
      isProduction: false,
      nativePolicyEnforced: true,
      dataPrivacy: new DataPrivacyResolutionFake({
        ...PLATFORM_DEFAULT_DATA_PRIVACY,
        pii: { ...PLATFORM_DEFAULT_DATA_PRIVACY.pii, level: "strict", fields: Object.keys(TURN) },
      }),
      piiRedactionMaxAttributeLength: DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH,
    });
    const redact = async (spanId: string) => {
      const span = spanOf(spanId);
      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "STRICT",
        tenantId: createTenantId(PROJECT_ID),
      });
      return span.attributes[0]?.value.stringValue;
    };
    return { process, redact };
  }

  /** Waits until the first process's writes are readable, or gives up after two seconds. */
  async function written(): Promise<void> {
    for (let attempt = 0; attempt < 40; attempt++) {
      if ((await redis.exists(...keys)) === keys.length) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** @scenario "A listed value's answer is shared across processes through Redis" */
  it("lets the second process mask the same values with no model call", async () => {
    const first = processOverRedis();
    const second = processOverRedis();

    const firstStored = await first.redact("span-1");
    await written();
    const secondStored = await second.redact("span-2");

    expect(first.process.single.calls).toHaveLength(1);
    expect(second.process.single.calls).toHaveLength(0);
    expect(secondStored).toBe(firstStored);
    expect(secondStored).toContain(`[PERSON] ${RUN}`);
    expect(secondStored).not.toContain("Maria Jansen");
  });
});
