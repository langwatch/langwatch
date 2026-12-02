/**
 * @vitest-environment jsdom
 * The Banned email domains page over an in-memory organization backend.
 * @see modules/ops/specs/banned-email-domains-page.feature
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithOpsHost } from "../../../testing.tsx";
import { BannedEmailDomainsContent } from "../ui/sections/banned-email-domains-content.tsx";

type Row = {
  domain: string;
  reason: string | null;
  bannedBy: { userId: string; email: string | null };
  via: "ops" | "agent";
  staffAccessRequestId: string | null;
  createdAt: number;
};

const backend = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    rows: [] as Row[],
    version: 0,
    refuseBanWith: null as string | null,
    unbanned: [] as string[],
    errors: new Map<unknown, unknown>(),
  };
  const changed = () => {
    state.version++;
    for (const listener of listeners) listener();
  };
  return {
    state,
    changed,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

function handledError(code: string, httpStatus: number) {
  return Object.assign(new Error(code), {
    data: { error: { code, httpStatus, fault: "customer", meta: {} } },
  });
}

/** A mutation hook over a function; its last refusal is kept in the backend, by function. */
function fakeMutation<I, O>(run: (input: I) => Promise<O>) {
  return (options?: { onSuccess?: (output: O) => unknown }) => {
    useSyncExternalStore(backend.subscribe, () => backend.state.version);
    return {
      isPending: false,
      error: backend.state.errors.get(run) ?? null,
      mutate: (input: I) => {
        backend.state.errors.delete(run);
        return run(input).then(
          async (output) => {
            await options?.onSuccess?.(output);
            backend.changed();
          },
          (error: unknown) => {
            backend.state.errors.set(run, error);
            backend.changed();
          },
        );
      },
    };
  };
}

vi.mock("../../../behavior/ops-api.ts", () => {
  const ban = async ({ domain, reason }: { domain: string; reason?: string }) => {
    if (backend.state.refuseBanWith) throw handledError(backend.state.refuseBanWith, 422);
    const row: Row = {
      domain,
      reason: reason ?? null,
      bannedBy: { userId: "user_olivia", email: "olivia@acme.io" },
      via: "ops",
      staffAccessRequestId: null,
      createdAt: Date.parse("2026-12-02T16:42:00Z"),
    };
    backend.state.rows = [row, ...backend.state.rows];
    return [row];
  };
  const unban = async ({ domain }: { domain: string }) => {
    backend.state.unbanned.push(domain);
    backend.state.rows = backend.state.rows.filter((row) => row.domain !== domain);
    return { ok: true as const };
  };
  return {
    api: {
      useUtils: () => ({ bannedEmailDomains: { find: { invalidate: async () => undefined } } }),
      bannedEmailDomains: {
        find: {
          useQuery: () => {
            useSyncExternalStore(backend.subscribe, () => backend.state.version);
            return { data: backend.state.rows, isLoading: false, error: null };
          },
        },
        ban: { useMutation: fakeMutation(ban) },
        unban: { useMutation: fakeMutation(unban) },
      },
    },
  };
});

beforeEach(() => {
  backend.state.rows = [];
  backend.state.refuseBanWith = null;
  backend.state.unbanned = [];
  backend.state.errors.clear();
});

const banned = (overrides: Partial<Row>): Row => ({
  domain: "spam-one.example",
  reason: "Sign-up wave",
  bannedBy: { userId: "user_olivia", email: "olivia@acme.io" },
  via: "ops",
  staffAccessRequestId: null,
  createdAt: Date.parse("2026-12-02T16:42:00Z"),
  ...overrides,
});

describe("Banned email domains", () => {
  describe("when no domain is banned", () => {
    /** @scenario "The page says no domain is banned yet" */
    it("says so and names what code always refuses", () => {
      renderWithOpsHost(<BannedEmailDomainsContent />);

      expect(screen.getByText("No domain is banned.")).toBeInTheDocument();
      expect(screen.getByTestId("banned-email-domains-floor")).toHaveTextContent(
        /Always refused, in code/,
      );
    });
  });

  describe("when an operator bans a domain", () => {
    /** @scenario "An operator bans a domain with a reason and sees it listed" */
    it("lists it with the reason, who, when and the Ops screen, and clears the form", async () => {
      renderWithOpsHost(<BannedEmailDomainsContent />);

      await userEvent.type(screen.getByLabelText("Domain to ban"), "spam-one.example");
      await userEvent.type(screen.getByLabelText("Reason (optional)"), "Sign-up wave");
      await userEvent.click(screen.getByRole("button", { name: "Ban domain" }));

      const row = await screen.findByTestId("banned-email-domain-row");
      expect(within(row).getByText("spam-one.example")).toBeInTheDocument();
      expect(within(row).getByText("Sign-up wave")).toBeInTheDocument();
      expect(within(row).getByText("olivia@acme.io")).toBeInTheDocument();
      expect(within(row).getByText("Ops screen")).toBeInTheDocument();
      await waitFor(() => expect(screen.getByLabelText("Domain to ban")).toHaveValue(""));
      expect(screen.getByLabelText("Reason (optional)")).toHaveValue("");
    });
  });

  describe("when the server refuses a ban", () => {
    /** @scenario "A refused ban shows its reason under the form" */
    it.each([
      ["banned_email_domain_bare_suffix", "That is a bare suffix"],
      ["banned_email_domain_duplicate", "That domain is already banned"],
      ["banned_email_domain_invalid", "That is not a valid domain name"],
    ])("shows %s inline and keeps what was typed", async (code, title) => {
      backend.state.refuseBanWith = code;
      renderWithOpsHost(<BannedEmailDomainsContent />);

      await userEvent.type(screen.getByLabelText("Domain to ban"), "com");
      await userEvent.click(screen.getByRole("button", { name: "Ban domain" }));

      const alert = await screen.findByTestId("banned-email-domains-refusal");
      expect(alert).toHaveTextContent(title);
      expect(screen.getByLabelText("Domain to ban")).toHaveValue("com");
    });
  });

  describe("when an operator unbans a domain", () => {
    /** @scenario "An operator unbans a domain after confirming" */
    it("asks first, says who can sign up again, and unbans only once confirmed", async () => {
      backend.state.rows = [banned({})];
      renderWithOpsHost(<BannedEmailDomainsContent />);

      await userEvent.click(screen.getByRole("button", { name: "Unban spam-one.example" }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(
        "People with an address on this domain, and its subdomains, will be able to sign up again straight away.",
      );
      expect(backend.state.unbanned).toEqual([]);

      await userEvent.click(within(dialog).getByRole("button", { name: "Unban" }));

      await waitFor(() => expect(backend.state.unbanned).toEqual(["spam-one.example"]));
      await act(async () => undefined);
      expect(screen.queryByTestId("banned-email-domain-row")).not.toBeInTheDocument();
    });
  });

  describe("when an agent banned a domain", () => {
    /** @scenario "A ban an agent made reads as approved through an agent" */
    it("reads Agent, approved under Via", () => {
      backend.state.rows = [
        banned({ domain: "spam-two.example", via: "agent", staffAccessRequestId: "req_1" }),
      ];
      renderWithOpsHost(<BannedEmailDomainsContent />);

      expect(
        within(screen.getByTestId("banned-email-domain-row")).getByText("Agent, approved"),
      ).toBeInTheDocument();
    });
  });
});
