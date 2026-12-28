/**
 * The offer and the switch, each peer stated rather than read.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */

import { describe, expect, it } from "vitest";

import {
  type InstantEvalOptInPeers,
  InstantEvalOptInService,
} from "../instant-eval-opt-in.service.ts";

function service(overrides: Partial<InstantEvalOptInPeers> = {}) {
  const recorded: { organizationId: string; userId: string }[] = [];
  const cleared: { organizationId: string }[] = [];
  const peers: InstantEvalOptInPeers = {
    findOrganizationId: async () => "organization-1",
    isSaas: () => true,
    judgeRoute: async () => "own_key",
    licenseStateOf: async () => ({ isEntitled: false, isSwitchedOn: false }),
    isEnterprisePlan: async () => false,
    mayManageOrganization: async () => true,
    isReleased: async () => false,
    isHostedReleased: async () => false,
    isHostedOff: async () => false,
    recordOptIn: async (input) => {
      recorded.push(input);
    },
    clearOptIn: async (input) => {
      cleared.push(input);
    },
    ...overrides,
  };
  return { optIns: InstantEvalOptInService.create({ peers }), recorded, cleared };
}

const asked = { projectId: "project-1", userId: "user-1" };

describe("given an organization on the hosted service that is not on an enterprise plan", () => {
  describe("when the popover asks what to offer a member who may manage the organization", () => {
    /** @scenario "A self-serve organization is offered the switch" */
    it("offers the switch", async () => {
      await expect(service().optIns.getAccess(asked)).resolves.toEqual({
        released: false,
        hostedReleased: false,
        offer: "enable",
        viaConnect: false,
      });
    });
  });

  describe("when the popover asks what to offer a member who may not", () => {
    /** @scenario "A member who may not throw the switch is told to ask an admin" */
    it("offers a word with an organization admin", async () => {
      const { optIns } = service({ mayManageOrganization: async () => false });
      await expect(optIns.getAccess(asked)).resolves.toMatchObject({ offer: "ask_admin" });
    });
  });

  describe("when a member throws the switch", () => {
    /** @scenario "Enable records the moment and the member, once" */
    it("records the member against the project's organization", async () => {
      const { optIns, recorded } = service();
      await expect(optIns.optIn(asked)).resolves.toEqual({
        released: true,
        hostedReleased: true,
        offer: "enable",
        viaConnect: false,
      });
      expect(recorded).toEqual([{ organizationId: "organization-1", userId: "user-1" }]);
    });
  });
});

describe("given a project released by its own decision model alone", () => {
  describe("when the explorer asks for its Instant Evals access", () => {
    /** @scenario "The popover reports LangWatch's model apart from an own one" */
    it("is released, and LangWatch's own model is not", async () => {
      const { optIns } = service({ isReleased: async () => true });
      await expect(optIns.getAccess(asked)).resolves.toMatchObject({
        released: true,
        hostedReleased: false,
      });
    });
  });
});

describe("given an organization on an enterprise plan", () => {
  describe("when the popover asks what to offer", () => {
    /** @scenario "An enterprise organization is offered a word with us" */
    it("offers a word with us, whatever the member may do", async () => {
      const { optIns } = service({
        isEnterprisePlan: async () => true,
        mayManageOrganization: () => {
          throw new Error("the member was asked");
        },
      });
      await expect(optIns.getAccess(asked)).resolves.toMatchObject({ offer: "contact_us" });
    });
  });

  describe("when a request tries to throw the switch anyway", () => {
    /** @scenario "The server refuses a switch the popover did not offer" */
    it("refuses it as not offered and records nothing", async () => {
      const { optIns, recorded } = service({ isEnterprisePlan: async () => true });
      await expect(optIns.optIn(asked)).rejects.toMatchObject({
        code: "instant_eval_opt_in_not_offered",
        meta: { deployment: "enterprise" },
        message:
          "LangWatch switches Instant Evals on for an enterprise plan. Contact us to get them.",
      });
      expect(recorded).toEqual([]);
    });
  });
});

