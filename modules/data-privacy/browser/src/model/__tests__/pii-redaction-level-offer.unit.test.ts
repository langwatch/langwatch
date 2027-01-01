/**
 * The organization PII level picker's pure parts: the price billing charges, read as copy, and
 * the organization rule rewritten at a new level.
 * Spec: modules/data-privacy/specs/pii-redaction-level-picker.feature
 */

import type { DataPrivacyRule } from "@langwatch/data-privacy-contract";
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { describe, expect, it } from "vitest";

import {
  levelChangeConfirmation,
  levelChangeStep,
  modelAcceptanceOf,
  organizationPiiLevel,
  organizationRule,
  piiRedactionModelOfferOf,
  piiRedactionModelPriceIn,
  piiRedactionModelPriceUnit,
  PII_LEVEL_STEP_WAITING,
  ruleSaveStep,
  strictFallbackNote,
  STRICT_RULE_BASED_NOTES,
  switchToModelConfirmation,
  switchToModelStep,
  withOrganizationPiiLevel,
} from "../pii-redaction-level-offer.ts";

type Licence = Parameters<typeof piiRedactionModelOfferOf>[0]["licence"];
const readPrice = async () => {};

describe("given the deployment and the PII redaction model flags", () => {
  describe("when the deployment is self-hosted", () => {
    const selfHosted = ({
      licence,
      modelFlag,
      mayManageLicence = true,
      rulesHidingNames,
    }: {
      licence: Licence;
      modelFlag: boolean | undefined;
      mayManageLicence?: boolean;
      rulesHidingNames?: number | undefined;
    }) =>
      piiRedactionModelOfferOf({
        isSaaS: false,
        modelFlag,
        freeFlag: false,
        splitFlag: true,
        licence,
        mayManageLicence,
        rulesHidingNames,
        currency: "USD",
        readPrice,
      });

    /** @scenario The Strict offer on a self-hosted deployment follows the license and the model flag */
    it("offers the model, never priced, only with an Enterprise licence and the flag on", () => {
      expect(selfHosted({ licence: "enterprise", modelFlag: true })).toEqual({
        kind: "model",
        free: true,
        split: false,
        licensed: true,
      });
    });

    it("says how to turn the model on with the licence and no flag", () => {
      expect(selfHosted({ licence: "enterprise", modelFlag: false })).toEqual({
        kind: "rule-based",
        note: "turn-on",
      });
    });

    it("advertises the licence without it, whatever the flag says", () => {
      expect(selfHosted({ licence: "none", modelFlag: true })).toEqual({
        kind: "rule-based",
        note: "licence",
        activate: true,
        namesLocked: false,
      });
      expect(selfHosted({ licence: "none", modelFlag: false })).toEqual({
        kind: "rule-based",
        note: "licence",
        activate: true,
        namesLocked: false,
      });
    });

    /** @scenario "The self-hosted rule drawer asks for no license once a rule hides names" */
    it.each([
      { rulesHidingNames: undefined, namesLocked: false },
      { rulesHidingNames: 0, namesLocked: true },
      { rulesHidingNames: 1, namesLocked: false },
    ])("locks names: $namesLocked, at $rulesHidingNames rules hiding them", (at) => {
      const offer = selfHosted({
        licence: "none",
        modelFlag: false,
        rulesHidingNames: at.rulesHidingNames,
      });

      expect(offer).toMatchObject({ note: "licence", namesLocked: at.namesLocked });
    });

    it("links the advert to activating a licence only for a reader who may manage it", () => {
      expect(selfHosted({ licence: "none", modelFlag: true, mayManageLicence: false })).toEqual({
        kind: "rule-based",
        note: "licence",
        activate: false,
        namesLocked: false,
      });
    });

    it("offers nothing while the plan is not answered yet or cannot be read", () => {
      expect(selfHosted({ licence: "loading", modelFlag: true })).toBeNull();
      expect(selfHosted({ licence: "unknown", modelFlag: true })).toBeNull();
    });

    it("offers nothing with the licence while the model flag is not answered yet", () => {
      expect(selfHosted({ licence: "enterprise", modelFlag: undefined })).toBeNull();
    });

    it("never names LangWatch Cloud in a self-hosted note, and spells license as the app does", () => {
      for (const note of Object.values(STRICT_RULE_BASED_NOTES)) {
        expect(note).not.toMatch(/cloud/i);
        expect(note).not.toMatch(/licence/i);
      }
    });
  });

  describe("when the deployment is LangWatch Cloud", () => {
    it("offers the model only with the flag, priced unless the organization is free", () => {
      const cloud = ({
        modelFlag,
        freeFlag,
        splitFlag = false,
      }: {
        modelFlag: boolean | undefined;
        freeFlag: boolean;
        splitFlag?: boolean;
      }) =>
        piiRedactionModelOfferOf({
          isSaaS: true,
          modelFlag,
          freeFlag,
          splitFlag,
          licence: "none",
          mayManageLicence: true,
          currency: "USD",
          readPrice,
        });
      expect(cloud({ modelFlag: undefined, freeFlag: true })).toBeNull();
      expect(cloud({ modelFlag: false, freeFlag: true })).toEqual({
        kind: "rule-based",
        note: "cloud",
      });
      expect(cloud({ modelFlag: true, freeFlag: false })).toEqual({
        kind: "model",
        free: false,
        split: false,
        currency: "USD",
      });
      expect(cloud({ modelFlag: true, freeFlag: true })).toEqual({
        kind: "model",
        free: true,
        split: false,
        licensed: false,
      });
    });

    /** @scenario The settings page names the model's own length limit */
    it("carries the organization's split flag on Cloud, never self-hosted", () => {
      const cloud = piiRedactionModelOfferOf({
        isSaaS: true,
        modelFlag: true,
        freeFlag: false,
        splitFlag: true,
        licence: "none",
        mayManageLicence: true,
        currency: "USD",
        readPrice,
      });
      expect(cloud).toEqual({ kind: "model", free: false, split: true, currency: "USD" });
      const selfHosted = piiRedactionModelOfferOf({
        isSaaS: false,
        modelFlag: true,
        freeFlag: false,
        splitFlag: true,
        licence: "enterprise",
        mayManageLicence: true,
        currency: "USD",
        readPrice,
      });
      expect(selfHosted).toMatchObject({ kind: "model", split: false });
    });

    /** @scenario "Strict shows the euro price to an organization on a euro Growth subscription" */
    it("prices the model in the subscription's currency", () => {
      expect(
        piiRedactionModelOfferOf({
          isSaaS: true,
          modelFlag: true,
          freeFlag: false,
          splitFlag: false,
          licence: "unknown",
          mayManageLicence: true,
          currency: "EUR",
          readPrice,
        }),
      ).toEqual({ kind: "model", free: false, split: false, currency: "EUR" });
    });

    /** @scenario "The price currency is the subscription's, else the one detected for the reader" */
    it("quotes no price until the subscription's currency is read, loading or failed", () => {
      expect(
        piiRedactionModelOfferOf({
          isSaaS: true,
          modelFlag: true,
          freeFlag: false,
          splitFlag: false,
          licence: "unknown",
          mayManageLicence: true,
          currency: "unknown",
          readPrice,
        }),
      ).toEqual({
        kind: "model",
        free: false,
        split: false,
        currency: "unknown",
        loading: false,
        readPrice,
      });
    });

    /** @scenario "Before the price is read the page still offers the level picker, quoting no price" */
    it("marks the first read in flight as loading, so the price area offers no retry yet", () => {
      expect(
        piiRedactionModelOfferOf({
          isSaaS: true,
          modelFlag: true,
          freeFlag: false,
          splitFlag: false,
          licence: "unknown",
          mayManageLicence: true,
          currency: "loading",
          readPrice,
        }),
      ).toEqual({
        kind: "model",
        free: false,
        split: false,
        currency: "unknown",
        loading: true,
        readPrice,
      });
    });

    it("offers Strict as included to a free organization whatever the currency reading", () => {
      expect(
        piiRedactionModelOfferOf({
          isSaaS: true,
          modelFlag: true,
          freeFlag: true,
          splitFlag: false,
          licence: "unknown",
          mayManageLicence: true,
          currency: "unknown",
          readPrice,
        }),
      ).toEqual({ kind: "model", free: true, split: false, licensed: false });
    });
  });
});

