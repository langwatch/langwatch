/** Spec: modules/ops/specs/model-shutdown-mail.feature */
import {
  type ModelProviderExecution,
  modelShutdownWordsOf,
} from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorModelRun } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import {
  adminOf,
  mailWorld,
  modelProvidersWith,
  modelsStoppingOn,
  monitorOn,
  OTHER_STOPPING_MODEL,
  projectOf,
  providerRow,
  SHUTDOWN_DAY,
  STOPPING_MODEL,
  usesOver,
} from "./model-shutdown-mail.fixture.ts";

const addressesOf = (sent: readonly { to: string | string[] }[]) =>
  sent.flatMap(({ to }) => to).toSorted();

const offVendor: { called: string; row: Partial<ModelProviderExecution> }[] = [
  {
    called: "through an own address",
    row: { customKeys: { OPENAI_BASE_URL: "https://llm.acme.test" } },
  },
  {
    called: "as a custom model at an own address",
    row: {
      customKeys: { OPENAI_BASE_URL: "https://llm.acme.test" },
      customModels: [{ id: STOPPING_MODEL.replace("openai/", ""), label: "Ours", type: "chat" }],
    },
  },
];

describe("given an online evaluation on a model that shuts down on 14 January 2027", () => {
  describe("when the daily run passes", () => {
    /** @scenario "The first email goes out 14 days before the shutdown" */
    it("emails each admin on the fourteenth day before, and none earlier", async () => {
      const { sent, runOn } = mailWorld();

      await runOn("2026-12-30");
      expect(sent).toEqual([]);

      await runOn("2026-12-31");
      expect(addressesOf(sent)).toEqual(["ada@acme.test", "grace@acme.test"]);
      const [mail] = sent;
      expect(mail?.subject).toMatch(/^OpenAI shuts down .+ on 14 January 2027$/);
      expect(mail?.subject).not.toContain("Reminder");
      expect(mail?.html).toContain("Support agent");
      expect(mail?.html).toContain("Answer relevancy");
      expect(mail?.html).toContain(
        "https://app.acme.test/support-agent/online-evaluations?drawer.open=onlineEvaluation&amp;drawer.monitorId=monitor_relevancy",
      );
    });

    /** @scenario "The reminder goes out 3 days before the shutdown" */
    it("emails them again three days before, marked as a reminder", async () => {
      const { sent, runOn } = mailWorld();

      await runOn("2026-12-31");
      await runOn("2027-01-10");
      expect(sent).toHaveLength(2);

      await runOn("2027-01-11");
      expect(sent).toHaveLength(4);
      expect(sent[2]?.subject).toMatch(/^Reminder: /);
      expect(new Set(sent.map(({ idempotencyKey }) => idempotencyKey)).size).toBe(4);
    });

    /** @scenario "An organization that starts using the model late gets one email without the word reminder" */
    it("calls a first email in the last days no reminder", async () => {
      const { sent, runOn } = mailWorld();

      await runOn("2027-01-12");

      expect(sent).toHaveLength(2);
      expect(sent[0]?.subject).not.toContain("Reminder");
    });

    /** @scenario "The same email is never sent twice" */
    it("sends once however often it passes", async () => {
      const { sent, recorded, runOn } = mailWorld();

      await runOn("2026-12-31");
      await runOn("2026-12-31");
      await runOn("2027-01-01");

      expect(sent).toHaveLength(2);
      expect(recorded).toHaveLength(1);
    });

    /** @scenario "Nothing is sent from the day the model shuts down" */
    it("sends nothing from the day itself", async () => {
      const { sent, runOn } = mailWorld();

      await runOn("2027-01-14");

      expect(sent).toEqual([]);
    });
  });

  describe("when models that shut down on several days are in use", () => {
    const AUDIO_DAY = "2027-01-20";
    const CLAUDE_DAY = "2027-01-22";
    const [audioModel = "none"] = modelsStoppingOn(AUDIO_DAY);
    const [claudeModel = "none"] = modelsStoppingOn(CLAUDE_DAY);
    const nameOf = (modelId: string) => modelShutdownWordsOf({ modelId, date: SHUTDOWN_DAY }).model;
    const onModel = (model: string, name: string) =>
      monitorOn({ monitorId: `monitor_${name}`, name, ownModels: [model] });

    /** ACME with online evaluations a test can add to between two runs. */
    const worldWith = (...runs: MonitorModelRun[]) => ({
      runs,
      ...mailWorld({
        uses: usesOver({
          peers: {
            monitors: createApiFixture<MonitorApi>({ findEnabledOnModels: async () => runs }),
            modelProviders: modelProvidersWith({
              getExecutionProviders: async () => ({
                openai: providerRow(),
                anthropic: providerRow({ id: "provider_anthropic", provider: "anthropic" }),
              }),
            }),
          },
        }),
      }),
    });

    /** @scenario "One email names every model that shuts down within 14 days" */
    it("sends one email that gives each model its day, the earliest first", async () => {
      const { sent, recorded, runOn } = worldWith(
        onModel(claudeModel, "Alpha"),
        onModel(audioModel, "Beta"),
        onModel(STOPPING_MODEL, "Gamma"),
      );

      await runOn("2027-01-08");
      await runOn("2027-01-09");

      expect(addressesOf(sent)).toEqual(["ada@acme.test", "grace@acme.test"]);
      expect(sent[0]?.subject).toBe("Three models you use shut down from 14 January 2027");
      const html = sent[0]?.html ?? "";
      const inOrder = [
        `14 January 2027: ${nameOf(STOPPING_MODEL)}`,
        `20 January 2027: ${nameOf(audioModel)}`,
        `22 January 2027: ${nameOf(claudeModel)}`,
        ">Gamma<",
        ">Beta<",
        ">Alpha<",
      ].map((text) => html.indexOf(text));
      expect(inOrder).not.toContain(-1);
      expect(inOrder).toEqual(inOrder.toSorted((a, b) => a - b));
      expect(recorded).toHaveLength(1);
    });

    /** @scenario "The reminder names only the models of its day" */
    it("reminds of the model that is 3 days away and of no other", async () => {
      const { sent, runOn } = worldWith(
        onModel(STOPPING_MODEL, "Gamma"),
        onModel(claudeModel, "Alpha"),
      );

      await runOn("2027-01-08");
      await runOn("2027-01-11");

      expect(sent).toHaveLength(4);
      expect(sent[2]?.subject).toMatch(/^Reminder: OpenAI shuts down .+ on 14 January 2027$/);
      expect(sent[2]?.html).toContain("Gamma");
      expect(sent[2]?.html).not.toContain("Alpha");
    });

    /** @scenario "A reminder and a first email due on the same day are one email" */
    it("puts both in one email that is not called a reminder", async () => {
      const { sent, runs, runOn } = worldWith(onModel(STOPPING_MODEL, "Gamma"));

      await runOn("2026-12-31");
      runs.push(onModel(claudeModel, "Alpha"));
      await runOn("2027-01-11");

      expect(sent).toHaveLength(4);
      expect(sent[2]?.subject).toBe("Two models you use shut down from 14 January 2027");
      expect(sent[2]?.html).toContain("Gamma");
      expect(sent[2]?.html).toContain("Alpha");
    });

    /** @scenario "A model used later is told on its own" */
    it("names only the later model, and names it once", async () => {
      const { sent, runs, runOn, preview } = worldWith(onModel(STOPPING_MODEL, "Gamma"));

      await runOn("2026-12-31");
      runs.push(onModel(OTHER_STOPPING_MODEL, "Delta"));
      await runOn("2027-01-05");
      await runOn("2027-01-06");

      expect(sent).toHaveLength(4);
      expect(sent[2]?.subject).not.toContain("Reminder");
      expect(sent[2]?.html).toContain("Delta");
      expect(sent[2]?.html).not.toContain("Gamma");
      const { organizations } = await preview({ shutdownDate: SHUTDOWN_DAY });
      expect(organizations).toMatchObject([{ sentStages: ["first"], onlineEvaluations: 2 }]);
    });
  });

  describe("when sending fails after the email was recorded", () => {
    /** @scenario "A run that stops after recording an email does not send it again" */
    it("leaves it at that on the next pass", async () => {
      const gateway = { isDown: true };
      const { sent, recorded, runOn, findUnsent } = mailWorld({
        sendEmail: async () => {
          if (gateway.isDown) throw new Error("the gateway is down");
        },
      });

      await runOn("2026-12-31");
      gateway.isDown = false;
      await runOn("2027-01-01");

      expect(recorded).toHaveLength(1);
      expect(sent).toEqual([]);
      expect(findUnsent()).toMatchObject({ failed: 2, error: { message: "the gateway is down" } });
    });
  });

  describe("when the release flag is off", () => {
    /** @scenario "An organization without the release flag is not emailed" */
    it("sends and records nothing", async () => {
      const { sent, recorded, runOn } = mailWorld({ isReleased: false });

      await runOn("2026-12-31");

      expect([sent, recorded]).toEqual([[], []]);
    });

    /** @scenario "An organization without the release flag is not emailed" */
    it("emails only the organization that has it on", async () => {
      const other = projectOf({ id: "project_other", organizationId: "organization_other" });
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () => [monitorOn({ projectId: other.id }), monitorOn()],
      });
      const { recorded, runOn } = mailWorld({
        isReleased: ["organization_other"],
        uses: usesOver({ projects: [projectOf(), other], peers: { monitors } }),
      });

      await runOn("2026-12-31");

      expect(recorded.map(({ organizationId }) => organizationId)).toEqual(["organization_other"]);
    });
  });

  describe("when the deployment has no public address", () => {
    /** @scenario "A deployment without mail or a public address sends and records nothing" */
    it("sends and records nothing", async () => {
      const { sent, recorded, runOn } = mailWorld({ publicBaseUrl: "" });

      await runOn("2026-12-31");

      expect([sent, recorded]).toEqual([[], []]);
    });
  });

  describe("when the deployment has no mail gateway", () => {
    /** @scenario "A deployment without mail or a public address sends and records nothing" */
    it("sends and records nothing", async () => {
      const { sent, recorded, runOn } = mailWorld({ hasGateway: false });

      await runOn("2026-12-31");

      expect([sent, recorded]).toEqual([[], []]);
    });
  });

  describe("when the model is not called at its provider's own API", () => {
    /** @scenario "A model that is not called at its provider's own API is left out" */
    it.each(offVendor)("emails no one about a model called $called", async ({ row }) => {
      const modelProviders = modelProvidersWith({
        getExecutionProviders: async () => ({ openai: providerRow(row) }),
      });
      const { sent, runOn, findSkipped } = mailWorld({
        uses: usesOver({ peers: { modelProviders } }),
      });

      await runOn("2026-12-31");

      expect(sent).toEqual([]);
      expect(findSkipped()).toBeUndefined();
    });
  });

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

  describe("when a project has more names than a line shows", () => {
    /** @scenario "The names a line leaves out can be found in the list it links to" */
    it("shows five and links the count of the rest to the list", async () => {
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () =>
          Array.from({ length: 7 }, (_, index) =>
            monitorOn({ monitorId: `monitor_${index}`, name: `Check ${index}` }),
          ),
      });
      const { sent, runOn } = mailWorld({ uses: usesOver({ peers: { monitors } }) });

      await runOn("2026-12-31");

      expect(sent[0]?.html).toContain("Check 4");
      expect(sent[0]?.html).not.toContain("Check 5");
      expect(sent[0]?.html).toMatch(
        /and <a [^>]*href="https:\/\/app\.acme\.test\/support-agent\/online-evaluations"[^>]*>2 more</,
      );
    });
  });

  describe("when an online evaluation has no name", () => {
    /** @scenario "Something saved without a name is still listed" */
    it("lists it as unnamed, with its link", async () => {
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () => [monitorOn({ name: "" })],
      });
      const { sent, runOn } = mailWorld({ uses: usesOver({ peers: { monitors } }) });

      await runOn("2026-12-31");

      expect(sent[0]?.html).toMatch(/drawer\.monitorId=monitor_relevancy"[^>]*>Unnamed</);
    });
  });

  describe("when more projects use the model than the email details", () => {
    const projects = Array.from({ length: 23 }, (_, index) => {
      const number = String(index + 1).padStart(2, "0");
      return projectOf({
        id: `project_${number}`,
        name: `Agent ${number}`,
        slug: `agent-${number}`,
      });
    });

    /** @scenario "Every project that uses the model is named" */
    it("says to publish again when only one of the others has a workflow", async () => {
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () =>
          projects
            .slice(0, 22)
            .map(({ id }) => monitorOn({ monitorId: `monitor_${id}`, projectId: id })),
      });
      const workflow = { model: STOPPING_MODEL, workflowId: "workflow_1", name: "Refund check" };
      const workflows = createApiFixture<WorkflowApi>({
        findOnModels: async () => [{ ...workflow, projectId: "project_23" }],
      });
      const { sent, runOn } = mailWorld({
        uses: usesOver({ projects, peers: { monitors, workflows } }),
      });

      await runOn("2026-12-31");

      expect(sent[0]?.html).toContain("Publish a workflow again after you change it.");
    });

    /** @scenario "Every project that uses the model is named" */
    it("names the others too, each with a link", async () => {
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () =>
          projects.map(({ id }) => monitorOn({ monitorId: `monitor_${id}`, projectId: id })),
      });
      const { sent, runOn } = mailWorld({ uses: usesOver({ projects, peers: { monitors } }) });

      await runOn("2026-12-31");

      const html = sent[0]?.html ?? "";
      expect(projects.filter(({ name }) => !html.includes(name))).toEqual([]);
      expect(html).toContain("agent-20/online-evaluations");
      expect(html).not.toContain("agent-21/online-evaluations");
      for (const number of ["21", "22", "23"]) {
        expect(html).toContain(`href="https://app.acme.test/agent-${number}"`);
      }
    });
  });
});