describe("given a self-hosted install", () => {
  describe("when the popover asks what to offer", () => {
    /** @scenario "A self-hosted install is told why from its judge and its license, and the plan is not read" */
    it("names its license, its admin's switch, its connection or its operator", async () => {
      const offerOf = async (peers: Partial<InstantEvalOptInPeers>) => {
        const { optIns } = service({
          isSaas: () => false,
          judgeRoute: async () => "connect",
          isEnterprisePlan: () => {
            throw new Error("the plan was read");
          },
          ...peers,
        });
        return (await optIns.getAccess(asked)).offer;
      };
      const license = (isEntitled: boolean, isSwitchedOn: boolean) => ({
        licenseStateOf: async () => ({ isEntitled, isSwitchedOn }),
      });

      expect(await offerOf(license(false, false))).toBe("not_in_license");
      expect(await offerOf(license(true, false))).toBe("switched_off");
      expect(await offerOf(license(true, true))).toBe("not_connected");
      expect(await offerOf({ judgeRoute: async () => "disconnected" })).toBe("not_connected");
      expect(await offerOf({ judgeRoute: async () => "own_key" })).toBe("ask_operator");
      expect(await offerOf({ judgeRoute: async () => "off" })).toBe("ask_operator");
    });
  });

  describe("when a request tries to throw the switch anyway", () => {
    /** @scenario "The server refuses a switch the popover did not offer" */
    it("refuses it naming the license, or whoever runs an install with judging turned off", async () => {
      const { optIns, recorded } = service({ isSaas: () => false });
      await expect(optIns.optIn(asked)).rejects.toMatchObject({
        code: "instant_eval_opt_in_not_offered",
        meta: { deployment: "self_hosted" },
        message:
          "A self-hosted install gets Instant Evals from its license, or from whoever runs it when it has judging turned off, never from this switch. Contact us to add them to your license.",
      });
      expect(recorded).toEqual([]);
    });
  });

  describe("when the access read asks whether the install judges through LangWatch", () => {
    /** @scenario "A judgement that fails on an install judging through LangWatch names the addresses it needs" */
    it("says so only where its judge runs through Connect", async () => {
      const through = service({ isSaas: () => false, judgeRoute: async () => "connect" });
      await expect(through.optIns.getAccess(asked)).resolves.toMatchObject({ viaConnect: true });
      for (const route of ["off", "own_key", "disconnected"] as const) {
        const other = service({ isSaas: () => false, judgeRoute: async () => route });
        await expect(other.optIns.getAccess(asked)).resolves.toMatchObject({ viaConnect: false });
      }
    });
  });
});

describe("given the hosted service", () => {
  describe("when the access read asks whether it judges through LangWatch", () => {
    it("answers no without asking where its judge runs", async () => {
      const { optIns } = service({
        judgeRoute: () => {
          throw new Error("the judge route was read");
        },
      });
      await expect(optIns.getAccess(asked)).resolves.toMatchObject({ viaConnect: false });
    });
  });
});

describe("given a project deleted between the permission check and the read", () => {
  describe("when the popover asks what to offer", () => {
    it("refuses with the handled project not-found", async () => {
      const { optIns } = service({ findOrganizationId: async () => undefined });
      await expect(optIns.getAccess(asked)).rejects.toMatchObject({ code: "project_not_found" });
    });
  });
});

describe("given a self-serve organization LangWatch switched its hosted model off for", () => {
  describe("when the popover asks what to offer a member who may manage the organization", () => {
    /** @scenario "An organization with hosted switched off is offered no switch" */
    it("offers a word with us, never the switch, and LangWatch's model is not released", async () => {
      const switchReads: { projectId: string; organizationId: string }[] = [];
      const { optIns } = service({
        isHostedOff: async (input) => {
          switchReads.push(input);
          return true;
        },
      });
      await expect(optIns.getAccess(asked)).resolves.toEqual({
        released: false,
        hostedReleased: false,
        offer: "contact_us",
        viaConnect: false,
      });
      expect(switchReads).toEqual([{ projectId: "project-1", organizationId: "organization-1" }]);
    });
  });

  describe("when a member throws the switch anyway", () => {
    /** @scenario "The server refuses the switch for an organization with hosted switched off" */
    it("refuses it as not offered, names the own decision model and records nothing", async () => {
      const { optIns, recorded } = service({ isHostedOff: async () => true });
      await expect(optIns.optIn(asked)).rejects.toMatchObject({
        code: "instant_eval_opt_in_not_offered",
        meta: { deployment: "hosted_off" },
        message:
          "LangWatch's hosted model is turned off for this organization. Run Instant Evals on your own decision model: pick one in the Instant Evals column of Default models.",
      });
      expect(recorded).toEqual([]);
    });
  });
});

describe("given a self-hosted install whose organization is named by the hosted switch", () => {
  it("is told its own reason, and the hosted switch is not read", async () => {
    const { optIns } = service({
      isSaas: () => false,
      judgeRoute: async () => "off",
      isHostedOff: () => {
        throw new Error("the hosted switch was read");
      },
    });
    await expect(optIns.getAccess(asked)).resolves.toMatchObject({
      offer: "ask_operator",
    });
  });
});