describe("given the rate billing charges for the PII redaction model", () => {
  /** @scenario The price is derived from the rate billing charges */
  it("reads $0.50 per 1M characters in dollars, with no word on VAT", () => {
    expect(piiRedactionModelPriceIn("USD")).toBe("$0.50");
    expect(piiRedactionModelPriceUnit("USD")).toBe("per 1M characters, pay as you go");
  });

  /** @scenario "The euro price is 0.85 of the dollar rate" */
  it("reads €0.425 per 1M characters in euros, excl. VAT", () => {
    expect(piiRedactionModelPriceIn("EUR")).toBe("€0.425");
    expect(piiRedactionModelPriceUnit("EUR")).toBe("per 1M characters excl. VAT, pay as you go");
  });
});

describe("given an organization rule", () => {
  describe("when its PII level is custom with entities and an exception pattern", () => {
    /** @scenario Changing the organization level keeps the rest of the organization rule */
    it("sets strict, drops the entities and keeps the exception and every other field", () => {
      const next = withOrganizationPiiLevel({
        config: {
          categories: { input: { disposition: "drop" } },
          pii: { level: "custom", entities: ["PERSON"], exceptPatterns: ["RES-[0-9]{6}"] },
          secrets: { enabled: false },
        },
        level: "strict",
      });

      expect(next).toEqual({
        categories: { input: { disposition: "drop" } },
        pii: { level: "strict", exceptPatterns: ["RES-[0-9]{6}"] },
        secrets: { enabled: false },
      });
    });
  });

  describe("when it sets no PII level", () => {
    it("adds the level and no exceptions", () => {
      expect(withOrganizationPiiLevel({ config: {}, level: "essential" })).toEqual({
        pii: { level: "essential" },
      });
    });
  });
});

