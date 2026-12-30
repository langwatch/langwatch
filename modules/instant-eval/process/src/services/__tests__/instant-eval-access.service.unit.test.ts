/**
 * The gate: two conditions, and the one that costs nothing is checked first.
 * Both tests state the deployment's configuration rather than reading it.
 * @see specs/lwql/eval-functions.feature
 */

import { describe, expect, it } from "vitest";

import {
  type InstantEvalFlagReader,
  type InstantEvalHostedSwitchReader,
  InstantEvalAccessService,
  type InstantEvalOptInReader,
  type InstantEvalPlanReader,
  type InstantEvalProjectReader,
} from "../instant-eval-access.service.ts";

const REACHED = "the gate read the project";

/** A project reader that fails loudly, so a reach for it is observable. */
const LOUD_PROJECTS: InstantEvalProjectReader = {
  findOrganizationId: () => {
    throw new Error(REACHED);
  },
};

const LOUD_FLAGS: InstantEvalFlagReader = {
  isEnabled: () => {
    throw new Error("the gate resolved the flag");
  },
};

const NEVER_OPTED_IN: InstantEvalOptInReader = { isOptedIn: async () => false };

const NOT_OFF: InstantEvalHostedSwitchReader = { isHostedOff: async () => false };

function gate({
  isJudgeConfigured,
  flags = LOUD_FLAGS,
  projects = LOUD_PROJECTS,
  optIns = NEVER_OPTED_IN,
  hostedPlans,
  hostedSwitch = NOT_OFF,
}: {
  isJudgeConfigured: () => boolean;
  flags?: InstantEvalFlagReader;
  projects?: InstantEvalProjectReader;
  optIns?: InstantEvalOptInReader;
  hostedPlans: InstantEvalPlanReader | null;
  hostedSwitch?: InstantEvalHostedSwitchReader;
}) {
  return InstantEvalAccessService.create({
    hostedSwitch,
    flags,
    projects,
    optIns,
    isJudgeConfigured,
    hostedPlans,
  });
}

describe("given a deployment with no judge configured", () => {
  describe("when a project asks whether it may judge", () => {
    /** @scenario "An eval function is refused when the deployment has no classifier" */
    it("answers no without resolving the flag or reading the project", async () => {
      await expect(
        gate({ isJudgeConfigured: () => false, hostedPlans: null }).isEnabled({
          projectId: "project-1",
        }),
      ).resolves.toBe(false);
    });
  });
});

