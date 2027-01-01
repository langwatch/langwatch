/**
 * @vitest-environment jsdom
 *
 * What switching PII detection on asks, in each currency and where it has no price.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { PII_CHECKS_MAXIMUM_MAIL } from "@langwatch/evaluation-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { usePiiPriceConfirm } from "../../../behavior/use-pii-price-confirm.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import { PiiPriceDialog } from "../pii-price-dialog.tsx";

type Read = { data?: unknown; isLoading?: boolean; isError?: boolean };

const reads = vi.hoisted(() => ({
  access: {} as Read,
  plan: {} as Read,
  billed: {} as Read,
  detected: {} as Read,
  terms: {} as Read,
  accept: vi.fn(),
  setTerms: vi.fn(),
  isAccepting: false,
  readAgain: vi.fn(),
  run: vi.fn(),
}));

vi.mock("../../../behavior/monitor-api.ts", () => {
  const query = (name: "access" | "plan" | "billed" | "detected" | "terms") => ({
    useQuery: (_input: unknown, { enabled }: { enabled: boolean }) => ({
      ...(enabled ? reads[name] : {}),
      refetch: () => reads.readAgain(name),
    }),
  });
  return {
    monitorApi: {
      useUtils: () => ({
        monitors: { getPiiCheckTerms: { invalidate: vi.fn(), setData: reads.setTerms } },
        evaluations: { availableEvaluators: { invalidate: vi.fn() } },
      }),
      monitors: {
        getPiiCheckTerms: query("terms"),
        acceptPiiChecksPrice: {
          useMutation: () => ({ isPending: reads.isAccepting, mutateAsync: reads.accept }),
        },
      },
      evaluations: { availableEvaluators: query("access") },
      plan: { getActivePlan: query("plan") },
      currency: { billedCurrency: query("billed"), detectCurrency: query("detected") },
    },
  };
});

const accessOf = (unavailable?: Record<string, unknown>): Read => ({
  data: { "presidio/pii_detection": { unavailable } },
});

const termsOf = (kind: string, monthlyMaximumNanoUsd: number | null = 100_000_000_000): Read => ({
  data: { kind, monthlyMaximumNanoUsd, usedNanoUsd: 0, pausedUntil: null },
});

function SwitchOn({ isOlder }: { isOlder: boolean }) {
  const piiPrice = usePiiPriceConfirm();
  return (
    <>
      <button onClick={() => piiPrice.ask({ isPii: true, isOlder, run: reads.run })}>
        Turn on
      </button>
      <PiiPriceDialog projectId="proj-1" asked={piiPrice} />
    </>
  );
}

async function turnOn({
  isAdmin = false,
  isOlder = false,
  canUpgrade = false,
  isSelfHosted = false,
}: { isAdmin?: boolean; isOlder?: boolean; canUpgrade?: boolean; isSelfHosted?: boolean } = {}) {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  const host = new FakeMonitorHost({
    scope: { organizationId: "org-1" },
    isSelfHosted,
    grants: new Set([
      "evaluations:manage",
      "organization:view",
      ...(canUpgrade ? ["subscription:manage"] : []),
      ...(isAdmin ? ["organization:manage"] : []),
    ]),
  });
  renderWithMonitorHost(<SwitchOn isOlder={isOlder} />, host);
  await user.click(screen.getByText("Turn on"));
  return Object.assign(user, { host });
}

const EUROS = "PII detection costs €0.425 per 1M characters it reads, excl. VAT.";
const DOLLARS = "PII detection costs $0.50 per 1M characters it reads.";

beforeEach(() => {
  reads.access = accessOf();
  reads.plan = { data: { type: "FREE" } };
  reads.billed = {};
  reads.detected = {};
  reads.terms = termsOf("charged");
  reads.isAccepting = false;
  reads.accept.mockReset();
  reads.setTerms.mockReset();
  reads.readAgain.mockReset();
  reads.run.mockReset();
});

describe("given PII detection on LangWatch Cloud", () => {
  /** @scenario "The price is quoted in the currency the organization pays in" */
  it.each([
    { who: "a euro subscription", type: "GROWTH_SEAT_EUR_MONTHLY", country: "USD", says: EUROS },
    {
      who: "a dollar subscription",
      type: "GROWTH_SEAT_USD_MONTHLY",
      country: "EUR",
      says: DOLLARS,
    },
    { who: "no subscription, in a euro country", type: "FREE", country: "EUR", says: EUROS },
    { who: "no subscription, elsewhere", type: "FREE", country: "USD", says: DOLLARS },
  ])("quotes $who its own currency", async ({ type, country, says }) => {
    reads.plan = { data: { type } };
    reads.detected = { data: { currency: country } };
    const user = await turnOn();

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(within(dialog).getByText(says)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(reads.run).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Switch on" }));
    expect(reads.run).toHaveBeenCalledExactlyOnceWith({});
  });

  /** @scenario "The price is quoted in the currency the organization pays in" */
  it("quotes an Enterprise plan the currency it is billed in", async () => {
    reads.plan = { data: { type: "ENTERPRISE" } };
    reads.billed = { data: { currency: "EUR" } };
    await turnOn();

    expect(await screen.findByTestId("pii-price-dialog")).toHaveTextContent(EUROS);
  });

  /** @scenario "The price is quoted in the currency the organization pays in" */
  it("quotes no price and waits while the currency loads", async () => {
    reads.detected = { isLoading: true };
    const user = await turnOn();

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(dialog).toHaveTextContent("Loading price");
    expect(dialog).not.toHaveTextContent("PII detection costs");
    await user.click(within(dialog).getByTestId("pii-switch-on"));
    expect(reads.run).not.toHaveBeenCalled();
  });

  /** @scenario "The price is quoted in the currency the organization pays in" */
  it.each([
    { failed: "plan", plan: { isError: true } },
    { failed: "billed", plan: { data: { type: "ENTERPRISE" } } },
    { failed: "detected", plan: { data: { type: "FREE" } } },
  ])("offers to try again when the $failed read fails", async ({ failed, plan }) => {
    reads.plan = plan;
    reads.billed = { isError: true };
    reads.detected = { isError: true };
    const user = await turnOn();

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(dialog).toHaveTextContent("Couldn't load the price");
    expect(dialog).not.toHaveTextContent("PII detection costs");
    expect(screen.queryByTestId("pii-switch-on")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(reads.readAgain).toHaveBeenCalledExactlyOnceWith(failed);
  });
});

