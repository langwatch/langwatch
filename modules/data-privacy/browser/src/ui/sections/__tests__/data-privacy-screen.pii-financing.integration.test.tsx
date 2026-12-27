/**
 * @vitest-environment jsdom
 * What an admin is asked before a PII change on an organization LangWatch pays the PII model for.
 * Spec: modules/data-privacy/specs/pii-model-financing.feature
 */

import {
  type DataPrivacyConfig,
  type DataPrivacySnapshot,
  PiiFinancingNotChargeableError,
} from "@langwatch/data-privacy-contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import DataPrivacyScreen from "../data-privacy-screen.tsx";
import {
  api,
  levelRadio,
  organizationRuleWith,
  pickedLevel,
  projectRuleWith,
  renderScreen,
  snapshotWith,
} from "./data-privacy-screen.pii-level.fixture.tsx";

vi.mock("../../../behavior/data-privacy-api.ts", async () => {
  const { fakeDataPrivacyApi } = await import("./data-privacy-screen.pii-level.fixture.tsx");
  return { dataPrivacyApi: fakeDataPrivacyApi() };
});

type Financing = DataPrivacySnapshot["piiModelFinancing"];

const FINANCED: Extract<Financing, { kind: "financed" }> = {
  kind: "financed",
  estimatedMonthlyNanoUsd: 12_400_000_000,
  canAccept: true,
  checksNeedPayer: true,
  checksNeedPlan: false,
  stoppedUntil: null,
};
const JANUARY_1 = Date.UTC(2027, 0, 1);
const QUESTION = "Start paying for PII redaction?";
const EDIT_PROJECT_RULE = { rule: "PROJECT:proj-1:false" };

/** The page of a Strict organization on the free list, with a Strict project rule. */
function pageOf({
  financing,
  canWriteOrganization = true,
  query = {},
  billingCurrency,
  pii = { level: "strict" },
  flagOn = true,
}: {
  financing: Financing;
  /** The organization rule's PII settings. */
  pii?: DataPrivacyConfig["pii"];
  flagOn?: boolean;
  billingCurrency?: Parameters<typeof renderScreen>[0]["billingCurrency"];
  canWriteOrganization?: boolean;
  query?: Record<string, string>;
}) {
  api.snapshot = snapshotWith({
    level: "strict",
    rules: [
      organizationRuleWith({ pii }),
      projectRuleWith({
        pii: { level: "strict" },
        categories: { input: { disposition: "drop" } },
      }),
    ],
    canWriteOrganization,
    financing,
  });
  return renderScreen({
    screenElement: <DataPrivacyScreen />,
    flagOn,
    free: true,
    query,
    billingCurrency,
  });
}

const user = userEvent.setup();

async function saveDrawerAtEssential() {
  await user.click(await screen.findByLabelText("PII redaction"));
  await user.click(await screen.findByRole("option", { name: /^Essential/ }));
  await user.click(screen.getByRole("button", { name: "Save" }));
}