describe("given the rules a project's page reads", () => {
  const rule = (overrides: Partial<DataPrivacyRule>): DataPrivacyRule => ({
    scopeType: "ORGANIZATION",
    scopeId: "org-1",
    name: "Acme",
    personalOnly: false,
    config: {},
    ...overrides,
  });

  describe("when the organization has its own rule and a personal-projects rule", () => {
    it("picks the organization's own rule", () => {
      const own = rule({ config: { pii: { level: "strict" } } });
      const rules = [rule({ personalOnly: true }), rule({ scopeType: "TEAM", scopeId: "t" }), own];

      expect(organizationRule({ rules, organizationId: "org-1" })).toBe(own);
    });
  });

  describe("when the organization has no rule of its own", () => {
    it("finds none", () => {
      expect(organizationRule({ rules: [], organizationId: "org-1" })).toBeNull();
    });
  });
});

describe("given the organization's resolved PII level", () => {
  it("offers Essential and Strict and leaves Off and Custom unpicked", () => {
    expect(organizationPiiLevel("essential")).toBe("essential");
    expect(organizationPiiLevel("strict")).toBe("strict");
    expect(organizationPiiLevel("disabled")).toBeNull();
    expect(organizationPiiLevel("custom")).toBeNull();
  });
});

describe("given the switch to the model, which records the acceptance and saves no level", () => {
  /** @scenario Accepting the price from the picker switches the organization to the model */
  it("names the model's price alone, says it covers every Strict rule and keeps the level", () => {
    expect(switchToModelConfirmation("USD")).toEqual({
      title: "Switch to the PII Redaction Model?",
      description:
        "$0.50 per 1M characters, pay as you go. This covers every Strict rule in your organization: each one moves to the model and is billed. Your organization's level does not change.",
      confirmLabel: "Accept and switch",
    });
  });

  /** @scenario "Strict shows the euro price to an organization on a euro Growth subscription" */
  it("names the euro price to an organization paying in euros", () => {
    expect(switchToModelConfirmation("EUR").description).toMatch(/^€0\.425 per 1M characters/);
  });

  /** @scenario "Before the price is read the page still offers the level picker, quoting no price" */
  it("waits for the price before the subscription's currency is read", () => {
    const priced = { kind: "model", free: false, split: false, currency: "EUR" } as const;
    expect(
      switchToModelStep({ ...priced, currency: "unknown", loading: false, readPrice }),
    ).toEqual({ kind: "wait" });
    expect(switchToModelStep(priced)).toEqual({
      kind: "ask",
      confirmation: switchToModelConfirmation("EUR"),
    });
  });
});

