/**
 * @vitest-environment jsdom
 * The "Allowed plus-address domains" section over the real tRPC client and query cache: the list
 * from organization, each change signed through the ops door, the passkey stubbed in the browser.
 * @see modules/ops/specs/plus-address-domains-page.feature
 */
import { PasskeyCancelledError } from "@langwatch/browser-host/passkey";
import { createUiQueryClient } from "@langwatch/browser/query-client";
import {
  answeringUiTransport,
  type UiProcedureCall,
  UiProcedureRefusal,
} from "@langwatch/browser/testing-transport";
import type {
  PlusAddressDomain,
  PlusAddressDomainDecision,
} from "@langwatch/organization-contract";
import { screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { opsApi } from "../../../behavior/ops-api.ts";
import { fakeOpsHost, renderWithOpsHost } from "../../../testing.tsx";
import { PlusAddressDomainsSection } from "../ui/sections/plus-address-domains-section.tsx";

const passkey = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock("@langwatch/browser-host/passkey", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  signWithPasskey: passkey.sign,
}));

const AT = Date.parse("2026-12-04T18:20:00Z");
const ASSERTION = {
  id: "Y3JlZC0x",
  rawId: "Y3JlZC0x",
  type: "public-key" as const,
  response: { clientDataJSON: "Y2xpZW50", authenticatorData: "YXV0aA", signature: "c2ln" },
  clientExtensionResults: {},
};

const allowed = (overrides: Partial<PlusAddressDomain>): PlusAddressDomain => ({
  domain: "acme-labs.example",
  reason: "Team testing",
  allowedBy: { userId: "user_olivia", email: "olivia@ops.example" },
  via: "ops",
  staffAccessRequestId: null,
  createdAt: AT,
  ...overrides,
});

/** organization's read and the ops door as the wire reaches them, over a list in memory. */
class AllowlistBackend {
  rows: PlusAddressDomain[] = [];
  enforced = true;
  calls: { path: string; input: unknown }[] = [];
  refuseListWith: string | null = null;
  refuseDecideWith: string | null = null;

  readonly answer = async ({ path, input }: UiProcedureCall): Promise<unknown> => {
    this.calls.push({ path, input });
    if (path === "plusAddressDomains.find") {
      if (this.refuseListWith) throw new UiProcedureRefusal(this.refuseListWith, 403);
      return { enforced: this.enforced, domains: this.rows };
    }
    if (path === "opsPlusAddressDomains.options") {
      return {
        options: {
          challenge: "challenge-over-the-change",
          rpId: "localhost",
          timeout: 60_000,
          userVerification: "required",
          allowCredentials: [],
        },
        issuedAtMs: AT,
        nonce: "nonce-1",
      };
    }
    if (path === "opsPlusAddressDomains.decide") {
      if (this.refuseDecideWith) throw new UiProcedureRefusal(this.refuseDecideWith, 422);
      const { change, domains, reason } = input as PlusAddressDomainDecision;
      if (change === "allow") {
        this.rows = [
          ...domains.map((domain) => allowed({ domain, reason: reason ?? null })),
          ...this.rows,
        ];
      } else {
        this.rows = this.rows.filter((row) => !domains.includes(row.domain));
      }
      return { change, changed: domains, unchanged: [] };
    }
    throw new Error(`the section called ${path}, which this backend does not answer`);
  };

  inputsTo(path: string): unknown[] {
    return this.calls.filter((call) => call.path === path).map((call) => call.input);
  }
}

let backend: AllowlistBackend;

beforeEach(() => {
  backend = new AllowlistBackend();
  passkey.sign.mockReset();
  passkey.sign.mockResolvedValue(ASSERTION);
});

function renderSection() {
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  renderWithOpsHost(
    <opsApi.Provider client={answeringUiTransport(backend.answer)} queryClient={queryClient}>
      <PlusAddressDomainsSection />
    </opsApi.Provider>,
    { host: fakeOpsHost() },
  );
}

async function allow({ domain, reason }: { domain: string; reason?: string }) {
  await userEvent.type(screen.getByPlaceholderText("your-domain.example"), domain);
  if (reason) await userEvent.type(screen.getByPlaceholderText("Reason (optional)"), reason);
  await userEvent.click(screen.getByRole("button", { name: "Allow domain" }));
}