async function deleteProjectRule() {
  await user.click(screen.getByRole("button", { name: "Actions for Web App privacy rule" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  await user.click(await screen.findByRole("button", { name: "Delete rule" }));
}

/** The refusal of an acceptance no bill can charge, as the tRPC client throws it. */
function notChargeable(): Error {
  const wire = new PiiFinancingNotChargeableError().serialize();
  return Object.assign(new Error(wire.code), { data: { error: wire } });
}
const NOT_CHARGEABLE = "We cannot charge for this on your plan yet";
const toldNotChargeable = () => screen.findByRole("dialog", { name: NOT_CHARGEABLE });

const question = () => screen.findByRole("dialog", { name: QUESTION });
const answer = async (name: string) =>
  user.click(within(await question()).getByRole("button", { name }));
const questionGone = () =>
  waitFor(() =>
    expect(screen.queryByRole("dialog", { name: QUESTION, hidden: true })).not.toBeInTheDocument(),
  );

describe("given the Data Privacy page of an organization LangWatch pays the PII model for", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("when an admin changes PII and accepts the price", () => {
    /** @scenario "The page asks with the estimated monthly cost and saves once accepted" */
    it("asks from the rule drawer with the monthly cost, then saves with the acceptance", async () => {
      pageOf({ financing: FINANCED, query: EDIT_PROJECT_RULE });

      await saveDrawerAtEssential();

      const estimate = within(await question()).getByTestId("pii-financing-estimate").textContent;
      expect(estimate).toContain("About $12.40 a month");
      expect(estimate).toContain("$0.50 per 1M characters");
      expect(estimate).toContain("on traces");
      expect(estimate).toContain(
        "PII evaluators, guardrails and the PII API are billed at the same price per character",
      );
      expect(api.setForScope).not.toHaveBeenCalled();
      await answer("Accept and save");

      await waitFor(() =>
        expect(api.setForScope).toHaveBeenCalledWith(
          expect.objectContaining({
            scope: { scopeType: "PROJECT", scopeId: "proj-1" },
            config: expect.objectContaining({ pii: { level: "essential" } }),
            acceptPaidPii: true,
          }),
        ),
      );
    });

    /** @scenario "The page asks with the estimated monthly cost and saves once accepted" */
    it("asks from the level picker", async () => {
      pageOf({ financing: FINANCED });

      await user.click(levelRadio("Essential"));
      await answer("Accept and save");

      await waitFor(() =>
        expect(api.setForScope).toHaveBeenCalledWith(
          expect.objectContaining({
            scope: { scopeType: "ORGANIZATION", scopeId: "org-1" },
            config: { pii: { level: "essential" } },
            acceptPaidPii: true,
          }),
        ),
      );
    });

    /** @scenario "The page asks with the estimated monthly cost and saves once accepted" */
    it("asks before deleting a rule that sets PII", async () => {
      pageOf({ financing: FINANCED });

      await deleteProjectRule();
      await answer("Accept and save");

      await waitFor(() =>
        expect(api.removeForScope).toHaveBeenCalledWith(
          expect.objectContaining({
            scope: { scopeType: "PROJECT", scopeId: "proj-1" },
            acceptPaidPii: true,
          }),
        ),
      );
    });
  });

  describe("when the organization pays in euros", () => {
    /** @scenario "The page asks in the currency the organization pays in" */
    it("shows the estimate and the published price in euros", async () => {
      pageOf({ financing: FINANCED, billingCurrency: "EUR" });

      await user.click(levelRadio("Essential"));

      const estimate = within(await question()).getByTestId("pii-financing-estimate").textContent;
      expect(estimate).toContain("About €10.54 a month");
      expect(estimate).toContain("€0.425 per 1M characters");
      expect(estimate).not.toContain("$");
    });

    /** @scenario "No price is shown before the subscription's currency is known" */
    it("shows no price until the plan is read, then asks in euros", async () => {
      const { host, answerPlan } = pageOf({ financing: FINANCED, billingCurrency: "unknown" });

      await user.click(levelRadio("Essential"));
      expect((await question()).textContent).not.toMatch(/[$€]/);
      await answer("Try again");
      expect(host.refreshes).toBe(1);
      expect(api.setForScope).not.toHaveBeenCalled();
      answerPlan("EUR");

      await waitFor(async () =>
        expect((await question()).textContent).toContain("About €10.54 a month"),
      );
      await answer("Accept and save");
      await waitFor(() =>
        expect(api.setForScope).toHaveBeenCalledWith(
          expect.objectContaining({ acceptPaidPii: true }),
        ),
      );
    });
  });

  describe("when the financing ends while the question is open", () => {
    /** @scenario "The question closes when the financing ends meanwhile" */
    it("closes it, writes nothing, and saves the next change unasked", async () => {
      const { rerender } = pageOf({ financing: FINANCED, query: EDIT_PROJECT_RULE });
      await saveDrawerAtEssential();
      await question();

      api.snapshot = { ...api.snapshot!, piiModelFinancing: { kind: "ended" } };
      rerender();
      await questionGone();
      expect(api.setForScope).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
    });
  });

  describe("when an admin cancels the question", () => {
    /** @scenario "Cancelling the question leaves the settings as they were" */
    it("writes nothing and shows no failure", async () => {
      const { host } = pageOf({ financing: FINANCED });

      await user.click(levelRadio("Essential"));
      await answer("Cancel");
      await questionGone();
      expect(pickedLevel()).toBe("Strict");
      await deleteProjectRule();
      await answer("Cancel");
      await questionGone();

      expect(api.setForScope).not.toHaveBeenCalled();
      expect(api.removeForScope).not.toHaveBeenCalled();
      expect(host.failures).toEqual([]);
    });
  });

  describe("when the organization has no recent use of the model", () => {
    /** @scenario "With no recent use the page asks with the published price alone" */
    it("shows the published price and says there is nothing to estimate from", async () => {
      pageOf({ financing: { ...FINANCED, estimatedMonthlyNanoUsd: null } });

      await user.click(levelRadio("Essential"));

      const estimate = within(await question()).getByTestId("pii-financing-estimate").textContent;
      expect(estimate).toContain("$0.50 per 1M characters");
      expect(estimate).toContain("There is no recent use to estimate a monthly cost from.");
      expect(estimate).not.toContain("About $");
    });
  });

  describe("when a project admin changes PII", () => {
    /** @scenario "A reader who cannot accept is told an organization admin has to" */
    it("says an organization admin has to, and writes nothing", async () => {
      pageOf({
        financing: { ...FINANCED, canAccept: false },
        canWriteOrganization: false,
        query: EDIT_PROJECT_RULE,
      });

      await saveDrawerAtEssential();

      const dialog = await screen.findByRole("dialog", {
        name: "An organization admin has to change this",
      });
      await user.click(within(dialog).getByRole("button", { name: "Got it" }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.setForScope).not.toHaveBeenCalled();
    });
  });
});

describe("given an acceptance no bill can charge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** @scenario "The page says an acceptance cannot be charged on this plan yet" */
  it("says so after a pick, with a contact link, and takes the pick back", async () => {
    api.setForScope.mockRejectedValueOnce(notChargeable());
    const { host } = pageOf({ financing: FINANCED });

    await user.click(levelRadio("Essential"));
    await answer("Accept and save");
    const told = within(await toldNotChargeable());
    expect(told.getByText(/We will contact you/)).toBeInTheDocument();
    expect(told.getByRole("link", { name: "Contact us" })).toHaveAttribute(
      "href",
      expect.stringContaining("mailto:support@langwatch.ai"),
    );
    await user.click(told.getByRole("button", { name: "Got it" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: NOT_CHARGEABLE })).toBeNull());
    expect(pickedLevel()).toBe("Strict");
    expect(host.failures).toEqual([]);
  });

  /** @scenario "The page says an acceptance cannot be charged on this plan yet" */
  it("says so after a drawer save, a deleted rule and the price accepted alone", async () => {
    const { host } = pageOf({ financing: FINANCED, query: EDIT_PROJECT_RULE });
    api.setForScope.mockRejectedValueOnce(notChargeable());
    await saveDrawerAtEssential();
    await answer("Accept and save");

    await toldNotChargeable();
    expect(host.failures).toEqual([]);
    cleanup();

    const page = pageOf({ financing: FINANCED });
    api.removeForScope.mockRejectedValueOnce(notChargeable());
    await deleteProjectRule();
    await answer("Accept and save");
    await user.click(within(await toldNotChargeable()).getByRole("button", { name: "Got it" }));

    api.acceptPiiRedactionModel.mockRejectedValueOnce(notChargeable());
    await user.click(await screen.findByRole("button", { name: "Accept the price" }));
    await answer("Accept the price");
    await toldNotChargeable();
    expect(page.host.failures).toEqual([]);
    expect(page.host.successes).toEqual([]);
  });
});

describe("given the note that LangWatch pays for traces only", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  const note = () => screen.getByTestId("pii-financing-banner");

  /** @scenario "An admin can accept the price without changing a setting" */
  it("lets an admin accept the price from it, and changes no setting", async () => {
    const { host } = pageOf({ financing: FINANCED });

    expect(note()).toHaveTextContent("PII evaluators, guardrails and the PII API are paid");
    await user.click(within(note()).getByRole("button", { name: "Accept the price" }));
    expect((await question()).textContent).toContain("About $12.40 a month");
    await answer("Accept the price");

    await waitFor(() =>
      expect(api.acceptPiiRedactionModel).toHaveBeenCalledWith({ organizationId: "org-1" }),
    );
    await waitFor(() => expect(host.successes).toHaveLength(1));
    expect(api.setForScope).not.toHaveBeenCalled();
  });

  /** @scenario "On the free plan the page promises no evaluator or guardrail for the price" */
  it("says on the free plan that evaluators and guardrails also need a paid plan", async () => {
    pageOf({ financing: { ...FINANCED, checksNeedPlan: true } });

    const needPlan = "PII evaluators and guardrails also need a paid plan.";
    expect(note()).toHaveTextContent(`Accept the price to use the PII API. ${needPlan}`);
    await user.click(within(note()).getByRole("button", { name: "Accept the price" }));
    const asked = await question();
    expect(asked).toHaveTextContent("To use the PII API, your organization pays for both");
    expect(asked).toHaveTextContent(needPlan);
    expect(asked).not.toHaveTextContent("To use PII evaluators, guardrails");
  });

  /** @scenario "The page says who can turn on the paid PII checks" */
  it("names an organization admin to a reader who cannot accept, with nothing to press", () => {
    pageOf({
      financing: { ...FINANCED, canAccept: false },
      canWriteOrganization: false,
    });

    expect(note()).toHaveTextContent("An organization admin can accept the price");
    expect(within(note()).queryByRole("button")).toBeNull();
  });

  /** @scenario "The page says who can turn on the paid PII checks" */
  it("links an organization kept free to us, and shows nothing where LangWatch does not pay", () => {
    pageOf({ financing: { kind: "kept_free", checksNeedPayer: true, stoppedUntil: null } });
    expect(within(note()).getByRole("link", { name: "Contact us" })).toHaveAttribute(
      "href",
      expect.stringContaining("mailto:support@langwatch.ai"),
    );
    cleanup();

    pageOf({ financing: { kind: "ended" } });
    expect(screen.queryByTestId("pii-financing-banner")).toBeNull();
  });
});

