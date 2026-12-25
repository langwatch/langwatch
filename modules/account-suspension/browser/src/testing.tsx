/**
 * Test double for the account suspension procedures: an in-memory backend whose reads re-render
 * on change, whose writes record their input and answer from a replaceable handler.
 */

import type {
  AccountSuspensionDecided,
  AccountSuspensionList,
  AccountSuspensionPreview,
  AccountSuspensionPreviewList,
  AccountSuspensionView,
} from "@langwatch/account-suspension-contract";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ReactElement } from "react";
import { useState, useSyncExternalStore } from "react";

type Mutation = "decisionOptions" | "decide";
type Handler = (input: unknown) => unknown;

export const PASSKEY_OPTIONS = {
  challenge: "c2lnbi10aGlzLWV4YWN0LWhhc2gtcGxlYXNl",
  rpId: "localhost",
  timeout: 60_000,
  userVerification: "required" as const,
  allowCredentials: [{ id: "Y3JlZC0x", type: "public-key" as const, transports: ["internal"] }],
};

export const PASSKEY_ASSERTION = {
  id: "Y3JlZC0x",
  rawId: "Y3JlZC0x",
  type: "public-key" as const,
  response: { clientDataJSON: "Y2xpZW50", authenticatorData: "YXV0aA", signature: "c2ln" },
  clientExtensionResults: {},
};

const ZERO = {
  accountRetired: false,
  memberships: 0,
  apiKeys: 0,
  legacyProjectKeys: 0,
  virtualKeys: 0,
  attributedVirtualKeys: 0,
  triggers: 0,
  runners: 0,
  runnersConfigured: true,
};

export function suspension(overrides: Partial<AccountSuspensionView> = {}): AccountSuspensionView {
  return {
    id: "suspension_1",
    userId: "user_sam",
    userEmail: "sam@example.test",
    status: "active",
    reason: "abuse report",
    actor: { kind: "operator", operatorUserId: "user_olivia" },
    failedSteps: [],
    retries: 0,
    counts: { ...ZERO, accountRetired: true, apiKeys: 2, memberships: 1 },
    needsHuman: [],
    suspendedAt: "2026-11-28T10:00:00.000Z",
    lastRunAt: "2026-11-28T10:00:01.000Z",
    liftedAt: null,
    liftedByUserId: null,
    liftReason: null,
    ...overrides,
  };
}

export function preview(
  overrides: Partial<AccountSuspensionPreview> = {},
): AccountSuspensionPreview {
  return {
    userId: "user_sam",
    userEmail: "sam@example.test",
    userName: "Sam",
    ownOrganizations: [{ organizationId: "org_sam", organizationName: "Sam's org", projects: 2 }],
    sharedOrganizations: [
      {
        organizationId: "org_team",
        organizationName: "Team org",
        otherActiveMembers: 2,
        otherMembers: [{ userId: "user_ravi", email: "ravi@example.test" }],
        projects: 1,
      },
    ],
    paidSeatOrganizations: [],
    openSuspension: null,
    ...overrides,
  };
}

class FakeAccountSuspensionBackend {
  overview: AccountSuspensionList | undefined;
  overviewError: unknown = null;
  /** The preview of each id; an id not listed is refused as nobody. */
  previews = new Map<string, AccountSuspensionPreviewList["accounts"][number]>();
  previewError: unknown = null;
  readonly previewed: string[][] = [];
  readonly calls: { procedure: Mutation; input: unknown }[] = [];
  handlers: Partial<Record<Mutation, Handler>> = {};
  private version = 0;
  private readonly listeners = new Set<() => void>();

  reset() {
    this.overview = { hasPasskey: true, suspensions: [] };
    this.overviewError = null;
    this.previews = new Map([
      ["user_sam", { userId: "user_sam", outcome: "previewed", preview: preview() }],
    ]);
    this.previewError = null;
    this.previewed.length = 0;
    this.calls.length = 0;
    this.handlers = {};
    this.changed();
  }

  changed() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = () => this.version;

  callsTo(procedure: Mutation): unknown[] {
    return this.calls.filter((call) => call.procedure === procedure).map((call) => call.input);
  }

  answer(procedure: Mutation, input: unknown): unknown {
    this.calls.push({ procedure, input });
    const handler = this.handlers[procedure];
    if (handler) return handler(input);
    if (procedure === "decisionOptions") return { options: PASSKEY_OPTIONS, issuedAtMs: 1_000 };
    return {
      action: "suspend",
      outcomes: [
        {
          userId: "user_sam",
          outcome: "suspended",
          result: { suspension: suspension(), changed: { ...ZERO, apiKeys: 2 } },
        },
      ],
    } satisfies AccountSuspensionDecided;
  }

  previewOf(userIds: readonly string[]): AccountSuspensionPreviewList {
    return {
      accounts: userIds.map(
        (userId) =>
          this.previews.get(userId) ?? {
            userId,
            outcome: "refused",
            code: "account_suspension_user_not_found",
            message: "No account has this user id.",
          },
      ),
    };
  }
}

export const backend = new FakeAccountSuspensionBackend();

function mutation(procedure: Mutation) {
  return {
    useMutation: () => {
      const [isPending, setPending] = useState(false);
      return {
        isPending,
        mutateAsync: async (input?: unknown) => {
          setPending(true);
          try {
            return await backend.answer(procedure, input);
          } finally {
            setPending(false);
          }
        },
      };
    },
  };
}

/** Stands in for `createModuleApi`: `vi.mock("@langwatch/api/web")` to answer with it. */
export const createFakeAccountSuspensionApi = () => fakeAccountSuspensionApi;

const fakeAccountSuspensionApi = {
  accountSuspension: {
    overview: {
      useQuery: () => {
        useSyncExternalStore(backend.subscribe, backend.snapshot);
        return {
          data: backend.overview,
          error: backend.overviewError,
          isLoading: false,
          refetch: async () => {
            backend.changed();
            return { data: backend.overview };
          },
        };
      },
    },
    preview: {
      useQuery: (input: { userIds: string[] }, options: { enabled: boolean }) => {
        useSyncExternalStore(backend.subscribe, backend.snapshot);
        if (!options.enabled) return { data: undefined, error: null, isLoading: false };
        const asked = input.userIds.join();
        const seen = backend.previewed.some((ids) => ids.join() === asked);
        if (!seen) backend.previewed.push(input.userIds);
        return backend.previewError
          ? { data: undefined, error: backend.previewError, isLoading: false }
          : { data: backend.previewOf(input.userIds), error: null, isLoading: false };
      },
    },
    decisionOptions: mutation("decisionOptions"),
    decide: mutation("decide"),
  },
};

export function renderSuspensions(element: ReactElement) {
  return renderWithDesignSystem(element);
}
