/**
 * @vitest-environment node
 * A rule that reads around patterns, through the whole module: which stretches reach the model,
 * what is masked without it, and that such a project never reaches the rule-based analysis.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyConfig, PiiReadAround } from "@langwatch/data-privacy-contract";
import type { PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { PiiDetectionRequest } from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryDataPrivacyDirectoryRepository } from "../../repositories/memory/memory.data-privacy-directory.repository.ts";
import { MemoryPiiDailySpendRepository } from "../../repositories/memory/memory.pii-daily-spend.repository.ts";
import { MemoryPiiReadAroundCountRepository } from "../../repositories/memory/memory.pii-read-around-count.repository.ts";
import { MemoryPiiRedactionOutcomeRepository } from "../../repositories/memory/memory.pii-redaction-outcome.repository.ts";
import { utcMonthStartOf } from "../../rules/pii-model-financing.rules.ts";
import {
  PII_REDACTION_MODEL_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";
import { freeCalls } from "../../services/__tests__/pii-model-financing.fixture.ts";
import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { organizationId, projectId } = dataPrivacyTestGraph;
const ORGANIZATION = { scopeType: "ORGANIZATION", scopeId: organizationId } as const;
const FILLER = "the train leaves from the last platform and stops at each small town. ".repeat(20);
const LETTER = `The booking of Tillemans is open. ${FILLER}Contact: Orla Tillemans`;
const STRETCH = "Contact: Orla Tillemans";
const PATTERNS: PiiReadAround["patterns"] = [
  { pattern: "Contact:", unit: "characters", before: 0, after: 30 },
];

/** An analyzer that knows two people, and keeps every text it is sent. */
function analyzer({ fails = false } = {}) {
  const sent: string[] = [];
  const detect = async ({ texts }: PiiDetectionRequest) => {
    sent.push(...texts);
    if (fails && texts.length > 0) throw new Error("gone");
    return {
      kind: "detected" as const,
      results: texts.map((text) => ({
        status: "processed" as const,
        raw_response: {
          anonymized: text.trim().replaceAll(/(?:Orla|Zoë) Tillemans/g, "<PERSON>"),
          results: [...text.trim().matchAll(/(?:Orla|Zoë) Tillemans/g)].map((match) => ({
            entity_type: "PERSON",
            start: match.index,
            end: match.index + match[0].length,
            score: 0.9,
          })),
        },
      })),
    };
  };
  return { channel: { detect }, sent };
}

function spanOf({ spanId, input }: { spanId: string; input: string }): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId,
    name: "llm",
    kind: 1,
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes: [{ key: "langwatch.input", value: { stringValue: input } }],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** One Cloud organization on Strict, on the model's free list unless said otherwise. */
async function project({
  mode,
  isFree = true,
  isModelFailing = false,
  isSaas = true,
  monthCostUsd = 0,
}: {
  mode?: PiiReadAround["mode"];
  isFree?: boolean;
  isModelFailing?: boolean;
  isSaas?: boolean;
  /** What LangWatch paid for the organization this month. */
  monthCostUsd?: number;
} = {}) {
  const model = analyzer({ fails: isModelFailing });
  const presidio = analyzer();
  const dlp = MemoryGoogleDlpChannel.create();
  const dailySpend = MemoryPiiDailySpendRepository.create();
  const readAroundCounts = MemoryPiiReadAroundCountRepository.create();
  const outcomes = MemoryPiiRedactionOutcomeRepository.create();
  const day = utcMonthStartOf(nowInstant().epochMilliseconds);
  const costNanoUsd = monthCostUsd * 1_000_000_000;
  await outcomes.addTallies([freeCalls({ organizationId, day, characters: 0, costNanoUsd })]);
  const priced: PiiRedactionSpendPricedEventData[] = [];
  const app = await createDataPrivacyTestApp({
    directory: MemoryDataPrivacyDirectoryRepository.create({ scopeOrganizationId: organizationId }),
    repositories: { dailySpend, readAroundCounts, outcomes },
    dependencies: {
      permissions: createApiFixture<AuthzApi>({
        checkScopeLineage: async () => ({ kind: "consistent" }),
        hasPermission: async () => true,
      }),
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) =>
          key === PII_REDACTION_MODEL_FLAG || (isFree && key === PII_REDACTION_MODEL_FREE_FLAG),
      }),
      entitlements: createApiFixture<EntitlementApi>(),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => false,
      }),
      billing: createApiFixture<BillingApi>({ noticePiiFinancingCapReached: async () => true }),
    },
    settings: {
      isSaas,
      langevalsEndpoint: "http://langevals:5562",
      piiRedactionModelEndpoint: "http://pii-redaction-model:8080",
    },
    channels: async () => ({
      presidio: presidio.channel,
      piiRedactionModel: model.channel,
      dlp,
    }),
  });
  app.connectSpendCommands({
    recordSpendPriced: {
      send: async (fact: PiiRedactionSpendPricedEventData) => {
        priced.push(fact);
      },
    },
  } as never);
  await app.setForScope({
    organizationId,
    scope: ORGANIZATION,
    personalOnly: false,
    config: { pii: { level: "strict" } },
  });
  const setPatterns = (readAround: PiiReadAround | null | undefined) =>
    app.setPiiModelScope({
      organizationId,
      projectId,
      scopeType: "ORGANIZATION",
      personalOnly: false,
      fields: [],
      skipCategories: [],
      readAround,
    });
  if (mode) await setPatterns({ mode, patterns: PATTERNS });

  /** The inputs as they are stored, sent as spans of one batch. */
  const store = async (...inputs: string[]) => {
    const spans = inputs.map((input, index) => spanOf({ spanId: `span-${index}`, input }));
    await app.redactSpans({
      spans: spans.map((span) => ({ span, resource: null, piiRedactionLevel: "ESSENTIAL" })),
      tenantId: projectId,
    });
    return spans.map((span) => span.attributes[0]?.value.stringValue ?? "");
  };
  const storedPii = async () =>
    (await app.listOrganizationRules({ organizationId }))[0]?.config.pii;
  return { app, store, setPatterns, storedPii, model, presidio, dlp, dailySpend, priced };
}