describe("given an organization where no admin has accepted the price", () => {
  beforeEach(() => {
    reads.terms = termsOf("not_accepted");
    reads.detected = { data: { currency: "USD" } };
  });

  /** @scenario "An admin accepts the price for the organization where a check is switched on" */
  /** @scenario "An organization whose traces LangWatch pays for is asked the price of its checks" */
  it("accepts it on an admin's click before anything is switched on", async () => {
    let accepted = () => {};
    reads.accept.mockReturnValue(new Promise<void>((resolve) => (accepted = resolve)));
    const user = await turnOn({ isAdmin: true });
    expect(await screen.findByTestId("pii-price-dialog")).toHaveTextContent(
      `${DOLLARS} From now on your organization pays for its PII checks: online evaluations, gateway guardrails and API calls. Checks pause for the month at about $100.`,
    );

    await user.click(screen.getByRole("button", { name: "Switch on" }));
    expect(reads.accept).toHaveBeenCalledExactlyOnceWith({ projectId: "proj-1" });
    expect(reads.run).not.toHaveBeenCalled();
    accepted();

    await waitFor(() => expect(reads.run).toHaveBeenCalledExactlyOnceWith({}));
  });

  /** @scenario "An admin accepts the price for the organization where a check is switched on" */
  it("names the maximum in euros to an organization that pays in euros", async () => {
    reads.detected = { data: { currency: "EUR" } };
    await turnOn({ isAdmin: true });

    expect(await screen.findByTestId("pii-price-dialog")).toHaveTextContent(
      `${EUROS} From now on your organization pays for its PII checks: online evaluations, gateway guardrails and API calls. Checks pause for the month at about €85.`,
    );
  });

  /** @scenario "The page shows an accepted price before it reads the terms again" */
  it("holds the terms as accepted without waiting for them to be read again", async () => {
    const user = await turnOn({ isAdmin: true });
    await user.click(await screen.findByRole("button", { name: "Switch on" }));

    await waitFor(() => expect(reads.setTerms).toHaveBeenCalledOnce());
    const [scope, write] = reads.setTerms.mock.calls[0]!;
    expect(scope).toEqual({ projectId: "proj-1" });
    expect(write(reads.terms.data)).toMatchObject({ kind: "charged", pausedUntil: null });
    expect(write(undefined)).toBeUndefined();
  });

  /** @scenario "An admin accepts the price for the organization where a check is switched on" */
  it("names no amount where there is no maximum", async () => {
    reads.terms = termsOf("not_accepted", null);
    await turnOn({ isAdmin: true });

    expect(await screen.findByTestId("pii-price-dialog")).toHaveTextContent(
      "online evaluations, gateway guardrails and API calls.",
    );
  });

  /** @scenario "A price that could not be accepted switches nothing on" */
  it("cannot be cancelled or closed while the yes is on its way", async () => {
    reads.isAccepting = true;
    const user = await turnOn({ isAdmin: true });

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("pii-price-dialog")).toBeInTheDocument();
  });

  /** @scenario "A price that could not be accepted switches nothing on" */
  it("says why and stays open when the yes is refused", async () => {
    const refusal = new Error("pii_checks_price_admin_only");
    reads.accept.mockRejectedValue(refusal);
    const user = await turnOn({ isAdmin: true });
    await user.click(await screen.findByRole("button", { name: "Switch on" }));

    await waitFor(() => expect(user.host.failures).toMatchObject([{ error: refusal }]));
    expect(reads.run).not.toHaveBeenCalled();
    expect(screen.getByTestId("pii-price-dialog")).toBeInTheDocument();
  });

  /** @scenario "A price that no bill can charge closes the dialog" */
  it("says why and closes when no bill can charge the organization", async () => {
    const refusal = {
      data: { error: { code: "pii_financing_not_chargeable", httpStatus: 409, meta: {} } },
    };
    reads.accept.mockRejectedValue(refusal);
    const user = await turnOn({ isAdmin: true });
    await user.click(await screen.findByRole("button", { name: "Switch on" }));

    await waitFor(() => expect(screen.queryByTestId("pii-price-dialog")).toBeNull());
    expect(user.host.failures).toMatchObject([{ error: refusal }]);
    expect(reads.run).not.toHaveBeenCalled();
  });

  /** @scenario "A member who may not accept the price is told to ask an admin" */
  it("shows anyone else the price and whom to ask, with nothing to switch on", async () => {
    await turnOn();

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(dialog).toHaveTextContent(`${DOLLARS} Ask an organization admin to accept the price.`);
    expect(screen.queryByTestId("pii-switch-on")).toBeNull();
    expect(screen.queryByTestId("pii-save-off")).toBeNull();
    expect(reads.accept).not.toHaveBeenCalled();
  });
});

