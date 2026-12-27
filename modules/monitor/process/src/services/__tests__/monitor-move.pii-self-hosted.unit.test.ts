/**
 * @vitest-environment node
 * What the move does to PII detection on a self-hosted server (ADR-274).
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import type { PiiCheckTerms, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MonitorMovePiiService } from "../monitor-move-pii.service.ts";
import { MonitorMoveService } from "../monitor-move.service.ts";
import { harness, itemOf, monitorRow, ORGANIZATION, PII, PROJECT } from "./monitor-move.fixture.ts";

const IDS = ["pii-evaluation", "pii-guardrail"] as const;

const LICENSED: PiiCheckTerms = {
  terms: { kind: "licensed" },
  monthlyMaximumNanoUsd: null,
  usedNanoUsd: null,
  pausedUntil: null,
};

async function moveOn(access: PiiEvaluationAccess) {
  // Without an idle timeout the move leaves the query alone, so only the switch-off is at stake.
  const pii = { evaluatorId: "pii", checkType: PII.evaluatorType, level: "thread" } as const;
  const { real, memory, stored } = await harness({
    seed: [
      monitorRow({ id: "pii-evaluation", ...pii }),
      monitorRow({ id: "pii-guardrail", ...pii, executionMode: "AS_GUARDRAIL" }),
      monitorRow({ id: "pii-off", ...pii, enabled: false }),
    ],
    evaluators: { pii: PII },
  });
  const service = MonitorMoveService.create({
    repository: memory,
    evaluators: real,
    queries: {
      movedQueryColumns: async () => {
        throw new Error("a conversation without an idle timeout has no moved query");
      },
    },
    projects: createApiFixture<ProjectApi>({ listIdsByOrganization: async () => [PROJECT] }),
    holds: { holdsOf: async () => [] },
    pii: MonitorMovePiiService.create({
      isPiiCheckLeftOn: async () => false,
      getPiiCheckTerms: async () => LICENSED,
      getPiiEvaluationAccess: async () => access,
    }),
  });
  const move = () => service.moveToQueries({ organizationId: ORGANIZATION, dryRun: false });
  return { stored, move };
}

describe("given PII detection that is on, on a self-hosted server", () => {
  /** @scenario "The move leaves PII detection on where a self-hosted server can run it" */
  it("stays on with the licence and a model", async () => {
    const { stored, move } = await moveOn({ kind: "available" });

    const report = await move();

    for (const id of IDS) {
      expect((await stored(id))?.enabled).toBe(true);
      expect(itemOf(report.items, id)?.query.notes).toContain("pii_left_on");
    }
  });

  /** @scenario "The move says why it switches PII detection off on a self-hosted server" */
  it.each<{ without: string; access: PiiEvaluationAccess; note: string }>([
    { without: "a model", access: { kind: "not_configured" }, note: "pii_model_missing" },
    {
      without: "the licence",
      access: { kind: "plan_required", selfHosted: true },
      note: "pii_licence_missing",
    },
  ])("goes off without $without and notes $note", async ({ access, note }) => {
    const { stored, move } = await moveOn(access);

    const report = await move();

    for (const id of IDS) {
      expect((await stored(id))?.enabled).toBe(false);
      expect(itemOf(report.items, id)?.query.notes).toEqual(
        expect.arrayContaining(["pii_switched_off", note]),
      );
    }
  });

  /** @scenario "A move that cannot read what a self-hosted server runs switches nothing off" */
  it("leaves them on for the next pass when the licence cannot be read", async () => {
    const { stored, move } = await moveOn({ kind: "unknown" });

    const report = await move();

    for (const id of IDS) {
      expect((await stored(id))?.enabled).toBe(true);
      expect(itemOf(report.items, id)?.query).toMatchObject({
        outcome: "held",
        reason: "pii_terms_unreadable",
      });
    }
  });
});