type Project = Awaited<ReturnType<typeof project>>;

function expectNoRuleBasedAnalysis({ presidio, dlp }: Project): void {
  expect(presidio.sent).toEqual([]);
  expect(dlp.inspections).toEqual([]);
}

const save = ({ app }: Project, config: DataPrivacyConfig) =>
  app.setOrganizationScopeRule({
    organizationId,
    scope: ORGANIZATION,
    personalOnly: false,
    config,
    userId: "user-admin",
  });

describe("given a Strict rule", () => {
  /** @scenario "A rule without patterns redacts as before" */
  it("sends whole texts to the model, and checks them in the process when the model is refused", async () => {
    const free = await project();
    const refused = await project({ isFree: false });
    const found = LETTER.replace("Orla Tillemans", "[PERSON]");

    expect(await free.store(LETTER)).toEqual([found]);
    expect(free.model.sent.join("")).toContain("The booking of Tillemans is open.");
    expectNoRuleBasedAnalysis(free);
    expect((await refused.store(LETTER)).join("")).not.toContain("Orla Tillemans");
    expect(refused.presidio.sent).toEqual([]);
  });

  describe("when it counts around patterns", () => {
    /** @scenario "Count mode leaves the redaction as it was" */
    it("stores what it stored without them, and answers the day's numbers", async () => {
      const before = await project();
      const counting = await project({ mode: "count" });

      expect(await counting.store(LETTER)).toEqual(await before.store(LETTER));
      expect(counting.model.sent).toEqual(before.model.sent);
      expect(counting.priced.map((fact) => fact.characters)).toEqual(
        before.priced.map((fact) => fact.characters),
      );
      const asked = { organizationId, projectId, days: 7 };
      await vi.waitFor(async () => {
        expect(await counting.app.findPiiReadAroundEstimates(asked)).toEqual([
          expect.objectContaining({
            wholeCharacters: LETTER.length,
            windows: 1,
            characters: STRETCH.length,
            customerPriceNanoUsd: STRETCH.length * 500,
          }),
        ]);
      });
      const other = counting.app.findPiiReadAroundEstimates({ ...asked, organizationId: "other" });
      await expect(other).rejects.toMatchObject({ code: "project_not_found" });
    });
  });

  describe("when it redacts around patterns", () => {
    /** @scenario "Only the stretches of a project's spans reach the model" */
    /** @scenario "A name found in one span is masked in the others of the batch" */
    it("sends one stretch, masks the person in every span and bills the stretch", async () => {
      const acme = await project({ mode: "redact" });
      const stored = await acme.store(LETTER, `Tillemans called. ${FILLER}`);

      expect(acme.model.sent.filter(Boolean)).toEqual([STRETCH]);
      expect(stored).toEqual([
        `The booking of [PERSON] is open. ${FILLER}Contact: [PERSON]`,
        `[PERSON] called. ${FILLER}`,
      ]);
      expect(acme.priced).toEqual([
        expect.objectContaining({ characters: STRETCH.length, priceNanoUsd: 0 }),
      ]);
      expectNoRuleBasedAnalysis(acme);
    });

    it("answers a span whose stretch is kept without a call, and bills it", async () => {
      const acme = await project({ mode: "redact" });
      await acme.store(LETTER);
      await acme.store(`${LETTER} again`.replace("again", "").trimEnd());

      expect(acme.model.sent.filter(Boolean)).toHaveLength(1);
      expect(acme.priced).toHaveLength(2);
    });

    /** @scenario "Identifiers only the analyzer found are masked with a word that names them" */
    it("masks an Australian company number the native floor does not know", async () => {
      const acme = await project({ mode: "redact" });

      expect(await acme.store("Our ACN is 004 085 616.")).toEqual(["Our ACN is [AU_ACN]."]);
      expect(acme.priced).toEqual([]);
    });

    /** @scenario "A project that redacts around patterns never reaches the rule-based analysis" */
    it.each([
      { reason: "the monthly cap is reached", given: { monthCostUsd: 31 }, leastSent: 0 },
      { reason: "no admin accepted the price", given: { isFree: false }, leastSent: 0 },
      { reason: "the model fails", given: { isModelFailing: true }, leastSent: 1 },
    ])("masks likely names when $reason", async ({ given, leastSent }) => {
      const acme = await project({ mode: "redact", ...given });
      const [stored] = await acme.store(LETTER);

      expect(stored).toBe(`The booking of [PERSON] is open. ${FILLER}Contact: [PERSON]`);
      expect(acme.model.sent.filter(Boolean).length).toBeGreaterThanOrEqual(leastSent);
      expect(acme.priced).toEqual([]);
      expectNoRuleBasedAnalysis(acme);
    });

    /** @scenario "A project that redacts around patterns never reaches the rule-based analysis" */
    it.each(["is used up", "cannot be read"])("masks likely names when the day %s", async (day) => {
      const acme = await project({ mode: "redact" });
      vi.spyOn(acme.dailySpend, "reserve").mockImplementation(async () => {
        if (day === "is used up") return false;
        throw new Error("down");
      });
      const [stored] = await acme.store(LETTER);

      expect(stored).not.toMatch(/Orla|Tillemans/);
      expect(acme.model.sent.filter(Boolean)).toEqual([]);
      expectNoRuleBasedAnalysis(acme);
    });

    /** @scenario "Logs and metrics are read around the patterns too" */
    it("masks a log and a metric attribute from their stretches", async () => {
      const acme = await project({ mode: "redact" });
      const log = { body: LETTER, attributes: { note: LETTER }, resourceAttributes: {} };
      const metric = { attributes: { note: LETTER }, resourceAttributes: {} };
      await acme.app.redactLog(log, "ESSENTIAL", projectId);
      await acme.app.redactMetricAttributes(metric, "ESSENTIAL", projectId);

      for (const text of [log.body, log.attributes.note, metric.attributes.note]) {
        expect(text).not.toMatch(/Orla|Tillemans/);
      }
      expectNoRuleBasedAnalysis(acme);
    });
  });
});

