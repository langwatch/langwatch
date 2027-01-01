/**
 * @vitest-environment jsdom
 * The Banned email domains page over the real tRPC client and query cache, with only the network
 * answered by an in-memory organization backend.
 * @see modules/ops/specs/banned-email-domains-page.feature
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import {
  answeringUiTransport,
  type UiProcedureCall,
  UiProcedureRefusal,
} from "@langwatch/browser/testing-transport";
import type { BannedEmailDomain } from "@langwatch/organization-contract";
import { screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { opsApi } from "../../../behavior/ops-api.ts";
import { fakeOpsHost, renderWithOpsHost } from "../../../testing.tsx";
import { BannedEmailDomainsContent } from "../ui/sections/banned-email-domains-content.tsx";

const AT = Date.parse("2026-12-02T16:42:00Z");

/** The organization module's procedures as the wire reaches them, over a list in memory. */
class OrganizationBackend {
  rows: BannedEmailDomain[] = [];
  calls: string[] = [];
  refuseBanWith: string | null = null;
  refuseUnbanWith: string | null = null;
  refuseListWith: string | null = null;
  /** Holds every ban until the test releases it. */
  held: Promise<void> | null = null;
  /** Holds every list read until released; the read answers the list as it was when asked. */
  heldFind: Promise<void> | null = null;

  readonly answer = async ({ path, input }: UiProcedureCall): Promise<unknown> => {
    this.calls.push(path);
    const body = (input ?? {}) as { domain?: string; reason?: string };
    if (path === "bannedEmailDomains.find") {
      if (this.refuseListWith) throw new UiProcedureRefusal(this.refuseListWith, 403);
      const asked = this.rows;
      await this.heldFind;
      return asked;
    }
    if (path === "bannedEmailDomains.ban") {
      await this.held;
      if (this.refuseBanWith) throw new UiProcedureRefusal(this.refuseBanWith, 422);
      const row = banned({ domain: body.domain ?? "", reason: body.reason ?? null });
      this.rows = [row, ...this.rows];
      return [row];
    }
    if (path === "bannedEmailDomains.unban") {
      if (this.refuseUnbanWith) throw new UiProcedureRefusal(this.refuseUnbanWith, 404);
      this.rows = this.rows.filter((row) => row.domain !== body.domain);
      return { ok: true };
    }
    throw new Error(`the page called ${path}, which this backend does not answer`);
  };
}

const banned = (overrides: Partial<BannedEmailDomain>): BannedEmailDomain => ({
  domain: "spam-one.example",
  reason: "Sign-up wave",
  bannedBy: { userId: "user_olivia", email: "olivia@acme.example" },
  via: "ops",
  staffAccessRequestId: null,
  createdAt: AT,
  ...overrides,
});

let backend: OrganizationBackend;

beforeEach(() => {
  backend = new OrganizationBackend();
});

function renderPage({ host = fakeOpsHost() } = {}) {
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  renderWithOpsHost(
    <opsApi.Provider client={answeringUiTransport(backend.answer)} queryClient={queryClient}>
      <BannedEmailDomainsContent />
    </opsApi.Provider>,
    { host },
  );
  return { host, queryClient };
}

const finds = () => backend.calls.filter((path) => path === "bannedEmailDomains.find").length;