describe("given a deployment with a judge configured", () => {
  describe("when a project asks whether it may judge", () => {
    it("goes on to the flag, which needs the project's organization", async () => {
      await expect(
        gate({ isJudgeConfigured: () => true, hostedPlans: null }).isEnabled({
          projectId: "project-1",
        }),
      ).rejects.toThrow(REACHED);
    });

    it("asks the flag for the project, carrying the organization it belongs to", async () => {
      const asked: { flagKey: string; target: Record<string, unknown> }[] = [];
      const enabled = await gate({
        isJudgeConfigured: () => true,
        hostedPlans: null,
        projects: { findOrganizationId: async () => "organization-1" },
        flags: {
          isEnabled: async (flagKey, target) => {
            asked.push({ flagKey, target });
            return true;
          },
        },
      }).isEnabled({ projectId: "project-1" });

      expect(enabled).toBe(true);
      expect(asked).toEqual([
        {
          flagKey: "release_instant_evals",
          target: { kind: "project", projectId: "project-1", organizationId: "organization-1" },
        },
      ]);
    });

    it("asks without an organization for a project that belongs to none", async () => {
      const targets: Record<string, unknown>[] = [];
      await gate({
        isJudgeConfigured: () => true,
        projects: { findOrganizationId: async () => undefined },
        hostedPlans: null,
        flags: {
          isEnabled: async (_flagKey, target) => {
            targets.push(target);
            return false;
          },
        },
      }).isEnabled({ projectId: "project-1" });

      expect(targets).toEqual([{ kind: "project", projectId: "project-1" }]);
    });
  });

  describe("when the product decision alone is asked", () => {
    it("answers the flag whether or not a judge is configured", async () => {
      const released = gate({
        isJudgeConfigured: () => false,
        hostedPlans: null,
        projects: { findOrganizationId: async () => undefined },
        flags: { isEnabled: async () => true },
      });

      await expect(released.isReleased({ projectId: "project-1" })).resolves.toBe(true);
      await expect(released.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
    });
  });
});

describe("given a judge that judges for some organizations and not others", () => {
  const released: InstantEvalFlagReader = { isEnabled: async () => true };
  const projects: InstantEvalProjectReader = { findOrganizationId: async () => "organization-1" };

  describe("when the project's organization has not switched hosted judging on", () => {
    /** @scenario "An install with the service off publishes eval functions as unavailable" */
    it("answers no, so the eval functions read as unavailable rather than skipped", async () => {
      const asked: string[] = [];
      const access = InstantEvalAccessService.create({
        hostedSwitch: NOT_OFF,
        flags: released,
        projects,
        optIns: NEVER_OPTED_IN,
        isJudgeConfigured: () => true,
        hostedPlans: null,
        judge: {
          isAvailableForOrganization: async (organizationId) => {
            asked.push(organizationId);
            return false;
          },
        },
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(true);
      expect(asked).toEqual(["organization-1"]);
    });
  });

  describe("when the organization has it on", () => {
    it("goes on to the release flag", async () => {
      const access = InstantEvalAccessService.create({
        hostedSwitch: NOT_OFF,
        flags: released,
        projects,
        optIns: NEVER_OPTED_IN,
        isJudgeConfigured: () => true,
        hostedPlans: null,
        judge: { isAvailableForOrganization: async () => true },
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(true);
    });
  });
});

describe("given a self-serve organization on the hosted service", () => {
  const selfServe: InstantEvalPlanReader = { isEnterprisePlan: async () => false };
  const inOrganization: InstantEvalProjectReader = {
    findOrganizationId: async () => "organization-1",
  };

  describe("when it switched Instant Evals on and the release flag is off", () => {
    /** @scenario "An organization that switched itself on is judged without the flag" */
    it("may judge, from the organization's switch", async () => {
      const asked: string[] = [];
      const released = await gate({
        isJudgeConfigured: () => true,
        flags: { isEnabled: async () => false },
        projects: inOrganization,
        hostedPlans: selfServe,
        optIns: {
          isOptedIn: async (organizationId) => {
            asked.push(organizationId);
            return true;
          },
        },
      }).isEnabled({ projectId: "project-1" });

      expect(released).toBe(true);
      expect(asked).toEqual(["organization-1"]);
    });
  });

  describe("when it has not switched Instant Evals on and the release flag is on", () => {
    /** @scenario "The release flag does not release a self-serve organization that never switched itself on" */
    it("may not judge, and the flag is not read", async () => {
      const access = gate({
        isJudgeConfigured: () => true,
        projects: inOrganization,
        hostedPlans: selfServe,
      });

      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
    });
  });

  describe("when its project belongs to no organization", () => {
    it("may not judge, with no plan to read", async () => {
      await expect(
        gate({
          isJudgeConfigured: () => true,
          projects: { findOrganizationId: async () => undefined },
          hostedPlans: {
            isEnterprisePlan: () => {
              throw new Error("the gate read the plan");
            },
          },
        }).isReleased({ projectId: "project-1" }),
      ).resolves.toBe(false);
    });
  });
});

describe("given an enterprise organization on the hosted service", () => {
  const enterprise: InstantEvalPlanReader = { isEnterprisePlan: async () => true };
  const inOrganization: InstantEvalProjectReader = {
    findOrganizationId: async () => "organization-1",
  };
  const LOUD_OPT_INS: InstantEvalOptInReader = {
    isOptedIn: () => {
      throw new Error("the gate read the switch");
    },
  };

  describe("when the release flag is on for the project", () => {
    /** @scenario "The release flag releases an enterprise organization" */
    it("may judge, without reading the organization's switch", async () => {
      await expect(
        gate({
          isJudgeConfigured: () => true,
          flags: { isEnabled: async () => true },
          projects: inOrganization,
          hostedPlans: enterprise,
          optIns: LOUD_OPT_INS,
        }).isReleased({ projectId: "project-1" }),
      ).resolves.toBe(true);
    });
  });

  describe("when the release flag is off and its switch was thrown earlier", () => {
    /** @scenario "A switch thrown before an organization moved to an enterprise plan no longer counts" */
    it("may not judge", async () => {
      await expect(
        gate({
          isJudgeConfigured: () => true,
          flags: { isEnabled: async () => false },
          projects: inOrganization,
          hostedPlans: enterprise,
          optIns: LOUD_OPT_INS,
        }).isReleased({ projectId: "project-1" }),
      ).resolves.toBe(false);
    });
  });
});

describe("given an install off the hosted service, with the release flag on", () => {
  describe("when the project asks whether it is released", () => {
    it("may judge from the flag, without reading the organization's switch", async () => {
      await expect(
        gate({
          isJudgeConfigured: () => true,
          flags: { isEnabled: async () => true },
          projects: { findOrganizationId: async () => "organization-1" },
          hostedPlans: null,
          optIns: {
            isOptedIn: () => {
              throw new Error("the gate read the switch");
            },
          },
        }).isReleased({ projectId: "project-1" }),
      ).resolves.toBe(true);
    });
  });
});

describe("given a self-hosted install that judges through LangWatch, with the release flag off", () => {
  const flagOff: InstantEvalFlagReader = { isEnabled: async () => false };
  const projects: InstantEvalProjectReader = { findOrganizationId: async () => "organization-1" };
  const LOUD_OPT_INS: InstantEvalOptInReader = {
    isOptedIn: () => {
      throw new Error("the gate read the switch");
    },
  };

  describe("when the organization's license names Instant Evals and no admin switched them off", () => {
    /** @scenario "A license that names Instant Evals releases them without the flag" */
    it("may judge, from the license, without reading the organization's switch", async () => {
      const access = InstantEvalAccessService.create({
        hostedSwitch: NOT_OFF,
        flags: flagOff,
        projects,
        judgesThroughConnect: true,
        optIns: LOUD_OPT_INS,
        isJudgeConfigured: () => true,
        hostedPlans: null,
        judge: { isAvailableForOrganization: async () => true },
      });

      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(true);
      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(true);
    });
  });

  describe("when the license does not name them and the release flag is on", () => {
    /** @scenario "The release flag does not release a self-hosted install without a license" */
    it("may not judge, without reading the flag or the organization's switch", async () => {
      const access = InstantEvalAccessService.create({
        hostedSwitch: NOT_OFF,
        flags: LOUD_FLAGS,
        projects,
        judgesThroughConnect: true,
        optIns: LOUD_OPT_INS,
        isJudgeConfigured: () => true,
        hostedPlans: null,
        judge: { isAvailableForOrganization: async () => false },
      });

      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
    });
  });

  describe("when the license names them but an admin switched them off", () => {
    /** @scenario "An admin who switched hosted judging off keeps it off" */
    it("may not judge", async () => {
      const access = InstantEvalAccessService.create({
        hostedSwitch: NOT_OFF,
        flags: flagOff,
        projects,
        judgesThroughConnect: true,
        optIns: NEVER_OPTED_IN,
        isJudgeConfigured: () => true,
        hostedPlans: null,
        judge: { isAvailableForOrganization: async () => false },
      });

      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
    });
  });
});

describe("given a self-hosted install with no license, no classifier and the release flag off", () => {
  const unlicensed = ({ runsOnOwnModel }: { runsOnOwnModel: boolean }) =>
    InstantEvalAccessService.create({
      hostedSwitch: NOT_OFF,
      flags: { isEnabled: async () => false },
      projects: { findOrganizationId: async () => "organization-1" },
      judgesThroughConnect: true,
      optIns: NEVER_OPTED_IN,
      isJudgeConfigured: () => false,
      hostedPlans: null,
      judge: { isAvailableForOrganization: async () => false },
      ownModels: { runsOnOwnModel: async () => runsOnOwnModel },
    });

  describe("when the project's Instant Evals column is its own decision model, ready to run", () => {
    /** @scenario "An own decision model releases Instant Evals without the flag or a license" */
    it("may judge, while LangWatch's own model stays unreleased", async () => {
      const access = InstantEvalAccessService.create({
        hostedSwitch: NOT_OFF,
        flags: LOUD_FLAGS,
        projects: { findOrganizationId: async () => "organization-1" },
        judgesThroughConnect: true,
        optIns: NEVER_OPTED_IN,
        isJudgeConfigured: () => {
          throw new Error("the gate read the classifier");
        },
        hostedPlans: null,
        judge: {
          isAvailableForOrganization: () => {
            throw new Error("the gate read the license");
          },
        },
        ownModels: { runsOnOwnModel: async () => true },
      });

      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(true);
      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(true);
      await expect(
        unlicensed({ runsOnOwnModel: true }).isHostedReleased({ projectId: "project-1" }),
      ).resolves.toBe(false);
    });
  });

  describe("when its own decision model has no usable key", () => {
    /** @scenario "An own decision model that cannot run releases nothing" */
    it("may not judge", async () => {
      const access = unlicensed({ runsOnOwnModel: false });

      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
    });
  });
});

/** A development checkout with no classifier: it judges, but not through LangWatch. */
function devCheckout({ flagOn }: { flagOn: boolean }) {
  return InstantEvalAccessService.create({
    hostedSwitch: NOT_OFF,
    flags: { isEnabled: async () => flagOn },
    projects: { findOrganizationId: async () => "organization-1" },
    judgesThroughConnect: false,
    optIns: NEVER_OPTED_IN,
    isJudgeConfigured: () => true,
    hostedPlans: null,
    judge: {
      isAvailableForOrganization: () => {
        throw new Error("the gate read the license");
      },
    },
  });
}

describe("given a development checkout", () => {
  describe("when the project asks whether it may judge", () => {
    /** @scenario "A development checkout waits for the release flag" */
    it("is released with the flag on, and the license is not read", async () => {
      const access = devCheckout({ flagOn: true });

      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(true);
    });

    /** @scenario "A development checkout waits for the release flag" */
    it("is not released with the flag off, and the license is not read", async () => {
      const access = devCheckout({ flagOn: false });

      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(false);
    });
  });
});

describe("given an organization LangWatch switched its hosted model off for", () => {
  const OFF: InstantEvalHostedSwitchReader = { isHostedOff: async () => true };
  const inOrganization: InstantEvalProjectReader = {
    findOrganizationId: async () => "organization-1",
  };
  const LOUD_SWITCH: InstantEvalHostedSwitchReader = {
    isHostedOff: () => {
      throw new Error("the gate read the hosted switch");
    },
  };

  describe("when it is a self-serve organization that switched Instant Evals on", () => {
    /** @scenario "A self-serve organization with hosted switched off is not released by its own switch" */
    it("may not judge, and LangWatch's own model is not released", async () => {
      const asked: { projectId: string; organizationId: string }[] = [];
      const access = gate({
        isJudgeConfigured: () => true,
        projects: inOrganization,
        hostedPlans: { isEnterprisePlan: async () => false },
        optIns: { isOptedIn: async () => true },
        hostedSwitch: {
          isHostedOff: async (input) => {
            asked.push(input);
            return true;
          },
        },
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isHostedReleased({ projectId: "project-1" })).resolves.toBe(false);
      expect(asked[0]).toEqual({ projectId: "project-1", organizationId: "organization-1" });
    });
  });

  describe("when it is an enterprise organization with the release flag on", () => {
    /** @scenario "An enterprise organization with hosted switched off is not released by the release flag" */
    it("may not judge, and LangWatch's own model is not released", async () => {
      const access = gate({
        isJudgeConfigured: () => true,
        flags: { isEnabled: async () => true },
        projects: inOrganization,
        hostedPlans: { isEnterprisePlan: async () => true },
        hostedSwitch: OFF,
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isHostedReleased({ projectId: "project-1" })).resolves.toBe(false);
    });
  });

  describe("when it is a self-hosted install whose license names Instant Evals", () => {
    /** @scenario "An install judging through LangWatch with hosted switched off is not released by its license" */
    it("may not judge", async () => {
      const access = InstantEvalAccessService.create({
        hostedSwitch: OFF,
        flags: { isEnabled: async () => true },
        projects: inOrganization,
        judgesThroughConnect: true,
        optIns: NEVER_OPTED_IN,
        isJudgeConfigured: () => true,
        hostedPlans: null,
        judge: { isAvailableForOrganization: async () => true },
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(false);
    });
  });

  describe("when the project's Instant Evals column is its own decision model, ready to run", () => {
    /** @scenario "An own decision model still runs for an organization with hosted switched off" */
    it("may judge, without reading the hosted switch, while LangWatch's model stays unreleased", async () => {
      const ownModel = (hostedSwitch: InstantEvalHostedSwitchReader) =>
        InstantEvalAccessService.create({
          hostedSwitch,
          flags: { isEnabled: async () => true },
          projects: inOrganization,
          optIns: { isOptedIn: async () => true },
          isJudgeConfigured: () => true,
          hostedPlans: { isEnterprisePlan: async () => false },
          ownModels: { runsOnOwnModel: async () => true },
        });

      await expect(ownModel(LOUD_SWITCH).isEnabled({ projectId: "project-1" })).resolves.toBe(true);
      await expect(ownModel(LOUD_SWITCH).isReleased({ projectId: "project-1" })).resolves.toBe(
        true,
      );
      await expect(ownModel(OFF).isHostedReleased({ projectId: "project-1" })).resolves.toBe(false);
    });
  });
});

describe("given a self-serve organization LangWatch did not switch its hosted model off for", () => {
  describe("when it switched Instant Evals on", () => {
    /** @scenario "With the hosted switch off for nobody, the plan still decides" */
    it("may judge, from its own switch", async () => {
      const access = gate({
        isJudgeConfigured: () => true,
        projects: { findOrganizationId: async () => "organization-1" },
        hostedPlans: { isEnterprisePlan: async () => false },
        optIns: { isOptedIn: async () => true },
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(true);
    });
  });
});

describe("given a project Instant Evals are not released to", () => {
  const projects: InstantEvalProjectReader = { findOrganizationId: async () => "org-1" };
  const plan = (isEnterprise: boolean): InstantEvalPlanReader => ({
    isEnterprisePlan: async () => isEnterprise,
  });

  describe("when the refusal asks who could release them", () => {
    /** @scenario "A project Instant Evals are not switched on for is told who switches them on" */
    it("answers hosted_off first, then self_hosted, enterprise or self_serve", async () => {
      const off: InstantEvalHostedSwitchReader = { isHostedOff: async () => true };
      const ask = (options: Partial<Parameters<typeof gate>[0]>) =>
        gate({
          isJudgeConfigured: () => true,
          hostedPlans: plan(false),
          projects,
          ...options,
        }).unreleasedAs({ projectId: "project-1" });

      await expect(ask({ hostedSwitch: off })).resolves.toBe("hosted_off");
      await expect(ask({ hostedPlans: null })).resolves.toBe("self_hosted");
      await expect(ask({ hostedPlans: plan(true) })).resolves.toBe("enterprise");
      await expect(ask({})).resolves.toBe("self_serve");
    });
  });
});