describe("given a value right after an escape in JSON", () => {
  const BREAKS = ["\n", "\t", "\r", "\r\n", " ", "<", "\\"];
  const names = ["Orla Tillemans", "Zoë Tillemans"];
  const cases = BREAKS.flatMap((separator) => names.map((name) => ({ separator, name })));
  const asciiJson = (value: unknown) =>
    JSON.stringify(value).replace(
      /[<\u0080-￿]/g,
      (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  /** The message inside the stored JSON, which must still parse at every depth. */
  const messageIn = (stored: string, depth: number): string => {
    const { message } = JSON.parse(stored);
    return depth === 1 ? message : messageIn(message, depth - 1);
  };

  /** @scenario "A value right after an escape is masked and the JSON still parses" */
  it.each([
    { finder: "the model", given: {}, isSpread: true },
    // Likely names stay in their own text; the model's are spread to the batch.
    { finder: "the local rule", given: { isModelFailing: true }, isSpread: false },
  ])("masks names and numbers found by $finder, nested once to three times", async (asked) => {
    const { given, isSpread } = asked;
    const acme = await project({ mode: "redact", ...given });
    for (const { separator, name } of cases) {
      const text = `Contact:${separator}${name}${separator}ACN${separator}004 085 616${separator}end`;
      const far = `${FILLER}${separator}Tillemans${separator}called`;
      for (const depth of [1, 2, 3]) {
        const nest = (value: string): string =>
          Array.from({ length: depth }).reduce<string>(
            (inner) => asciiJson({ message: inner }),
            value,
          );
        const [stored = "", other = ""] = await acme.store(nest(text), nest(far));
        const label = JSON.stringify({ separator, name, depth, stored });

        const message = messageIn(stored, depth);
        expect(message, label).not.toMatch(/Orla|Zo|Tillemans|085/);
        expect(message.startsWith(`Contact:${separator}[PERSON]`), label).toBe(true);
        expect(message.endsWith(`${separator}[AU_ACN]${separator}end`), label).toBe(true);
        const elsewhere = isSpread ? far.replace("Tillemans", "[PERSON]") : far;
        expect(messageIn(other, depth), label).toBe(elsewhere);
      }
    }
  });
});

describe("given an organization LangWatch pays the model for", () => {
  /** @scenario "Staff set the patterns without the paid-model question" */
  it("sets, keeps and takes away the patterns for staff", async () => {
    const acme = await project();
    const readAround: PiiReadAround = { mode: "redact", patterns: PATTERNS };

    expect(await acme.setPatterns(readAround)).toMatchObject({ readAround });
    expect(await acme.setPatterns(undefined)).toMatchObject({ readAround });
    expect(await acme.storedPii()).toEqual({ level: "strict", readAround });
    expect(await acme.setPatterns(null)).not.toHaveProperty("readAround");
    expect(await acme.storedPii()).toEqual({ level: "strict" });
    const refused = acme.setPatterns({
      mode: "redact",
      patterns: [{ pattern: "(?=Contact)", unit: "characters", before: 0, after: 9 }],
    });
    await expect(refused).rejects.toMatchObject({ code: "data_privacy_config_invalid" });
  });

  /** @scenario "An admin's save that changes the patterns asks for the price first" */
  it("refuses an admin's save without them, and takes one that keeps them", async () => {
    const acme = await project({ mode: "redact" });
    const stored = await acme.storedPii();

    await expect(save(acme, { pii: { level: "strict" } })).rejects.toMatchObject({
      code: "pii_financing_acceptance_required",
    });
    expect(await acme.storedPii()).toEqual(stored);
    const secrets = { enabled: false };
    await expect(save(acme, { pii: stored, secrets })).resolves.toMatchObject({
      config: { pii: stored, secrets },
    });
  });
});

describe("given an organization that pays for its own PII redaction", () => {
  const readAround: PiiReadAround = { mode: "redact", patterns: PATTERNS };
  const other: PiiReadAround = { mode: "redact", patterns: [{ named: "sign_off" }] };

  /** @scenario "Only staff add or change the patterns on Cloud" */
  it.each(["redact", "count"] as const)(
    "refuses patterns an admin adds in %s mode",
    async (mode) => {
      const acme = await project({ isFree: false });
      const added = save(acme, { pii: { level: "strict", readAround: { ...readAround, mode } } });

      await expect(added).rejects.toMatchObject({ code: "data_privacy_read_around_staff_only" });
      expect(await acme.storedPii()).toEqual({ level: "strict" });
    },
  );

  /** @scenario "Only staff add or change the patterns on Cloud" */
  it("refuses other patterns, keeps the stored ones and lets an admin take them off", async () => {
    const acme = await project({ mode: "redact", isFree: false });

    await expect(save(acme, { pii: { level: "strict", readAround: other } })).rejects.toMatchObject(
      { code: "data_privacy_read_around_staff_only" },
    );
    await save(acme, { pii: { level: "strict", skipCategories: ["system"], readAround } });
    expect(await acme.storedPii()).toMatchObject({ skipCategories: ["system"], readAround });
    await save(acme, { pii: { level: "strict" } });
    expect(await acme.storedPii()).toEqual({ level: "strict" });
  });

  /** @scenario "Only staff add or change the patterns on Cloud" */
  it("refuses the stored patterns on another scope", async () => {
    const acme = await project({ mode: "redact", isFree: false });
    const copied = acme.app.setOrganizationScopeRule({
      organizationId,
      scope: { scopeType: "PROJECT", scopeId: projectId },
      personalOnly: false,
      config: { pii: { level: "strict", readAround } },
      userId: "user-admin",
    });

    await expect(copied).rejects.toMatchObject({ code: "data_privacy_read_around_staff_only" });
  });

  /** @scenario "A self-hosted admin sets the patterns through the API" */
  it("takes an admin's patterns on a self-hosted deployment", async () => {
    const own = await project({ isSaas: false });
    await save(own, { pii: { level: "strict", readAround } });

    expect(await own.storedPii()).toEqual({ level: "strict", readAround });
  });
});
