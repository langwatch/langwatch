/**
 * The popover's offer, each peer stated rather than read.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */

import { describe, expect, it } from "vitest";

import {
  type InstantEvalOptInPeers,
  InstantEvalOptInService,
} from "../instant-eval-opt-in.service.ts";

function service(overrides: Partial<InstantEvalOptInPeers> = {}) {
  const peers: InstantEvalOptInPeers = {
    findOrganizationId: async () => "organization-1",
    isSaas: () => true,
    judgeRoute: async () => "own_key",
    licenseStateOf: async () => ({ isEntitled: false, isSwitchedOn: false }),
    isReleased: async () => false,
    isHostedReleased: async () => false,
    isPaymentRequired: async () => false,
    ...overrides,
  };
  return { optIns: InstantEvalOptInService.create({ peers }) };
}

const asked = { projectId: "project-1" };

describe("given a released organization on the hosted service that can't pay", () => {
  describe("when the popover asks what to offer", () => {
    /** @scenario "A released organization past its free allowance with nothing to charge may not judge, and is told to pay" */
    it("is not released, and is offered a paid plan", async () => {
      const { optIns } = service({
        isReleased: async () => true,
        isHostedReleased: async () => true,
        isPaymentRequired: async () => true,
      });
      await expect(optIns.getAccess(asked)).resolves.toEqual({
        released: false,
        hostedReleased: true,
        offer: "payment_required",
        viaConnect: false,
      });
    });
  });
});

describe("given a released organization on the hosted service within its allowance or billed by the meter", () => {
  describe("when the explorer asks for its Instant Evals access", () => {
    /** @scenario "A released organization the meter bills may judge past its free allowance" */
    it("is released", async () => {
      const { optIns } = service({
        isReleased: async () => true,
        isHostedReleased: async () => true,
      });
      await expect(optIns.getAccess(asked)).resolves.toMatchObject({
        released: true,
        hostedReleased: true,
      });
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

describe("given a project the release flag holds back on the hosted service", () => {
  describe("when the popover asks what to offer", () => {
    /** @scenario "The release flag holds back every organization, whatever it pays" */
    it("offers a word with us", async () => {
      await expect(service().optIns.getAccess(asked)).resolves.toMatchObject({
        released: false,
        offer: "contact_us",
      });
    });
  });
});

describe("given a self-hosted install", () => {
  describe("when the popover asks what to offer", () => {
    /** @scenario "A self-hosted install is told why from its judge and its license, and is never asked to pay" */
    it("names its license, its admin's switch, its connection or its operator", async () => {
      const offerOf = async (peers: Partial<InstantEvalOptInPeers>) => {
        const { optIns } = service({
          isSaas: () => false,
          judgeRoute: async () => "connect",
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

describe("given an organization LangWatch switched its hosted model off for", () => {
  describe("when the popover asks what to offer", () => {
    /** @scenario "An organization with hosted switched off is offered an own decision model, never payment" */
    it("offers a word with us, never payment, and LangWatch's model is not released", async () => {
      await expect(service().optIns.getAccess(asked)).resolves.toEqual({
        released: false,
        hostedReleased: false,
        offer: "contact_us",
        viaConnect: false,
      });
    });
  });
});

describe("given a self-hosted install", () => {
  it("is told its own reason, never payment", async () => {
    const { optIns } = service({
      isSaas: () => false,
      judgeRoute: async () => "off",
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