describe("given a self-hosted install the checkup asks about", () => {
  describe("when it asks an organization's judge access", () => {
    /** @scenario "A self-hosted organization's judge access is available, or the one reason the popover names" */
    it("answers available only where the judge runs through Connect for it, else the popover's reason", async () => {
      const accessOf = async (peers: Partial<InstantEvalOptInPeers>) => {
        const { optIns } = service({
          isSaas: () => false,
          judgeRoute: async () => "connect",
          findOrganizationId: () => {
            throw new Error("a project was read");
          },
          mayManageOrganization: () => {
            throw new Error("a member was read");
          },
          isHostedReleased: () => {
            throw new Error("a project was read");
          },
          ...peers,
        });
        return optIns.getSelfHostedJudgeAccess({ organizationId: "organization-1" });
      };
      const license = (isEntitled: boolean, isSwitchedOn: boolean) => ({
        licenseStateOf: async () => ({ isEntitled, isSwitchedOn }),
      });
      const on = license(true, true);

      expect(await accessOf(on)).toBe("available");
      expect(await accessOf(license(false, false))).toBe("not_in_license");
      expect(await accessOf(license(true, false))).toBe("switched_off");
      expect(await accessOf({ ...on, judgeRoute: async () => "disconnected" })).toBe(
        "not_connected",
      );
      expect(await accessOf({ ...on, judgeRoute: async () => "own_key" })).toBe("ask_operator");
      expect(await accessOf({ ...on, judgeRoute: async () => "off" })).toBe("ask_operator");
    });
  });
});

describe("given a self-serve organization that switched Instant Evals on", () => {
  describe("when an organization admin switches them off in Settings", () => {
    /** @scenario "Switching Instant Evals off in Settings withdraws the organization's consent" */
    it("clears the organization's record and answers the access read again", async () => {
      const { optIns, cleared } = service();
      await expect(optIns.optOut(asked)).resolves.toEqual({
        released: false,
        hostedReleased: false,
        offer: "enable",
        viaConnect: false,
      });
      expect(cleared).toEqual([{ organizationId: "organization-1" }]);
    });
  });
});

describe("given the switch decides nothing for the organization", () => {
  describe.each([
    ["a self-hosted install", { isSaas: () => false }, "self_hosted"],
    ["an enterprise plan", { isEnterprisePlan: async () => true }, "enterprise"],
    ["LangWatch's hosted model switched off", { isHostedOff: async () => true }, "hosted_off"],
  ] as const)(
    "when a request tries to switch Instant Evals off on %s",
    (_case, overrides, deployment) => {
      /** @scenario "Switching Instant Evals off in Settings withdraws the organization's consent" */
      it("is refused as not offered, the way switching on is, and nothing is cleared", async () => {
        const { optIns, cleared } = service(overrides);
        await expect(optIns.optOut(asked)).rejects.toMatchObject({
          code: "instant_eval_opt_in_not_offered",
          meta: { deployment },
        });
        expect(cleared).toEqual([]);
      });
    },
  );
});

describe("given a credential reads the project's Instant Evals status", () => {
  describe.each([
    ["a self-serve organization that switched them on", {}, true, "on"],
    ["a self-serve organization that has not", {}, false, "off"],
    ["an enterprise organization", { isEnterprisePlan: async () => true }, true, "not_offered"],
    [
      "an organization with LangWatch's hosted model switched off",
      { isHostedOff: async () => true },
      false,
      "not_offered",
    ],
    ["a self-hosted install", { isSaas: () => false }, true, "not_offered"],
  ] as const)("when it is %s", (_case, overrides, hostedReleased, organizationSwitch) => {
    /** @scenario "The API reads the project's Instant Evals status without a member" */
    it(`names the organization's switch ${organizationSwitch}, and never asks about a member`, async () => {
      const mayManageOrganization = async () => {
        throw new Error("a credential has no member to ask");
      };
      const { optIns } = service({
        ...overrides,
        mayManageOrganization,
        isReleased: async () => hostedReleased,
        isHostedReleased: async () => hostedReleased,
      });
      await expect(optIns.getStatus({ projectId: "project-1" })).resolves.toEqual({
        released: hostedReleased,
        hostedReleased,
        organizationSwitch,
      });
    });
  });
});

describe("given the search bar asks whether the organization turns Instant Evals on itself", () => {
  /** @scenario "A sentence that would have been an Instant Eval is still recognised while they are off" */
  it.each([
    ["a self-serve organization on the hosted service", {}, true],
    ["an enterprise organization", { isEnterprisePlan: async () => true }, false],
    ["hosted switched off", { isHostedOff: async () => true }, false],
    ["a self-hosted install", { isSaas: () => false }, false],
    ["a project with no organization", { findOrganizationId: async () => undefined }, false],
  ] as const)("answers for %s", async (_case, overrides, expected) => {
    const { optIns } = service(overrides);
    await expect(optIns.offersSwitch({ projectId: "project-1" })).resolves.toBe(expected);
  });
});