describe("given a change of the organization's level", () => {
  const priced = { kind: "model", free: false, split: false, currency: "USD" } as const;
  const included = { kind: "model", free: true, split: false, licensed: false } as const;
  const priceUnknown = { ...priced, currency: "unknown", loading: false, readPrice } as const;
  const accepted = "accepted" as const;

  describe("when Strict is picked before the subscription's currency is read", () => {
    /** @scenario "Before the price is read the page still offers the level picker, quoting no price" */
    it("waits for the price, while a change to Essential still asks only to replace Custom", () => {
      const step = (from: "essential" | "strict" | "custom", to: "essential" | "strict") =>
        levelChangeStep({ from, to, model: priceUnknown, acceptance: "can-accept" });
      expect(step("essential", "strict")).toEqual({ kind: "wait" });
      expect(step("strict", "essential")).toEqual({ kind: "save" });
      const replace = step("custom", "essential");
      expect(replace.kind === "ask" && replace.confirmation.confirmLabel).toBe("Replace");
    });
  });

  describe("when Essential turns into Strict for a paying organization", () => {
    it("asks with the model and its price", () => {
      expect(
        levelChangeConfirmation({
          from: "essential",
          to: "strict",
          model: priced,
          acceptance: accepted,
        }),
      ).toEqual({
        title: "Turn on Strict?",
        description:
          "Strict uses the LangWatch PII Redaction Model at $0.50 per 1M characters, pay as you go. Turn it on?",
        confirmLabel: "Turn on Strict",
      });
    });
  });

  describe("when Essential turns into Strict for an organization paying in euros", () => {
    /** @scenario "Strict shows the euro price to an organization on a euro Growth subscription" */
    it("asks with the euro price", () => {
      expect(
        levelChangeConfirmation({
          from: "essential",
          to: "strict",
          model: { ...priced, currency: "EUR" },
          acceptance: accepted,
        })?.description,
      ).toBe(
        "Strict uses the LangWatch PII Redaction Model at €0.425 per 1M characters excl. VAT, pay as you go. Turn it on?",
      );
    });
  });

  describe("when the prompt records the organization's acceptance", () => {
    /** @scenario Picking Strict through the price prompt records the acceptance first */
    it("says the acceptance covers every Strict rule in the organization", () => {
      const asking = levelChangeConfirmation({
        from: "essential",
        to: "strict",
        model: priced,
        acceptance: "can-accept",
      });
      expect(asking?.description).toBe(
        "Strict uses the LangWatch PII Redaction Model at $0.50 per 1M characters, pay as you go. This covers every Strict rule in your organization: each one moves to the model and is billed. Turn it on?",
      );
      expect(
        levelChangeConfirmation({
          from: "essential",
          to: "strict",
          model: priced,
          acceptance: accepted,
        })?.description,
      ).not.toContain("every Strict rule");
    });
  });

  describe("when the organization is free", () => {
    it("turns Strict on without asking", () => {
      expect(
        levelChangeConfirmation({
          from: "essential",
          to: "strict",
          model: included,
          acceptance: "not-needed",
        }),
      ).toBeNull();
    });
  });

  describe("when Custom turns into Essential", () => {
    it("asks before replacing the custom settings", () => {
      expect(
        levelChangeConfirmation({
          from: "custom",
          to: "essential",
          model: priced,
          acceptance: accepted,
        })?.description,
      ).toBe("This replaces your custom PII settings with Essential.");
    });
  });

  describe("when Custom turns into Strict for a paying organization", () => {
    it("asks once, naming both", () => {
      expect(
        levelChangeConfirmation({
          from: "custom",
          to: "strict",
          model: priced,
          acceptance: accepted,
        })?.description,
      ).toBe(
        "This replaces your custom PII settings. Strict uses the LangWatch PII Redaction Model at $0.50 per 1M characters, pay as you go. Turn it on?",
      );
    });
  });

  describe("when Strict goes back to Essential", () => {
    it("needs no confirmation", () => {
      expect(
        levelChangeConfirmation({
          from: "strict",
          to: "essential",
          model: priced,
          acceptance: accepted,
        }),
      ).toBeNull();
    });
  });
});

