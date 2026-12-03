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

import { fakeOpsHost, renderWithOpsHost } from "../../../testing.tsx";
import { BanDomainForm } from "../ui/blocks/ban-domain-form.tsx";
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
    refuseUnbanWith: null as string | null,
    listFailure: null as unknown,
    refetches: 0,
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
  return (options?: { onSuccess?: (output: O) => unknown; onError?: (error: unknown) => void }) => {
    useSyncExternalStore(backend.subscribe, () => backend.state.version);
    return {
      isPending: false,
      error: backend.state.errors.get(run) ?? null,
      reset: () => {
        if (backend.state.errors.delete(run)) backend.changed();
      },
      mutate: (input: I) => {
        backend.state.errors.delete(run);
        return run(input).then(
          async (output) => {
            await options?.onSuccess?.(output);
            backend.changed();
          },
          (error: unknown) => {
            options?.onError?.(error);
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
      bannedBy: { userId: "user_olivia", email: "olivia@acme.example" },
      via: "ops",
      staffAccessRequestId: null,
      createdAt: Date.parse("2026-12-02T16:42:00Z"),
    };
    backend.state.rows = [row, ...backend.state.rows];
    return [row];
  };
  const unban = async ({ domain }: { domain: string }) => {
    if (backend.state.refuseUnbanWith) throw handledError(backend.state.refuseUnbanWith, 404);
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
            const failure = backend.state.listFailure;
            return {
              data: failure ? undefined : backend.state.rows,
              isLoading: false,
              error: failure,
              refetch: async () => {
                backend.state.refetches++;
                backend.state.listFailure = null;
                backend.changed();
              },
            };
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
  backend.state.refuseUnbanWith = null;
  backend.state.listFailure = null;
  backend.state.refetches = 0;
  backend.state.unbanned = [];
  backend.state.errors.clear();
});

const banned = (overrides: Partial<Row>): Row => ({
  domain: "spam-one.example",
  reason: "Sign-up wave",
  bannedBy: { userId: "user_olivia", email: "olivia@acme.example" },
  via: "ops",
  staffAccessRequestId: null,
  createdAt: Date.parse("2026-12-02T16:42:00Z"),
  ...overrides,
});

describe("Banned email domains", () => {
  describe("when no domain is banned", () => {
    /** @scenario "The page says no domain is banned yet" */
    it("says so and names what code refuses", () => {
      renderWithOpsHost(<BannedEmailDomainsContent />);

      expect(screen.getByText("No domain is banned.")).toBeInTheDocument();
      expect(screen.getByTestId("banned-email-domains-floor")).toHaveTextContent(
        /Refused in code while this installation refuses throwaway addresses/,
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
      expect(within(row).getByText("olivia@acme.example")).toBeInTheDocument();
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

  describe("when the operator edits the form after a refusal", () => {
    /** @scenario "Editing the form clears the last refusal" */
    it("clears the refusal and keeps what was typed", async () => {
      backend.state.refuseBanWith = "banned_email_domain_bare_suffix";
      renderWithOpsHost(<BannedEmailDomainsContent />);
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
    it("keeps both fields read-only, so a success cannot clear a later edit", () => {
      renderWithOpsHost(
        <BanDomainForm
          domain="spam-one.example"
          reason=""
          onDomainChange={() => undefined}
          onReasonChange={() => undefined}
          onBan={() => undefined}
          pending
          error={null}
        />,
      );

      expect(screen.getByLabelText("Domain to ban")).toBeDisabled();
      expect(screen.getByLabelText("Reason (optional)")).toBeDisabled();
    });
  });

  describe("when an operator unbans a domain", () => {
    /** @scenario "An operator unbans a domain after confirming" */
    it("asks first, says who can sign up again, and unbans only once confirmed", async () => {
      backend.state.rows = [banned({})];
      renderWithOpsHost(<BannedEmailDomainsContent />);

      await userEvent.click(screen.getByRole("button", { name: "Unban spam-one.example" }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent("can sign up again unless a parent domain is also banned");
      expect(backend.state.unbanned).toEqual([]);

      await userEvent.click(within(dialog).getByRole("button", { name: "Unban" }));

      await waitFor(() => expect(backend.state.unbanned).toEqual(["spam-one.example"]));
      await act(async () => undefined);
      expect(screen.queryByTestId("banned-email-domain-row")).not.toBeInTheDocument();
    });
  });

  describe("when the server refuses an unban", () => {
    /** @scenario "A refused unban says so and keeps the row" */
    it("raises the refusal, keeps the dialog open and keeps the row", async () => {
      backend.state.rows = [banned({})];
      backend.state.refuseUnbanWith = "banned_email_domain_not_found";
      const host = fakeOpsHost();
      renderWithOpsHost(<BannedEmailDomainsContent />, { host });

      await userEvent.click(screen.getByRole("button", { name: "Unban spam-one.example" }));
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
      backend.state.rows = [banned({})];
      backend.state.listFailure = handledError("internal_error", 500);
      renderWithOpsHost(<BannedEmailDomainsContent />);

      expect(screen.getByText("Couldn't load the banned domains")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(backend.state.refetches).toBe(1);
      expect(await screen.findByTestId("banned-email-domain-row")).toBeInTheDocument();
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
