/**
 * @vitest-environment jsdom
 *
 * What switching PII detection on asks, in each currency and where it has no price.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { usePiiPriceConfirm } from "../../../behavior/use-pii-price-confirm.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import { PiiPriceConfirm } from "../pii-price-confirm.tsx";
import { PiiPriceDialog } from "../pii-price-dialog.tsx";

type Read = { data?: unknown; isLoading?: boolean; isError?: boolean };

const reads = vi.hoisted(() => ({
  access: {} as Read,
  plan: {} as Read,
  billed: {} as Read,
  detected: {} as Read,
  readAgain: vi.fn(),
  run: vi.fn(),
}));

vi.mock("../../../behavior/monitor-api.ts", () => {
  const query = (name: "access" | "plan" | "billed" | "detected") => ({
    useQuery: (_input: unknown, { enabled }: { enabled: boolean }) => ({
      ...(enabled ? reads[name] : {}),
      refetch: () => reads.readAgain(name),
    }),
  });
  return {
    monitorApi: {
      evaluations: { availableEvaluators: query("access") },
      plan: { getActivePlan: query("plan") },
      currency: { billedCurrency: query("billed"), detectCurrency: query("detected") },
    },
  };
});

const accessOf = (unavailable?: Record<string, unknown>): Read => ({
  data: { "presidio/pii_detection": { unavailable } },
});

function SwitchOn() {
  const piiPrice = usePiiPriceConfirm();
  return (
    <>
      <button onClick={() => piiPrice.ask({ isPii: true, run: reads.run })}>Turn on</button>
      <PiiPriceDialog projectId="proj-1" asked={piiPrice} />
    </>
  );
}

async function turnOn({ piiPriced = true }: { piiPriced?: boolean } = {}) {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderWithMonitorHost(
    <SwitchOn />,
    new FakeMonitorHost({
      piiPriced,
      scope: { organizationId: "org-1" },
      grants: new Set(["evaluations:manage", "organization:view"]),
    }),
  );
  await user.click(screen.getByText("Turn on"));
  return user;
}

const EUROS = "PII detection costs €0.425 per 1M characters it reads, excl. VAT.";
const DOLLARS = "PII detection costs $0.50 per 1M characters it reads.";

beforeEach(() => {
  reads.access = accessOf();
  reads.plan = { data: { type: "FREE" } };
  reads.billed = {};
  reads.detected = {};
  reads.readAgain.mockReset();
  reads.run.mockReset();
});

describe("given a peer's check that runs PII detection without a yes", () => {
  const offer = (piiPriced: boolean) =>
    renderWithMonitorHost(
      <PiiPriceConfirm projectId="proj-1" name="Block PII" onConfirm={reads.run} />,
      new FakeMonitorHost({ piiPriced, scope: { organizationId: "org-1" } }),
    );

  /** @scenario "PII detection that is on without a yes offers its price again" */
  it("shows the price, and hands over the yes", async () => {
    reads.detected = { data: { currency: "USD" } };
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    offer(true);

    await user.click(screen.getByRole("button", { name: "Confirm the price of Block PII" }));
    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(dialog).toHaveTextContent("Confirm the price of PII detection?");
    expect(dialog).toHaveTextContent(DOLLARS);
    await user.click(within(dialog).getByRole("button", { name: "Confirm price" }));

    expect(reads.run).toHaveBeenCalledOnce();
  });

  /** @scenario "Where PII detection has no price it is switched on without a question" */
  it("offers nothing where PII detection has no price", () => {
    offer(false);

    expect(screen.queryByTestId("pii-confirm-price")).toBeNull();
  });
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
    expect(reads.run).toHaveBeenCalledExactlyOnceWith({ confirmsPiiPrice: true });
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

describe("given PII detection that has no price", () => {
  /** @scenario "Where PII detection has no price it is switched on without a question" */
  it("opens no dialog and switches it on without a yes", async () => {
    await turnOn({ piiPriced: false });

    await waitFor(() => expect(reads.run).toHaveBeenCalledExactlyOnceWith({}));
    expect(screen.queryByTestId("pii-price-dialog")).toBeNull();
  });

  /** @scenario "A self-hosted server without the licence says only what it needs" */
  it("says it needs the licence, with no price and no button to switch it on", async () => {
    reads.access = accessOf({
      reason: "PII detection needs an Enterprise licence.",
      howToEnable: "Add an Enterprise licence to this server to use it.",
      upgrade: true,
    });
    await turnOn({ piiPriced: false });

    const dialog = await screen.findByTestId("pii-price-dialog");
    expect(
      within(dialog).getByText("PII detection needs an Enterprise licence."),
    ).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("costs");
    expect(dialog).not.toHaveTextContent("Add an Enterprise licence");
    expect(screen.queryByTestId("pii-switch-on")).toBeNull();
    expect(reads.run).not.toHaveBeenCalled();
  });
});
