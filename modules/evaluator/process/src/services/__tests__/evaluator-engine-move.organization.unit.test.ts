/**
 * The move of langevals evaluators onto LangWatch engines:
 * the organization pass, its editor flag and its automatic waits.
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
    /** @scenario "Cloud holds a project until its editor flag is on" */
    it.each([
      ["off", "editor_flag_off", "person"],
      ["unreadable", "editor_flag_unreadable", "pending"],
    ] as const)(
      "holds a Cloud project whose flag is %s and writes nothing there",
      async (state, reason, heldReason) => {
        const { repository, service, create } = setup({
          isSaas: true,
          projectIds: [projectId, "project-2"],
          flag: (id) => (id === projectId ? state : "on"),
        });
        await create({ id: "held", config: judge("langevals/llm_boolean") });
        await create({ id: "moved", project: "project-2", config: judge("langevals/llm_boolean") });

        const outcome = await service.migrateOrganization({ tenantId: organizationId });

        expect(outcome).toMatchObject({
          status: "migrated",
          heldReason,
          report: { held: [{ projectId, reason }] },
        });
        expect(outcome.report.items.map((item) => item.evaluatorId)).toEqual(["moved"]);
        expect(await repository.findVersions({ projectId, evaluatorId: "held" })).toHaveLength(1);
      },
    );

    /** @scenario "An organization without a project says so in the evaluator step's report" */
    it("finishes an organization with no project counting none, then holds its first", async () => {
      const projectIds: string[] = [];
      const { service } = setup({ isSaas: true, flag: "off", projectIds });

      const before = await service.migrateOrganization({ tenantId: organizationId });
      projectIds.push(projectId);
      const after = await service.migrateOrganization({ tenantId: organizationId });

      expect(before).toMatchObject({ status: "finalized", report: { projects: 0 } });
      expect(after).toMatchObject({
        status: "migrated",
        heldReason: "person",
        report: { projects: 1, held: [{ projectId, reason: "editor_flag_off" }] },
      });
    });

    /** @scenario "Self-hosted moves every project whatever the flag says" */
    it("moves every project on self-hosted with the flag off", async () => {
      const { service, create } = setup({ isSaas: false, flag: "off" });
      await create({ id: "judge", config: judge("langevals/llm_boolean") });

      const outcome = await service.migrateOrganization({ tenantId: organizationId });

      expect(outcome.status).toBe("finalized");
      expect(outcome.report).toMatchObject({ held: [], items: [{ outcome: "moved" }] });
    });

    /** @scenario "An archived project does not stop the move of its organization" */
    it("moves the live projects and writes nothing in an archived one", async () => {
      const { repository, service, create } = setup({
        projectIds: ["project-2"],
        archivedProjectIds: [projectId],
      });
      const config = { evaluatorType: "langevals/off_topic", settings: { allowed_topics: [] } };
      await create({ id: "archived", config });
      await create({ id: "live", project: "project-2", config });

      const outcome = await service.migrateOrganization({ tenantId: organizationId });

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { held: [], items: [{ evaluatorId: "live", outcome: "moved" }] },
      });
      expect(await repository.findVersions({ projectId, evaluatorId: "archived" })).toHaveLength(1);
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

    /** @scenario "An evaluator waiting on the install never holds the organization for a person" */
    it("still holds for a person on Cloud when a project's flag is off", async () => {
      const { service, create } = setup({
        isSaas: true,
        projectIds: [projectId, "project-2"],
        flag: (id) => (id === projectId ? "off" : "on"),
        piiAccess: { kind: "not_configured" },
      });
      await create({
        id: "pii",
        project: "project-2",
        config: { evaluatorType: "presidio/pii_detection" },
      });

      const outcome = await service.migrateOrganization({ tenantId: organizationId });

      expect(outcome).toMatchObject({
        status: "migrated",
        heldReason: "person",
        report: {
          held: [{ projectId, reason: "editor_flag_off" }],
          items: [{ evaluatorId: "pii", reason: "pii_model_unavailable" }],
        },
      });
    });
  });
});
