/**
 * Renders the Credits box or the Usage card in the providers a page gives them, over a test host
 * that records where the page sent the buyer.
 */
import { UiHostServiceProvider } from "@langwatch/browser-host/capabilities";
import { UiFlagsService, type UiFlags } from "@langwatch/browser-host/feature-flag";
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { Currency, StripeEnvironment } from "@langwatch/enterprise-billing-contract";
import { fireEvent, render, screen, within } from "@testing-library/react";

import {
  BillingHostApi,
  BillingHostProvider,
  type BillingHostOrganization,
} from "../../../model/billing-host.ts";
import { CreditsSection, UsageCreditsSection } from "../credits-section.tsx";

class TestBillingHost extends BillingHostApi {
  readonly left: string[] = [];
  readonly replaced: string[] = [];
  constructor(private readonly query: Record<string, string> = {}) {
    super();
  }
  organization(): BillingHostOrganization {
    return { id: "org-1", name: "Acme", pricingModel: "SEAT_EVENT" };
  }
  activeTeamId(): string | undefined {
    return undefined;
  }
  canInviteMembers(): boolean {
    return true;
  }
  canReadMonthBreakdown(): boolean {
    return true;
  }
  canReadHeldSeats(): boolean {
    return true;
  }
  routeQuery(): Readonly<Record<string, string | undefined>> {
    return this.query;
  }
  isSaaS(): boolean {
    return true;
  }
  isDeploymentSettled(): boolean {
    return true;
  }
  stripeEnvironment(): StripeEnvironment {
    return "test";
  }
  navigate(): void {}
  replace(to: string): void {
    this.replaced.push(to);
  }
  leaveTo(url: string): void {
    this.left.push(url);
  }
  applicationOrigin(): string {
    return "http://localhost";
  }
  succeeded(): void {}
  failed(): void {}
}

export function render_({
  flagOn = true,
  canBuy = true,
  currency = "USD",
  query = {},
  usage = false,
}: {
  flagOn?: boolean;
  canBuy?: boolean;
  currency?: Currency;
  query?: Record<string, string>;
  usage?: boolean;
} = {}) {
  const host = new TestBillingHost(query);
  const flags: UiFlags = { flag: ({ name }) => name === "release_strict_credits" && flagOn };
  render(
    usage ? (
      <UsageCreditsSection organizationId="org-1" />
    ) : (
      <CreditsSection
        organizationId="org-1"
        planName="Growth plan"
        currency={currency}
        canBuy={canBuy}
      />
    ),
    {
      wrapper: ({ children }) => (
        <DesignSystemProvider forcedTheme="light">
          <UiHostServiceProvider value={new Map([[UiFlagsService.name, flags]])}>
            <BillingHostProvider value={host}>{children}</BillingHostProvider>
          </UiHostServiceProvider>
        </DesignSystemProvider>
      ),
    },
  );
  return host;
}

export const box = () => screen.getByTestId("credits-box");
export const rowText = (testId: string) => within(box()).getByTestId(testId).textContent ?? "";

export async function openDialog() {
  fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
  return screen.findByRole("dialog", { name: "Add credits" });
}