describe("given terms that say PII checks cost nothing here", () => {
  /** @scenario "Where PII detection has no price it is switched on without a question" */
  it.each(["kept_free", "licensed"])("switches on without a question under %s", async (kind) => {
    reads.terms = termsOf(kind);
    await turnOn();

    await waitFor(() => expect(reads.run).toHaveBeenCalledExactlyOnceWith({}));
    expect(screen.queryByTestId("pii-price-dialog")).toBeNull();
  });

  /** @scenario "The price is quoted in the currency the organization pays in" */
  it("offers to try again when the terms cannot be read", async () => {
    reads.terms = { isError: true };
    const user = await turnOn();

    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(reads.readAgain).toHaveBeenCalledExactlyOnceWith("terms");
    expect(reads.run).not.toHaveBeenCalled();
  });
});

describe("given an organization at its monthly maximum for PII checks", () => {
  /** @scenario "PII checks paused at the monthly maximum can be edited and switched on" */
  it("asks the price as usual and switches it on", async () => {
    reads.access = accessOf({
      reason: "This month's maximum for PII checks is reached.",
      howToEnable: "Checks run again next month (UTC). Contact us to raise the maximum.",
      link: { label: "Contact us", href: PII_CHECKS_MAXIMUM_MAIL },
    });
    reads.terms = { data: { kind: "charged", pausedUntil: Date.UTC(2027, 0, 1) } };
    reads.detected = { data: { currency: "USD" } };
    const user = await turnOn();

    expect(await screen.findByTestId("pii-price-dialog")).toHaveTextContent(DOLLARS);
    await user.click(screen.getByRole("button", { name: "Switch on" }));
    expect(reads.run).toHaveBeenCalledExactlyOnceWith({});
  });
});