describe("Allowed plus-address domains", () => {
  /** @scenario "The section lists each allowed domain with who allowed it, when and how" */
  it("lists each domain with who allowed it, when and how", async () => {
    backend.rows = [
      allowed({ domain: "acme-labs.example", via: "agent", staffAccessRequestId: "req_1" }),
      allowed({ domain: "langwatch.ai", reason: "Our own domain", allowedBy: null, via: "seed" }),
    ];
    renderSection();

    expect(
      await screen.findByRole("heading", { name: "Allowed plus-address domains" }),
    ).toBeInTheDocument();
    const [agentRow, seedRow] = await screen.findAllByTestId("plus-address-domain-row");
    expect(within(seedRow!).getByText("langwatch.ai")).toBeInTheDocument();
    expect(within(seedRow!).getByText("Migration")).toBeInTheDocument();
    expect(within(agentRow!).getByText("acme-labs.example")).toBeInTheDocument();
    expect(within(agentRow!).getByText("olivia@ops.example")).toBeInTheDocument();
    expect(within(agentRow!).getByText("Agent, approved")).toBeInTheDocument();
    expect(within(agentRow!).getByText(/2026/)).toBeInTheDocument();
  });

  /** @scenario "The section says no domain allows plus addresses yet" */
  it("says no domain allows plus addresses", async () => {
    renderSection();

    expect(await screen.findByText("No domain allows plus addresses.")).toBeInTheDocument();
  });

  /** @scenario "An operator allows a domain by signing with a passkey" */
  it("signs exactly the change, then lists the domain and clears the form", async () => {
    renderSection();
    await screen.findByText("No domain allows plus addresses.");

    await allow({ domain: "acme-labs.example", reason: "Team testing" });

    expect(await screen.findByTestId("plus-address-domain-row")).toHaveTextContent(
      "acme-labs.example",
    );
    expect(backend.inputsTo("opsPlusAddressDomains.options")).toEqual([
      { change: "allow", domains: ["acme-labs.example"], reason: "Team testing" },
    ]);
    expect(passkey.sign).toHaveBeenCalledWith(
      expect.objectContaining({ challenge: "challenge-over-the-change" }),
    );
    expect(backend.inputsTo("opsPlusAddressDomains.decide")).toEqual([
      {
        change: "allow",
        domains: ["acme-labs.example"],
        reason: "Team testing",
        issuedAtMs: AT,
        nonce: "nonce-1",
        assertion: ASSERTION,
      },
    ]);
    await waitFor(() => expect(screen.getByPlaceholderText("your-domain.example")).toHaveValue(""));
    expect(screen.getByPlaceholderText("Reason (optional)")).toHaveValue("");
  });

  /** @scenario "An operator removes a domain after confirming and signing" */
  it("removes a domain only after the confirmation and a passkey", async () => {
    backend.rows = [allowed({})];
    renderSection();

    await userEvent.click(
      within(await screen.findByTestId("plus-address-domain-row")).getByRole("button", {
        name: "Remove acme-labs.example",
      }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText("Stop allowing plus addresses on acme-labs.example?"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "New sign-ups with a plus address on this domain and its subdomains are refused again, unless a parent domain is still listed. Existing accounts are not touched.",
      ),
    ).toBeInTheDocument();
    expect(passkey.sign).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

    await waitFor(() =>
      expect(screen.queryByTestId("plus-address-domain-row")).not.toBeInTheDocument(),
    );
    expect(passkey.sign).toHaveBeenCalledOnce();
    expect(backend.inputsTo("opsPlusAddressDomains.options")).toEqual([
      { change: "remove", domains: ["acme-labs.example"] },
    ]);
  });

  /** @scenario "A cancelled or refused passkey changes nothing and says so" */
  it("keeps what was typed and says nothing changed when the passkey is cancelled", async () => {
    passkey.sign.mockRejectedValue(new PasskeyCancelledError());
    renderSection();
    await screen.findByText("No domain allows plus addresses.");

    await allow({ domain: "acme-labs.example", reason: "Team testing" });

    expect(await screen.findByTestId("plus-address-domains-refusal")).toHaveTextContent(
      "The passkey check did not finish",
    );
    expect(backend.inputsTo("opsPlusAddressDomains.decide")).toEqual([]);
    expect(screen.getByPlaceholderText("your-domain.example")).toHaveValue("acme-labs.example");
    expect(screen.getByPlaceholderText("Reason (optional)")).toHaveValue("Team testing");
  });

  /** @scenario "A refused change shows its reason under the form" */
  it.each([
    ["plus_address_domain_invalid", "That is not a valid domain name"],
    ["plus_address_domain_bare_suffix", "That is a bare or public suffix"],
    ["plus_address_domain_mail_provider", "That is a consumer mail provider"],
    ["plus_address_domain_duplicate", "That domain already allows plus addresses"],
  ])("shows %s inline and keeps what was typed", async (code, title) => {
    backend.refuseDecideWith = code;
    renderSection();
    await screen.findByText("No domain allows plus addresses.");

    await allow({ domain: "com" });

    expect(await screen.findByTestId("plus-address-domains-refusal")).toHaveTextContent(title);
    expect(screen.getByPlaceholderText("your-domain.example")).toHaveValue("com");
  });

  /** @scenario "An unlicensed self-hosted installation says the rule is not enforced" */
  it("says the rule needs an enterprise licence and still offers the form", async () => {
    backend.enforced = false;
    renderSection();

    expect(
      await screen.findByText(
        "Not enforced here: plus-address sign-ups are refused only with an enterprise licence.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow domain" })).toBeEnabled();
  });

  /** @scenario "A list that cannot be read offers to try again" */
  it("says the list could not be loaded, with Try again", async () => {
    backend.refuseListWith = "forbidden";
    renderSection();

    expect(await screen.findByText("Couldn't load the allowed domains")).toBeInTheDocument();
    backend.refuseListWith = null;
    backend.rows = [allowed({})];
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByTestId("plus-address-domain-row")).toBeInTheDocument();
  });
});
