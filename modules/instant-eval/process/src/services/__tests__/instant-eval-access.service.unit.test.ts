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
  type InstantEvalPayerReader,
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

const PAYS: InstantEvalPayerReader = { mayRun: async () => true };
const PAYS_NOTHING: InstantEvalPayerReader = { mayRun: async () => false };
const LOUD_PAYERS: InstantEvalPayerReader = {
  mayRun: () => {
    throw new Error("the gate asked who pays");
  },
};

const NOT_OFF: InstantEvalHostedSwitchReader = { isHostedOff: async () => false };

function gate({
  isJudgeConfigured,
  flags = LOUD_FLAGS,
  projects = LOUD_PROJECTS,
  hostedPayers,
  hostedSwitch = NOT_OFF,
}: {
  isJudgeConfigured: () => boolean;
  flags?: InstantEvalFlagReader;
  projects?: InstantEvalProjectReader;
  hostedPayers: InstantEvalPayerReader | null;
  hostedSwitch?: InstantEvalHostedSwitchReader;
}) {
  return InstantEvalAccessService.create({
    hostedSwitch,
    flags,
    projects,
    isJudgeConfigured,
    hostedPayers,
  });
}

describe("given a deployment with no judge configured", () => {
  describe("when a project asks whether it may judge", () => {
    /** @scenario "An eval function is refused when the deployment has no classifier" */
    it("answers no without resolving the flag or reading the project", async () => {
      await expect(
        gate({ isJudgeConfigured: () => false, hostedPayers: null }).isEnabled({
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
        gate({ isJudgeConfigured: () => true, hostedPayers: null }).isEnabled({
          projectId: "project-1",
        }),
      ).rejects.toThrow(REACHED);
    });

    it("asks the flag for the project, carrying the organization it belongs to", async () => {
      const asked: { flagKey: string; target: Record<string, unknown> }[] = [];
      const enabled = await gate({
        isJudgeConfigured: () => true,
        hostedPayers: null,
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
        hostedPayers: null,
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
        hostedPayers: null,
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
        isJudgeConfigured: () => true,
        hostedPayers: null,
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
        isJudgeConfigured: () => true,
        hostedPayers: null,
        judge: { isAvailableForOrganization: async () => true },
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(true);
    });
  });
});

describe("given an organization on the hosted service with the release flag on", () => {
  const released: InstantEvalFlagReader = { isEnabled: async () => true };
  const inOrganization: InstantEvalProjectReader = {
    findOrganizationId: async () => "organization-1",
  };

  describe("when it is within its free allowance, or it is on a paid plan", () => {
    /** @scenario "A released organization on a paid plan keeps judging past its free allowance" */
    it("may judge, and no payment is required", async () => {
      const asked: string[] = [];
      const access = gate({
        isJudgeConfigured: () => true,
        flags: released,
        projects: inOrganization,
        hostedPayers: {
          mayRun: async (organizationId) => {
            asked.push(organizationId);
            return true;
          },
        },
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(true);
      await expect(access.isPaymentRequired({ projectId: "project-1" })).resolves.toBe(false);
      expect(asked[0]).toBe("organization-1");
    });
  });

  describe("when its free allowance is spent and nothing can be charged", () => {
    /** @scenario "A released organization past its free allowance with nothing to charge may not judge, and is told to pay" */
    it("may not judge, is still released, and payment is required", async () => {
      const access = gate({
        isJudgeConfigured: () => true,
        flags: released,
        projects: inOrganization,
        hostedPayers: PAYS_NOTHING,
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(true);
      await expect(access.isPaymentRequired({ projectId: "project-1" })).resolves.toBe(true);
    });
  });

  describe("when its project belongs to no organization", () => {
    it("may not judge, and nobody is asked to pay", async () => {
      const access = gate({
        isJudgeConfigured: () => true,
        flags: released,
        projects: { findOrganizationId: async () => undefined },
        hostedPayers: LOUD_PAYERS,
      });

      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isPaymentRequired({ projectId: "project-1" })).resolves.toBe(false);
    });
  });
});

describe("given an organization on the hosted service with the release flag off", () => {
  describe("when it pays, or does not", () => {
    /** @scenario "The release flag holds back every organization, whatever it pays" */
    it("may not judge, and is not asked to pay, so the popover offers a word with us", async () => {
      const access = gate({
        isJudgeConfigured: () => true,
        flags: { isEnabled: async () => false },
        projects: { findOrganizationId: async () => "organization-1" },
        hostedPayers: LOUD_PAYERS,
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isPaymentRequired({ projectId: "project-1" })).resolves.toBe(false);
    });
  });
});

describe("given an install off the hosted service, with the release flag on", () => {
  describe("when the project asks whether it is released", () => {
    /** @scenario "A self-hosted install is never asked to pay" */
    it("may judge from the flag, and is never asked to pay", async () => {
      const access = gate({
        isJudgeConfigured: () => true,
        flags: { isEnabled: async () => true },
        projects: { findOrganizationId: async () => "organization-1" },
        hostedPayers: null,
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(true);
      await expect(access.isPaymentRequired({ projectId: "project-1" })).resolves.toBe(false);
    });
  });
});

describe("given a self-hosted install that judges through LangWatch, with the release flag off", () => {
  const flagOff: InstantEvalFlagReader = { isEnabled: async () => false };
  const projects: InstantEvalProjectReader = { findOrganizationId: async () => "organization-1" };

  describe("when the organization's license names Instant Evals and no admin switched them off", () => {
    /** @scenario "A license that names Instant Evals releases them without the flag" */
    it("may judge, from the license", async () => {
      const access = InstantEvalAccessService.create({
        hostedSwitch: NOT_OFF,
        flags: flagOff,
        projects,
        judgesThroughConnect: true,
        isJudgeConfigured: () => true,
        hostedPayers: null,
        judge: { isAvailableForOrganization: async () => true },
      });

      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(true);
      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(true);
    });
  });

  describe("when the license does not name them and the release flag is on", () => {
    /** @scenario "The release flag does not release a self-hosted install without a license" */
    it("may not judge, without reading the flag", async () => {
      const access = InstantEvalAccessService.create({
        hostedSwitch: NOT_OFF,
        flags: LOUD_FLAGS,
        projects,
        judgesThroughConnect: true,
        isJudgeConfigured: () => true,
        hostedPayers: null,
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
        isJudgeConfigured: () => true,
        hostedPayers: null,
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
      isJudgeConfigured: () => false,
      hostedPayers: null,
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
        isJudgeConfigured: () => {
          throw new Error("the gate read the classifier");
        },
        hostedPayers: null,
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
    isJudgeConfigured: () => true,
    hostedPayers: null,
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

  describe("when it is released and pays", () => {
    /** @scenario "An organization with hosted switched off is not released, whatever it pays" */
    it("may not judge, is not asked to pay, and LangWatch's own model is not released", async () => {
      const asked: { projectId: string; organizationId: string }[] = [];
      const access = gate({
        isJudgeConfigured: () => true,
        flags: { isEnabled: async () => true },
        projects: inOrganization,
        hostedPayers: PAYS,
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
      await expect(access.isPaymentRequired({ projectId: "project-1" })).resolves.toBe(false);
      expect(asked[0]).toEqual({ projectId: "project-1", organizationId: "organization-1" });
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
        isJudgeConfigured: () => true,
        hostedPayers: null,
        judge: { isAvailableForOrganization: async () => true },
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(false);
      await expect(access.isReleased({ projectId: "project-1" })).resolves.toBe(false);
    });
  });

  describe("when the project's Instant Evals column is its own decision model, ready to run", () => {
    /** @scenario "An own decision model still runs for an organization with hosted switched off" */
    /** @scenario "An own decision model is never asked to pay" */
    it("may judge, without reading the hosted switch or who pays, while LangWatch's model stays unreleased", async () => {
      const ownModel = (hostedSwitch: InstantEvalHostedSwitchReader) =>
        InstantEvalAccessService.create({
          hostedSwitch,
          flags: { isEnabled: async () => true },
          projects: inOrganization,
          isJudgeConfigured: () => true,
          hostedPayers: LOUD_PAYERS,
          ownModels: { runsOnOwnModel: async () => true },
        });

      await expect(ownModel(LOUD_SWITCH).isEnabled({ projectId: "project-1" })).resolves.toBe(true);
      await expect(ownModel(LOUD_SWITCH).isReleased({ projectId: "project-1" })).resolves.toBe(
        true,
      );
      await expect(ownModel(OFF).isHostedReleased({ projectId: "project-1" })).resolves.toBe(false);
      await expect(
        ownModel(LOUD_SWITCH).isPaymentRequired({ projectId: "project-1" }),
      ).resolves.toBe(false);
    });
  });
});

describe("given an organization LangWatch did not switch its hosted model off for", () => {
  describe("when it is released and pays", () => {
    /** @scenario "With the hosted switch off for nobody, the flag and payment still decide" */
    it("may judge", async () => {
      const access = gate({
        isJudgeConfigured: () => true,
        flags: { isEnabled: async () => true },
        projects: { findOrganizationId: async () => "organization-1" },
        hostedPayers: PAYS,
      });

      await expect(access.isEnabled({ projectId: "project-1" })).resolves.toBe(true);
    });
  });
});