describe("Banned email domains", () => {
  describe("when no domain is banned", () => {
    /** @scenario "The page says no domain is banned yet" */
    it("says so and names what code refuses", async () => {
      renderPage();

      expect(await screen.findByText("No domain is banned.")).toBeInTheDocument();
      expect(screen.getByTestId("banned-email-domains-floor")).toHaveTextContent(
        /Refused in code while this installation refuses throwaway addresses/,
      );
    });
  });

  describe("when an operator bans a domain", () => {
    /** @scenario "An operator bans a domain with a reason and sees it listed" */
    it("lists it with who, when and the Ops screen, and clears the form", async () => {
      renderPage();
      await screen.findByText("No domain is banned.");

      await userEvent.type(screen.getByLabelText("Domain to ban"), "spam-one.example");
      await userEvent.type(screen.getByLabelText("Reason (optional)"), "Sign-up wave");
      await userEvent.click(screen.getByRole("button", { name: "Ban domain" }));

      const row = await screen.findByTestId("banned-email-domain-row");
      expect(within(row).getByText("spam-one.example")).toBeInTheDocument();
      expect(within(row).getByText("Sign-up wave")).toBeInTheDocument();
      expect(within(row).getByText("olivia@acme.example")).toBeInTheDocument();
      expect(within(row).getByText("Ops screen")).toBeInTheDocument();
      await waitFor(() => expect(screen.getByLabelText("Domain to ban")).toHaveValue(""));
      expect(screen.getByLabelText("Reason (optional)")).toHaveValue("");
    });
  });

  describe("when a ban and an unban are confirmed", () => {
    /** @scenario "A confirmed ban or unban shows without another read" */
    it("shows each server answer in the table and never reads the list again", async () => {
      backend.rows = [banned({})];
      renderPage();
      await screen.findByRole("button", { name: "Unban spam-one.example" });
      backend.refuseListWith = "forbidden";

      await userEvent.type(screen.getByLabelText("Domain to ban"), "spam-two.example");
      await userEvent.click(screen.getByRole("button", { name: "Ban domain" }));
      expect(await screen.findByText("spam-two.example")).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Unban spam-one.example" }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: "Unban" }));

      await waitFor(() => expect(screen.queryByText("spam-one.example")).not.toBeInTheDocument());
      expect(screen.getAllByTestId("banned-email-domain-row")).toHaveLength(1);
      expect(finds()).toBe(1);
    });
  });

  describe("when a list read is still running as a ban lands", () => {
    /** @scenario "A list read that was already running does not hide a confirmed ban" */
    it("keeps the banned domain listed after the older read finishes", async () => {
      const { queryClient } = renderPage();
      await screen.findByText("No domain is banned.");
      let release = () => undefined as void;
      backend.heldFind = new Promise<void>((resolve) => {
        release = resolve;
      });
      void queryClient.refetchQueries();
      await waitFor(() => expect(finds()).toBe(2));

      await userEvent.type(screen.getByLabelText("Domain to ban"), "spam-two.example");
      await userEvent.click(screen.getByRole("button", { name: "Ban domain" }));
      expect(await screen.findByText("spam-two.example")).toBeInTheDocument();
      release();

      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.getByText("spam-two.example")).toBeInTheDocument();
    });
  });

  describe("when the server refuses a ban", () => {
    /** @scenario "A refused ban shows its reason under the form" */
    it.each([
      ["banned_email_domain_bare_suffix", "That is a bare or public suffix"],
      ["banned_email_domain_duplicate", "That domain is already banned"],
      ["banned_email_domain_invalid", "That is not a valid domain name"],
      ["banned_email_domain_mail_provider", "That is a consumer mail provider"],
    ])("shows %s inline and keeps what was typed", async (code, title) => {
      backend.refuseBanWith = code;
      renderPage();
      await screen.findByText("No domain is banned.");

      await userEvent.type(screen.getByLabelText("Domain to ban"), "com");
      await userEvent.click(screen.getByRole("button", { name: "Ban domain" }));

      const alert = await screen.findByTestId("banned-email-domains-refusal");
      expect(alert).toHaveTextContent(title);
      expect(screen.getByLabelText("Domain to ban")).toHaveValue("com");
    });
  });

  describe("when the operator edits the form after a refusal", () => {
    /** @scenario "Editing the form clears the last refusal" */
    it("clears the refusal and keeps what was typed", async () => {
      backend.refuseBanWith = "banned_email_domain_bare_suffix";
      renderPage();
      await screen.findByText("No domain is banned.");
      await userEvent.type(screen.getByLabelText("Domain to ban"), "com");
      await userEvent.click(screen.getByRole("button", { name: "Ban domain" }));
      await screen.findByTestId("banned-email-domains-refusal");

      await userEvent.type(screen.getByLabelText("Domain to ban"), "pany.example");

      expect(screen.queryByTestId("banned-email-domains-refusal")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Domain to ban")).toHaveValue("company.example");
    });
  });

  describe("when a ban is still running", () => {
    /** @scenario "The ban form is read-only while a ban runs" */
    it("keeps both fields read-only until the ban lands, then clears them", async () => {
      let release = () => undefined as void;
      backend.held = new Promise<void>((resolve) => {
        release = resolve;
      });
      renderPage();
      await screen.findByText("No domain is banned.");
      await userEvent.type(screen.getByLabelText("Domain to ban"), "spam-one.example");
      await userEvent.click(screen.getByRole("button", { name: "Ban domain" }));

      await waitFor(() => expect(screen.getByLabelText("Domain to ban")).toBeDisabled());
      expect(screen.getByLabelText("Reason (optional)")).toBeDisabled();

      release();
      await screen.findByTestId("banned-email-domain-row");
      await waitFor(() => expect(screen.getByLabelText("Domain to ban")).toBeEnabled());
      expect(screen.getByLabelText("Domain to ban")).toHaveValue("");
    });
  });

  describe("when an operator unbans a domain", () => {
    /** @scenario "An operator unbans a domain after confirming" */
    it("asks first, says who can sign up again, and unbans only once confirmed", async () => {
      backend.rows = [banned({})];
      renderPage();

      await userEvent.click(await screen.findByRole("button", { name: "Unban spam-one.example" }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent("can sign up again unless a parent domain is also banned");
      expect(backend.calls).not.toContain("bannedEmailDomains.unban");

      await userEvent.click(within(dialog).getByRole("button", { name: "Unban" }));

      await waitFor(() =>
        expect(screen.queryByTestId("banned-email-domain-row")).not.toBeInTheDocument(),
      );
      expect(backend.calls.filter((path) => path === "bannedEmailDomains.unban")).toHaveLength(1);
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    });
  });

  describe("when the server refuses an unban", () => {
    /** @scenario "A refused unban says so and keeps the row" */
    it("raises the refusal, keeps the dialog open and keeps the row", async () => {
      backend.rows = [banned({})];
      backend.refuseUnbanWith = "banned_email_domain_not_found";
      const { host } = renderPage();

      await userEvent.click(await screen.findByRole("button", { name: "Unban spam-one.example" }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: "Unban" }));

      await waitFor(() => expect(host.recording.failures).toHaveLength(1));
      expect(host.recording.failures[0]?.fallbackTitle).toBe("Couldn't unban the domain");
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(screen.getByTestId("banned-email-domain-row")).toBeInTheDocument();
    });
  });

  describe("when the list cannot be read", () => {
    /** @scenario "A list that cannot be read offers to try again" */
    it("says so with Try again, and reads the list again when asked", async () => {
      backend.rows = [banned({})];
      backend.refuseListWith = "forbidden";
      renderPage();

      expect(await screen.findByText("Couldn't load the banned domains")).toBeInTheDocument();
      backend.refuseListWith = null;
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(await screen.findByTestId("banned-email-domain-row")).toBeInTheDocument();
    });
  });

  describe("when an agent banned a domain", () => {
    /** @scenario "A ban an agent made reads as approved through an agent" */
    it("reads Agent, approved under Via", async () => {
      backend.rows = [
        banned({ domain: "spam-two.example", via: "agent", staffAccessRequestId: "req_1" }),
      ];
      renderPage();

      expect(
        within(await screen.findByTestId("banned-email-domain-row")).getByText("Agent, approved"),
      ).toBeInTheDocument();
    });
  });
});
