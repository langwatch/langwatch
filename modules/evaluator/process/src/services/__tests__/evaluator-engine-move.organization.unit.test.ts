/**
 * The move of langevals evaluators onto LangWatch engines:
 * the organization pass and its automatic waits.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import { describe, expect, it } from "vitest";

import { projectId, organizationId, setup, judge } from "./evaluator-engine-move.fixture.ts";

describe("EvaluatorEngineMoveService", () => {
  describe("when the install cannot run the LangWatch PII model", () => {
    /** @scenario "PII detection stays where the install cannot run the PII model" */
    it.each([
      ["has no Enterprise licence", { kind: "plan_required", selfHosted: true }],
      ["has no PII model set up", { kind: "not_configured" }],
    ] as const)("leaves PII detection when the install %s", async (_case, piiAccess) => {
      const { repository, service, create } = setup({ piiAccess });
      await create({ id: "pii", config: { evaluatorType: "presidio/pii_detection" } });

      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(report.items[0]).toMatchObject({
        outcome: "left",
        reason: "pii_model_unavailable",
        after: null,
      });
      expect(await repository.findVersions({ projectId, evaluatorId: "pii" })).toHaveLength(1);
    });

    /** @scenario "PII detection stays where the install cannot run the PII model" */
    it("moves it on a later run once the licence arrives", async () => {
      const { service, create, install } = setup({
        piiAccess: { kind: "plan_required", selfHosted: true },
      });
      await create({ id: "pii", config: { evaluatorType: "presidio/pii_detection" } });

      const first = await service.migrateOrganization({ tenantId: organizationId });
      install.piiAccess = { kind: "available" };
      const second = await service.migrateOrganization({ tenantId: organizationId });

      expect(first).toMatchObject({
        status: "migrated",
        report: { items: [{ outcome: "left", reason: "pii_model_unavailable" }] },
      });
      expect(first).not.toHaveProperty("heldReason");
      expect(second).toMatchObject({
        status: "finalized",
        report: { items: [{ outcome: "moved", after: { engineKind: "specialised" } }] },
      });
    });

    /** @scenario "PII detection stays where the install cannot run the PII model" */
    it.each([
      ["answers unknown", { kind: "unknown" } as const],
      ["fails", new Error("data privacy unreachable")],
    ])("holds the organization as pending when the access read %s", async (_case, piiAccess) => {
      const { service, create } = setup({ piiAccess });
      await create({ id: "pii", config: { evaluatorType: "presidio/pii_detection" } });

      const outcome = await service.migrateOrganization({ tenantId: organizationId });
      const report = await service.moveToEngines({ projectId, dryRun: false });

      expect(outcome).toMatchObject({
        status: "migrated",
        heldReason: "pending",
        report: { items: [{ outcome: "left", reason: "pii_access_unreadable" }] },
      });
      expect(report.items).toMatchObject([{ outcome: "left", reason: "pii_access_unreadable" }]);
    });
  });

  describe("when the organization pass runs", () => {
    /** @scenario "Self-hosted moves every project" */
    it("moves every project on self-hosted", async () => {
      const { service, create } = setup({ isSaas: false });
      await create({ id: "judge", config: judge("langevals/llm_boolean") });

      const outcome = await service.migrateOrganization({ tenantId: organizationId });

      expect(outcome.status).toBe("finalized");
      expect(outcome.report).toMatchObject({ items: [{ outcome: "moved" }] });
    });

    /** @scenario "An evaluator waiting on the install never holds the organization for a person" */
    it("settles an organization whose evaluators wait on the install, with each reason", async () => {
      const { service, create } = setup({
        piiAccess: { kind: "plan_required", selfHosted: true },
      });
      await create({ id: "pii", config: { evaluatorType: "presidio/pii_detection" } });
      await create({ id: "exact", config: { evaluatorType: "langevals/exact_match" } });

      const outcome = await service.migrateOrganization({ tenantId: organizationId });

      expect(outcome.status).toBe("migrated");
      expect(outcome).not.toHaveProperty("heldReason");
      expect(
        outcome.report.items.map(({ evaluatorId, reason }) => ({ evaluatorId, reason })),
      ).toEqual(
        expect.arrayContaining([
          { evaluatorId: "pii", reason: "pii_model_unavailable" },
          { evaluatorId: "exact", reason: "no_exact_engine" },
        ]),
      );
    });
  });
});
