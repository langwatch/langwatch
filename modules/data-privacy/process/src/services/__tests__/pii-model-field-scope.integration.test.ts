import { randomUUID } from "node:crypto";

import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
/**
 * @vitest-environment node
 * A Strict rule with model fields stored in Postgres, resolved and applied to a span at
 * ingestion. The model boundary (the Presidio/model transport) is the only stand-in.
 * Spec: modules/data-privacy/specs/pii-model-field-scope.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { MemoryDataPrivacyDirectoryRepository } from "../../repositories/memory/memory.data-privacy-directory.repository.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import { PrismaDataPrivacyPolicyRepository } from "../../repositories/prisma/prisma.data-privacy.repository.ts";
import type { PiiClearing } from "../../rules/pii-analysis.rules.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { DataPrivacyResolutionService } from "../data-privacy-resolution.service.ts";
import { DataPrivacyService } from "../data-privacy.service.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import { DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH } from "../pii-redaction-policy.service.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("data-privacy-field-scope-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

const SYSTEM_PROMPT = "You classify bank transactions for the ledger. ".repeat(40);
const TRANSACTION = {
  description: "Card payment AH Amsterdam 1093",
  counterparty: "Jan de Vries",
  amount: 12.5,
  user_name: "Maria Jansen",
  date: "2026-12-01",
  code: "X12",
};

describe.skipIf(!databaseUrl)("given a Strict rule with model fields stored in Postgres", () => {
  const namespace = randomUUID();
  const organizationId = `org_fields_${namespace}`;
  const projectId = `project_fields_${namespace}`;
  const clean = () => cleanupTestRows(database(), [["dataPrivacyPolicy", { organizationId }]]);

  beforeEach(clean);
  afterAll(async () => {
    try {
      await clean();
    } finally {
      await connection?.closeOnce();
    }
  });

  describe("when a span from that project is redacted", () => {
    /** @scenario "A stored field rule reaches ingestion" */
    it("sends only the listed values and stores valid JSON with them redacted", async () => {
      const repository = PrismaDataPrivacyPolicyRepository.create({ prisma: database() });
      await repository.upsertForScope({
        organizationId,
        scope: { scopeType: "PROJECT", scopeId: projectId },
        personalOnly: false,
        config: {
          pii: {
            level: "strict",
            fields: ["counterparty", "user_name"],
            skipCategories: ["system"],
          },
        },
      });
      const resolution = DataPrivacyResolutionService.create({
        repository,
        scopes: DataPrivacyProjectScopeService.create({
          repository: MemoryDataPrivacyProjectScopeRepository.create({
            projects: [
              { projectId, organizationId, teamId: "team", isPersonal: false, departmentId: null },
            ],
          }),
        }),
      });
      const sent: string[] = [];
      const service = OtlpSpanPiiRedactionService.create({
        transport: {
          clearGoogleDlp: async (): Promise<PiiClearing> => ({ kind: "unchanged" }),
          clearPresidio: async ({ texts }: { texts: string[] }) => {
            sent.push(...texts);
            return texts.map(() => "[PERSON]");
          },
          close: async () => undefined,
        },
        isLangevalsConfigured: async () => true,
        isProduction: true,
        nativePolicyEnforced: true,
        dataPrivacy: resolution,
        piiRedactionMaxAttributeLength: DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH,
      });
      const messages = JSON.stringify([
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `Classify: ${JSON.stringify(TRANSACTION)}` },
      ]);
      const span = spanWith({
        "gen_ai.system_instructions": SYSTEM_PROMPT,
        "gen_ai.input.messages": messages,
        "gen_ai.output.messages": JSON.stringify([{ role: "assistant", content: "groceries" }]),
      });

      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: createTenantId(projectId),
      });

      expect(sent).toEqual(["Jan de Vries", "Maria Jansen"]);
      const spanCharacters = [SYSTEM_PROMPT, messages].join("").length;
      expect(sent.join("").length / spanCharacters).toBeLessThan(0.01);
      const stored = JSON.parse(attr(span, "gen_ai.input.messages")) as { content: string }[];
      expect(stored[1]!.content).toBe(
        `Classify: ${JSON.stringify({ ...TRANSACTION, counterparty: "[PERSON]", user_name: "[PERSON]" })}`,
      );
      expect(attr(span, "gen_ai.system_instructions")).toBe(SYSTEM_PROMPT);
    });
  });

  describe("when a staff session writes a model scope", () => {
    /** @scenario "A staff model scope write is stored in Postgres, and a refused one stores nothing" */
    it("stores the scope on the Strict rule and leaves a rule below Strict as it was", async () => {
      const repository = PrismaDataPrivacyPolicyRepository.create({ prisma: database() });
      const service = DataPrivacyService.create({
        repository,
        scopes: DataPrivacyProjectScopeService.create({
          repository: MemoryDataPrivacyProjectScopeRepository.create({
            projects: [
              { projectId, organizationId, teamId: "team", isPersonal: false, departmentId: null },
            ],
          }),
        }),
        lineage: createApiFixture<AuthzApi>({}),
        departments: MemoryDataPrivacyDirectoryRepository.create({ scopeOrganizationId: null }),
        apiKeys: createApiFixture<ApiKeyApi>({ listAll: async () => [] }),
      });
      await repository.upsertForScope({
        organizationId,
        scope: { scopeType: "ORGANIZATION", scopeId: organizationId },
        personalOnly: false,
        config: { pii: { level: "strict", exceptPatterns: ["ORD-1"] } },
      });
      await repository.upsertForScope({
        organizationId,
        scope: { scopeType: "PROJECT", scopeId: projectId },
        personalOnly: false,
        config: { categories: { input: { disposition: "drop" } } },
      });
      const write = {
        organizationId,
        projectId,
        personalOnly: false,
        fields: ["user_name"],
        skipCategories: [],
      };

      const answer = await service.setPiiModelScope({ ...write, scopeType: "ORGANIZATION" });
      await expect(
        service.setPiiModelScope({ ...write, scopeType: "PROJECT" }),
      ).rejects.toMatchObject({ code: "data_privacy_pii_model_scope_needs_strict" });

      const rules = await repository.findAllInOrganization({ organizationId });
      const configAt = (scopeType: string) =>
        rules.find((rule) => rule.scopeType === scopeType)?.config;
      expect(configAt("ORGANIZATION")).toEqual({
        pii: { level: "strict", exceptPatterns: ["ORD-1"], fields: ["user_name"] },
      });
      expect(configAt("PROJECT")).toEqual({ categories: { input: { disposition: "drop" } } });
      expect(answer).toMatchObject({ fields: ["user_name"], setAt: "ORGANIZATION" });
    });
  });
});

function spanWith(attributes: Record<string, string>): OtlpSpan {
  return {
    traceId: "trace-fields",
    spanId: "span-fields",
    name: "classify",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 0, high: 0 },
    attributes: Object.entries(attributes).map(([key, value]) => ({
      key,
      value: { stringValue: value },
    })),
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

function attr(span: OtlpSpan, key: string): string {
  return span.attributes.find((a) => a.key === key)?.value.stringValue ?? "";
}