describe("given an organization LangWatch pays for whose PII checks need no payer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** @scenario "The page has no note while the checks run without a payer" */
  it.each([
    { name: "financed", financing: { ...FINANCED, checksNeedPayer: false } },
    {
      name: "kept free",
      financing: { kind: "kept_free", checksNeedPayer: false, stoppedUntil: null } as const,
    },
  ])("does not call the checks paid where it is $name", ({ financing }) => {
    pageOf({ financing });

    expect(screen.queryByTestId("pii-financing-banner")).toBeNull();
  });
});

describe("given an organization whose Strict model the monthly limit stopped", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  const STOPPED = { ...FINANCED, checksNeedPayer: false, stoppedUntil: JANUARY_1 };
  const note = () => screen.getByTestId("pii-financing-banner");

  /** @scenario "The page says Strict is rule-based until the 1st" */
  it("says until when the rule-based detector masks names, and nowhere that Strict is included", async () => {
    pageOf({ financing: STOPPED, query: EDIT_PROJECT_RULE });

    expect(note()).toHaveTextContent(
      "Until 1 January our rule-based detector masks names and places in new traces",
    );
    const prices = await screen.findAllByTestId("pii-redaction-model-price");
    expect(prices.map((price) => price.textContent)).toEqual([
      "Rule-based until 1 January",
      "Rule-based until 1 January",
    ]);
    expect(document.body).toHaveTextContent("Strict · rule-based until 1 January");
    expect(document.body).toHaveTextContent("What Strict stores from 1 January");
    expect(document.body).toHaveTextContent(
      "names and places, and misses more of them. After that",
    );
    expect(document.body).not.toHaveTextContent("Included for your organization");
    expect(document.body).not.toHaveTextContent("names and places are stored as sent");
  });

  /** @scenario "The page says who can start a stopped Strict check again" */
  it("lets an admin accept the price to start it again", async () => {
    pageOf({ financing: STOPPED });

    await user.click(within(note()).getByRole("button", { name: "Accept the price" }));
    expect(await question()).toHaveTextContent("To start it again now, your organization pays");
    await answer("Accept the price");

    await waitFor(() =>
      expect(api.acceptPiiRedactionModel).toHaveBeenCalledWith({ organizationId: "org-1" }),
    );
    expect(api.setForScope).not.toHaveBeenCalled();
  });

  /** @scenario "The page says who can start a stopped Strict check again" */
  it("names an organization admin to other readers, and links one kept free to us", () => {
    pageOf({ financing: { ...STOPPED, canAccept: false }, canWriteOrganization: false });
    expect(note()).toHaveTextContent(
      "An organization admin can accept the price to start the model",
    );
    expect(within(note()).queryByRole("button")).toBeNull();
    cleanup();

    pageOf({
      financing: { kind: "kept_free", checksNeedPayer: false, stoppedUntil: JANUARY_1 },
    });
    expect(note()).toHaveTextContent("Until 1 January our rule-based detector");
    expect(within(note()).getByRole("link", { name: "Contact us" })).toBeInTheDocument();
  });

  /** @scenario "The page says only likely names are masked where a rule reads around patterns" */
  it("says only likely names are masked where a rule reads around patterns", () => {
    pageOf({
      financing: STOPPED,
      pii: { level: "strict", readAround: { mode: "redact", patterns: [{ named: "sign_off" }] } },
    });

    expect(note()).toHaveTextContent(
      "Under a rule that reads around patterns, only likely names near them are masked.",
    );
  });

  /** @scenario "The page says nothing is stopped where the Strict check runs" */
  it("says nothing is stopped under the limit, or where Strict does not run the model", () => {
    pageOf({ financing: { ...STOPPED, stoppedUntil: null } });
    expect(screen.queryByTestId("pii-financing-banner")).toBeNull();
    expect(screen.getByTestId("pii-redaction-model-price")).toHaveTextContent("Included");
    expect(document.body).not.toHaveTextContent("until 1 January");
    cleanup();

    pageOf({ financing: STOPPED, flagOn: false });
    expect(document.body).not.toHaveTextContent("until 1 January");
  });
});