describe("given the fallback note", () => {
  /** @scenario The settings page names the model's own length limit */
  it("names the limit the process routes by, on a span's text combined", () => {
    const note = strictFallbackNote({ split: false });
    expect(note).toContain(
      `over ${PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS.toLocaleString("en-US")} characters in total`,
    );
    expect(note).toContain("rule-based detector");
    expect(note).not.toMatch(/Presidio|Google/);
    expect(note).not.toContain("several parts");
  });

  /** @scenario The settings page names the model's own length limit */
  it("names no limit, and how a split span is billed, when splitting is on", () => {
    const note = strictFallbackNote({ split: true });
    expect(note).toContain("If the model cannot answer a span, that span is redacted by");
    expect(note).not.toContain("characters in total");
    expect(note).toContain("billed once on its own characters");
    expect(note).toContain("the overlap between parts is free");
  });

  /** @scenario With long-span splitting on, the small print names no length limit and says how a split span is billed */
  it("names no billing for a split span where Strict is included", () => {
    const note = strictFallbackNote({ split: true, free: true });
    expect(note).toContain(
      `A span over ${PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS.toLocaleString("en-US")} characters is sent to the model in several parts.`,
    );
    expect(note).not.toContain("billed");
  });
});

describe("given a rule saved from the drawer", () => {
  const model = { kind: "model", free: false, split: false, currency: "USD" } as const;
  const priceUnknown = { ...model, currency: "unknown", loading: false, readPrice } as const;
  const turnsStrictOn = {
    before: { pii: { level: "essential" as const } },
    after: { pii: { level: "strict" as const } },
  };
  const confirmationOf = (step: ReturnType<typeof ruleSaveStep>) =>
    step.kind === "ask" ? step.confirmation : null;

  describe("when it turns Strict on where Strict is the model at a euro price", () => {
    /** @scenario "Saving a rule at Strict asks with the euro price on a euro Growth subscription" */
    it("asks with the euro price", () => {
      const step = ruleSaveStep({
        offer: { ...model, currency: "EUR" },
        acceptance: "accepted",
        ...turnsStrictOn,
      });
      expect(confirmationOf(step)?.description).toContain("€0.425 per 1M characters");
    });
  });

  describe("when it turns Strict on where Strict is the model at a price", () => {
    it("asks with the price", () => {
      const step = ruleSaveStep({ offer: model, acceptance: "accepted", ...turnsStrictOn });
      expect(confirmationOf(step)?.confirmLabel).toBe("Turn on Strict");
    });

    it("asks an admin who has the price to accept still", () => {
      const step = ruleSaveStep({ offer: model, acceptance: "can-accept", ...turnsStrictOn });
      expect(confirmationOf(step)?.confirmLabel).toBe("Turn on Strict");
    });
  });

  /** @scenario "Under a rule that hides names already no price is asked" */
  it.each([
    { config: { pii: { level: "strict" as const } } },
    { config: { pii: { level: "custom" as const, entities: ["PERSON"] } } },
  ])("asks no price for $config.pii.level where Strict already applies", ({ config }) => {
    const step = ruleSaveStep({
      offer: model,
      acceptance: "can-accept",
      before: undefined,
      wider: { level: "strict" },
      after: config,
    });
    expect(step).toEqual({ kind: "save" });
  });

  describe("when it turns Strict on before the subscription's currency is read", () => {
    /** @scenario "A Strict rule save waits for the subscription's currency" */
    it("waits rather than saving unasked, and its message quotes no price", () => {
      expect(
        ruleSaveStep({ offer: priceUnknown, acceptance: "can-accept", ...turnsStrictOn }),
      ).toEqual({ kind: "wait" });
      expect(PII_LEVEL_STEP_WAITING.description).not.toMatch(/[$€]/);
    });
  });

  /** @scenario Saving a rule asks for the price only when it turns Strict on at a price */
  it("does not ask when nothing new is billed", () => {
    const strict = { pii: { level: "strict" as const } };
    const save = { kind: "save" };
    const accepted = "accepted" as const;
    expect(
      ruleSaveStep({ offer: model, acceptance: accepted, before: strict, after: strict }),
    ).toEqual(save);
    expect(
      ruleSaveStep({ offer: priceUnknown, acceptance: accepted, before: strict, after: strict }),
    ).toEqual(save);
    expect(
      ruleSaveStep({
        offer: { kind: "model", free: true, split: false, licensed: false },
        acceptance: "not-needed",
        before: undefined,
        after: strict,
      }),
    ).toEqual(save);
    expect(
      ruleSaveStep({
        offer: { kind: "rule-based", note: "licence", activate: true, namesLocked: true },
        acceptance: "not-needed",
        before: undefined,
        after: strict,
      }),
    ).toEqual(save);
    expect(
      ruleSaveStep({ offer: null, acceptance: "not-needed", before: undefined, after: strict }),
    ).toEqual(save);
    expect(
      ruleSaveStep({
        offer: model,
        acceptance: accepted,
        before: undefined,
        after: { pii: { level: "essential" } },
      }),
    ).toEqual(save);
    // A member who cannot accept is not asked: the server refuses the save until an admin accepts.
    expect(ruleSaveStep({ offer: model, acceptance: "awaiting-admin", ...turnsStrictOn })).toEqual(
      save,
    );
    expect(
      ruleSaveStep({ offer: priceUnknown, acceptance: "awaiting-admin", ...turnsStrictOn }),
    ).toEqual(save);
  });
});