describe("given PII detection older than its price, in an organization without a payer", () => {
  const PRICE_NOT_ACCEPTED = {
    reason: "PII checks are a paid feature on this plan.",
    howToEnable: "An organization admin can accept the price in Settings, Data privacy.",
    link: { label: "Open Data privacy", href: "/settings/data-privacy" },
  };
  const NO_PLAN = {
    reason: "PII detection needs a paid plan.",
    howToEnable: "Upgrade your plan to use it.",
    upgrade: true,
  };
  const UPGRADE =
    "This one can run the free simple check. Our PII model also finds names and places it misses.";
  const ASK_TO_UPGRADE = `${UPGRADE} Ask an organization admin about upgrading your plan.`;
  const INSTEAD =
    "Or keep the free simple check, without the names and places only the model finds.";
  const NOT_ACCEPTED = { access: PRICE_NOT_ACCEPTED, kind: "not_accepted", says: INSTEAD };
  const cases = [
    {
      who: "a member without the plan",
      access: NO_PLAN,
      kind: "charged",
      says: ASK_TO_UPGRADE,
      isAdmin: false,
    },
    { who: "a member", ...NOT_ACCEPTED, isAdmin: false },
    { who: "an admin", ...NOT_ACCEPTED, isAdmin: true },
  ];

  beforeEach(() => {
    reads.detected = { data: { currency: "USD" } };
  });

  /** @scenario "The dialog offers the simple check to PII detection older than its price" */
  it.each(cases)("switches it on for $who without the price", async (given) => {
    const { access, kind, says, isAdmin } = given;
    reads.access = accessOf(access);
    reads.terms = termsOf(kind);
    const user = await turnOn({ isAdmin, isOlder: true });

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(dialog).toHaveTextContent("Switch on PII detection?");
    expect(within(dialog).getByText(says)).toBeInTheDocument();
    expect(within(dialog).queryByTestId("pii-switch-on") !== null).toBe(isAdmin);
    await user.click(within(dialog).getByRole("button", { name: "Use the simple check" }));

    expect(reads.run).toHaveBeenCalledExactlyOnceWith({});
    expect(reads.accept).not.toHaveBeenCalled();
  });

  /** @scenario "The dialog offers the simple check to PII detection older than its price" */
  it("offers to read the terms again beside the plan page when they could not be read", async () => {
    reads.access = accessOf(NO_PLAN);
    reads.terms = { isError: true };
    const user = await turnOn({ canUpgrade: true, isOlder: true });

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(dialog).toHaveTextContent("We couldn't check whether this one can run");
    expect(within(dialog).getByRole("link", { name: "Upgrade plan" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));

    expect(reads.readAgain).toHaveBeenCalledExactlyOnceWith("terms");
    expect(reads.run).not.toHaveBeenCalled();
  });

  /** @scenario "The dialog offers the simple check to PII detection older than its price" */
  it("offers it to an admin also where the currency cannot be read", async () => {
    reads.access = accessOf(PRICE_NOT_ACCEPTED);
    reads.terms = termsOf("not_accepted");
    reads.detected = { isError: true };
    const user = await turnOn({ isAdmin: true, isOlder: true });

    await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByTestId("pii-switch-on")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Use the simple check" }));

    expect(reads.run).toHaveBeenCalledExactlyOnceWith({});
    expect(reads.accept).not.toHaveBeenCalled();
  });

  /** @scenario "The dialog offers the simple check to PII detection older than its price" */
  /** @scenario "The dialog says why PII detection cannot be switched on" */
  it.each([
    { isOlder: true, says: UPGRADE },
    { isOlder: false, says: "PII detection needs a paid plan." },
  ])("leads to the plan page where the member may change the plan: $says", async (given) => {
    reads.access = accessOf(NO_PLAN);
    reads.terms = termsOf("charged");
    const user = await turnOn({ canUpgrade: true, isOlder: given.isOlder });

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(within(dialog).getByText(given.says)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("link", { name: "Upgrade plan" }));

    expect(user.host.navigations).toEqual(["/settings/subscription"]);
    expect(reads.run).not.toHaveBeenCalled();
  });

  /** @scenario "The dialog offers the simple check to PII detection older than its price" */
  it.each([
    { where: "for a newer one", access: NO_PLAN, kind: "charged", isOlder: false },
    { where: "without the licence", access: NO_PLAN, kind: "licensed", isOlder: true },
    { where: "where the model answers", access: undefined, kind: "not_accepted", isOlder: true },
  ])("does not offer it $where", async ({ access, kind, isOlder }) => {
    reads.access = accessOf(access);
    reads.terms = termsOf(kind);
    await turnOn({ isOlder });

    expect(await screen.findByTestId("pii-price-dialog")).not.toHaveTextContent("simple check");
    expect(screen.queryByTestId("pii-use-simple-check")).toBeNull();
  });
});

describe("given a self-hosted server without the licence", () => {
  /** @scenario "A self-hosted server without the licence says only what it needs" */
  it("says it needs the licence, with no price and no button to switch it on", async () => {
    reads.access = accessOf({
      reason: "PII detection needs an Enterprise licence.",
      howToEnable: "Add an Enterprise licence to this server to use it.",
      upgrade: true,
    });
    reads.terms = termsOf("licensed", null);
    await turnOn({ isAdmin: true, isSelfHosted: true });

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(
      within(dialog).getByText("PII detection needs an Enterprise licence."),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Activate a license" })).toHaveAttribute(
      "href",
      "/settings/license",
    );
    expect(dialog).not.toHaveTextContent("costs");
    expect(dialog).not.toHaveTextContent("Add an Enterprise licence");
    expect(screen.queryByTestId("pii-switch-on")).toBeNull();
    expect(reads.run).not.toHaveBeenCalled();
  });
});