describe("given a change the page has nothing to ask about", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** @scenario "The page asks nothing when LangWatch does not pay or PII stays the same" */
  it("saves a PII change where LangWatch pays nothing", async () => {
    pageOf({ financing: { kind: "none" }, query: EDIT_PROJECT_RULE });

    await saveDrawerAtEssential();

    await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
    expect(api.setForScope.mock.calls[0]?.[0]).not.toHaveProperty("acceptPaidPii");
    expect(screen.queryByRole("dialog", { name: QUESTION })).toBeNull();
  });

  /** @scenario "The page asks nothing when LangWatch does not pay or PII stays the same" */
  it("saves a rule whose PII stays the same where LangWatch pays", async () => {
    pageOf({ financing: FINANCED, query: EDIT_PROJECT_RULE });

    const drawer = within(await screen.findByRole("dialog", { name: "Edit privacy rule" }));
    await user.click(drawer.getByRole("combobox", { name: "Output" }));
    await user.click(await screen.findByRole("option", { name: /^Dropped/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(api.setForScope).toHaveBeenCalledTimes(1));
    expect(api.setForScope.mock.calls[0]?.[0]).not.toHaveProperty("acceptPaidPii");
    expect(screen.queryByRole("dialog", { name: QUESTION })).toBeNull();
  });
});

describe("given an organization on the free list whose admin accepted the price", () => {
  /** @scenario "Once the financing ended the page shows the price instead of Included" */
  it("shows Strict at its published price", () => {
    pageOf({ financing: { kind: "ended" } });

    expect(screen.getByTestId("pii-redaction-model-price").textContent).toContain("$0.50");
  });
});
