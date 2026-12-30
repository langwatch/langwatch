/**
 * Renders the Credits box or the Usage card in the providers a page gives them, over a test host
 * that records where the page sent the buyer.
 */
import { UiHostServiceProvider } from "@langwatch/browser-host/capabilities";
import { UiFlagsService, type UiFlags } from "@langwatch/browser-host/feature-flag";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { Currency, StripeEnvironment } from "@langwatch/enterprise-billing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fireEvent, screen, within } from "@testing-library/react";

import {
  type BillingHostApi,
  BillingHostProvider,
  type BillingHostOrganization,
} from "../../../model/billing-host.ts";
import { CreditsSection, UsageCreditsSection } from "../credits-section.tsx";

/** The host a page gives the screens; records where the page left to and what it replaced. */
function testBillingHost({ query }: { query: Record<string, string> }) {
  const left: string[] = [];
  const replaced: string[] = [];
  const host = createApiFixture<BillingHostApi>(
    {
      organization: (): BillingHostOrganization => ({
        id: "org-1",
        name: "Acme",
        pricingModel: "SEAT_EVENT",
      }),
      activeTeamId: () => undefined,
      canInviteMembers: () => true,
      canReadMonthBreakdown: () => true,
      canReadHeldSeats: () => true,
      routeQuery: () => query,
      isSaaS: () => true,
      isDeploymentSettled: () => true,
      stripeEnvironment: (): StripeEnvironment => "test",
      navigate: () => undefined,
      replace: (to: string) => void replaced.push(to),
      leaveTo: (url: string) => void left.push(url),
      applicationOrigin: () => "http://localhost",
      succeeded: () => undefined,
      failed: () => undefined,
    },
    "BillingHostApi",
  );
  return { host, left, replaced };
}

export function render_({
  flagOn = true,
  modelFlagOn = false,
  canBuy = true,
  currency = "USD",
  query = {},
  usage = false,
}: {
  flagOn?: boolean;
  /** release_model_credits; `flagOn` is release_strict_credits. */
  modelFlagOn?: boolean;
  canBuy?: boolean;
  currency?: Currency;
  query?: Record<string, string>;
  usage?: boolean;
} = {}) {
  const { host, left, replaced } = testBillingHost({ query });
  const flags: UiFlags = {
    flag: ({ name }) =>
      (name === "release_strict_credits" && flagOn) ||
      (name === "release_model_credits" && modelFlagOn),
  };
  const section = usage ? (
    <UsageCreditsSection organizationId="org-1" />
  ) : (
    <CreditsSection
      organizationId="org-1"
      planName="Growth plan"
      currency={currency}
      canBuy={canBuy}
    />
  );
  renderWithDesignSystem(
    <UiHostServiceProvider value={new Map([[UiFlagsService.name, flags]])}>
      <BillingHostProvider value={host}>{section}</BillingHostProvider>
    </UiHostServiceProvider>,
  );
  return { left, replaced };
}

export const box = () => screen.getByTestId("credits-box");
export const rowText = (testId: string) => within(box()).getByTestId(testId).textContent ?? "";

export async function openDialog() {
  fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
  return screen.findByRole("dialog", { name: "Add credits" });
}
