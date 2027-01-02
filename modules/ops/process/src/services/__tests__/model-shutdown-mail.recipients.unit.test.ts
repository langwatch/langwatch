/** Spec: modules/ops/specs/model-shutdown-mail.feature */
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  adminOf,
  mailWorld,
  modelProvidersWith,
  monitorOn,
  projectOf,
  providerRow,
  SHUTDOWN_DAY,
  STOPPING_MODEL,
  usesOver,
} from "./model-shutdown-mail.fixture.ts";

const addressesOf = (sent: readonly { to: string | string[] }[]) =>
  sent.flatMap(({ to }) => to).toSorted();

describe("given an online evaluation on a model, and the admins the email could go to", () => {
  describe("when an admin's personal project uses the model too", () => {
    /** @scenario "Somebody's personal project is named to its owner only" */
    it("names the personal project in its owner's email alone", async () => {
      const personal = projectOf({
        id: "project_ada",
        name: "Ada's workspace",
        slug: "ada",
        isPersonal: true,
        ownerUserId: "ada",
      });
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () => [
          monitorOn(),
          monitorOn({ monitorId: "monitor_ada", projectId: personal.id, name: "Drafts" }),
        ],
      });
      const { sent, runOn } = mailWorld({
        uses: usesOver({ projects: [projectOf(), personal], peers: { monitors } }),
      });

      await runOn("2026-12-31");

      const htmlTo = (address: string) => sent.find(({ to }) => to === address)?.html;
      expect(htmlTo("ada@acme.test")).toContain("Drafts");
      expect(htmlTo("ada@acme.test")).toContain("Answer relevancy");
      expect(htmlTo("grace@acme.test")).toContain("Answer relevancy");
      expect(htmlTo("grace@acme.test")).not.toContain("Drafts");
    });
  });

  describe("when a shared project starts to use the model after an admin's personal one", () => {
    const personal = projectOf({ id: "project_ada", isPersonal: true, ownerUserId: "ada" });
    const worldOfAda = () => {
      const runs = [
        monitorOn({ monitorId: "monitor_ada", projectId: personal.id, name: "Drafts" }),
      ];
      const monitors = createApiFixture<MonitorApi>({ findEnabledOnModels: async () => runs });
      const uses = usesOver({ projects: [projectOf(), personal], peers: { monitors } });
      return { runs, ...mailWorld({ uses }) };
    };

    /** @scenario "What one admin was told does not keep the email from another" */
    it("gives the other admins a first email of their own, once", async () => {
      const { sent, runs, runOn } = worldOfAda();

      await runOn("2026-12-31");
      expect(addressesOf(sent)).toEqual(["ada@acme.test"]);

      runs.push(monitorOn());
      await runOn("2027-01-05");
      await runOn("2027-01-06");

      expect(addressesOf(sent)).toEqual(["ada@acme.test", "grace@acme.test"]);
      expect(sent[1]?.html).toContain("Answer relevancy");
      expect(sent[1]?.html).not.toContain("Drafts");
    });

    /** @scenario "What one admin was told does not keep the email from another" */
    it("calls it no reminder where the first admin already got theirs", async () => {
      const { sent, runs, runOn } = worldOfAda();

      await runOn("2026-12-31");
      await runOn("2027-01-11");
      runs.push(monitorOn());
      await runOn("2027-01-12");

      expect(sent.map(({ to }) => to)).toEqual([
        "ada@acme.test",
        "ada@acme.test",
        "grace@acme.test",
      ]);
      expect(sent[1]?.subject).toMatch(/^Reminder: /);
      expect(sent[2]?.subject).not.toContain("Reminder");
    });
  });

  describe("when an admin is deactivated or has no address", () => {
    /** @scenario "Only active admins with an address are emailed" */
    it("emails the others only", async () => {
      const { sent, runOn } = mailWorld({
        admins: [
          adminOf("ada"),
          adminOf("linus", { deactivatedAt: new Date("2026-12-01T00:00:00Z") }),
          adminOf("noor", { email: null }),
        ],
      });

      await runOn("2026-12-31");

      expect(addressesOf(sent)).toEqual(["ada@acme.test"]);
    });
  });

  describe("when another organization on the model cannot be read", () => {
    /** @scenario "An organization that cannot be read does not stop the others" */
    it("still emails the admins of the one that can", async () => {
      const broken = projectOf({ id: "project_broken", organizationId: "organization_broken" });
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () => [monitorOn({ projectId: broken.id }), monitorOn()],
      });
      const modelProviders = modelProvidersWith({
        getExecutionProviders: async ({ projectId }) => {
          if (projectId === broken.id) throw new Error("unreadable");
          return { openai: providerRow() };
        },
      });
      const projects = createApiFixture<ProjectApi>({
        listNamesByIds: async () => [broken, projectOf()],
      });
      const { sent, recorded, runOn, findSkipped } = mailWorld({
        uses: usesOver({ peers: { monitors, modelProviders, projects } }),
      });

      await runOn("2026-12-31");

      expect(sent).toHaveLength(2);
      expect(recorded.map(({ organizationId }) => organizationId)).toEqual(["organization_acme"]);
      expect(findSkipped()).toMatchObject({ organizationId: "organization_broken" });
    });

    /** @scenario "An organization that cannot be read does not stop the others" */
    it("still emails them when the other one's projects cannot be listed", async () => {
      const modelProviders = modelProvidersWith({
        countDefaultsByModel: async () => [
          { model: STOPPING_MODEL, organizationId: "organization_broken", configs: 1 },
        ],
      });
      const projects = createApiFixture<ProjectApi>({
        findLiveNonGovernanceIdsByOrganization: () => Promise.reject(new Error("unreadable")),
        listNamesByIds: async () => [projectOf()],
      });
      const { sent, runOn, preview, findSkipped } = mailWorld({
        uses: usesOver({ peers: { modelProviders, projects } }),
      });

      await runOn("2026-12-31");

      expect(sent).toHaveLength(2);
      expect(findSkipped()).toMatchObject({ organizationId: "organization_broken" });
      await expect(preview({ shutdownDate: SHUTDOWN_DAY })).resolves.toMatchObject({
        organizations: [{ organizationId: "organization_acme" }],
        unread: ["organization_broken"],
      });
    });
  });

  describe("when it is asked who the email would go to", () => {
    /** @scenario "Who the email would go to is read without sending it" */
    it("answers what the run would send, whatever the flag says, and sends nothing", async () => {
      const personal = projectOf({ id: "project_eve", isPersonal: true, ownerUserId: "eve" });
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () => [
          monitorOn(),
          monitorOn({ monitorId: "monitor_eve", projectId: personal.id }),
        ],
      });
      const { sent, recorded, preview } = mailWorld({
        isReleased: false,
        admins: [adminOf("ada"), adminOf("eve"), adminOf("noor", { email: null })],
        uses: usesOver({ projects: [projectOf(), personal], peers: { monitors } }),
      });

      await expect(preview({ shutdownDate: "2027-01-14" })).resolves.toEqual({
        unread: [],
        organizations: [
          {
            organizationId: "organization_acme",
            isReleased: false,
            sentStages: [],
            admins: 2,
            recipients: 2,
            projects: 2,
            defaultModels: 0,
            onlineEvaluations: 2,
            workflows: 0,
            prompts: 0,
            evaluators: 0,
          },
        ],
      });
      expect([sent, recorded]).toEqual([[], []]);
    });

    /** @scenario "Who the email would go to is read without sending it" */
    it("answers the email that already went out, and nothing for a day without a shutdown", async () => {
      const { runOn, preview } = mailWorld();
      await runOn("2026-12-31");

      const { organizations } = await preview({ shutdownDate: "2027-01-14" });
      expect(organizations).toMatchObject([{ isReleased: true, sentStages: ["first"] }]);
      await expect(preview({ shutdownDate: "2027-01-13" })).resolves.toEqual({
        organizations: [],
        unread: [],
      });
    });

    /** @scenario "Who the email would go to is read without sending it" */
    it("answers both emails about a day that passed weeks ago", async () => {
      const { runOn, preview } = mailWorld();
      for (const day of ["2026-12-31", "2027-01-11", "2027-02-20"]) await runOn(day);

      const { organizations } = await preview({ shutdownDate: SHUTDOWN_DAY });

      expect(organizations).toMatchObject([{ sentStages: ["first", "reminder"] }]);
    });

    /** @scenario "Who the email would go to is read without sending it" */
    it("names an organization that cannot be read", async () => {
      const modelProviders = modelProvidersWith({
        getExecutionProviders: () => Promise.reject(new Error("unreadable")),
      });
      const { preview } = mailWorld({ uses: usesOver({ peers: { modelProviders } }) });

      await expect(preview({ shutdownDate: "2027-01-14" })).resolves.toEqual({
        organizations: [],
        unread: ["organization_acme"],
      });
    });
  });
});