describe("given a Custom rule saved from the drawer", () => {
  const model = { kind: "model", free: false, split: false, currency: "USD" } as const;
  const custom = (...entities: string[]) => ({ pii: { level: "custom" as const, entities } });
  const names = { before: custom("EMAIL_ADDRESS"), after: custom("EMAIL_ADDRESS", "PERSON") };

  /** @scenario Saving a rule asks for the price only when it turns Strict on at a price */
  it("asks only an admin who starts hiding names before the price is accepted", () => {
    const stepOf = (input: Partial<Parameters<typeof ruleSaveStep>[0]>) =>
      ruleSaveStep({ offer: model, acceptance: "can-accept", ...names, ...input }).kind;

    expect(stepOf({})).toBe("ask");
    expect(stepOf({ offer: { ...model, currency: "unknown", loading: false, readPrice } })).toBe(
      "wait",
    );
    expect(stepOf({ acceptance: "accepted" })).toBe("save");
    expect(stepOf({ acceptance: "awaiting-admin" })).toBe("save");
    expect(stepOf({ before: { pii: { level: "strict" } } })).toBe("save");
    expect(stepOf({ after: custom("EMAIL_ADDRESS") })).toBe("save");
    expect(stepOf({ offer: { kind: "rule-based", note: "cloud" } })).toBe("save");
  });
});

describe("given where the organization stands on the model's price", () => {
  const priced = { kind: "model", free: false, split: false, currency: "USD" } as const;

  /** @scenario Saving a rule asks for the price only when it turns Strict on at a price */
  it("needs an acceptance only on Cloud at a price, until an admin gives it", () => {
    const acceptanceOf = (
      offer: Parameters<typeof modelAcceptanceOf>[0]["offer"],
      accepted: boolean,
      canAccept: boolean,
    ) => modelAcceptanceOf({ offer, accepted, canAccept });

    expect(acceptanceOf(priced, true, false)).toBe("accepted");
    expect(acceptanceOf(priced, false, true)).toBe("can-accept");
    expect(acceptanceOf(priced, false, false)).toBe("awaiting-admin");
    expect(
      acceptanceOf({ kind: "model", free: true, split: false, licensed: false }, false, true),
    ).toBe("not-needed");
    expect(
      acceptanceOf({ kind: "model", free: true, licensed: true, split: false }, false, true),
    ).toBe("not-needed");
    expect(acceptanceOf({ kind: "rule-based", note: "turn-on" }, false, true)).toBe("not-needed");
    expect(acceptanceOf(null, false, true)).toBe("not-needed");
  });
});
