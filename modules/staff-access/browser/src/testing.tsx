/**
 * Test double for the staff access procedures: an in-memory backend whose reads re-render on
 * `setData`, whose writes record their input and answer from a replaceable handler.
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type {
  StaffAccessApprovalView,
  StaffAccessOverview,
  StaffAccessRequesterView,
  StaffAccessSessionView,
} from "@langwatch/staff-access-contract";
import { nowInstant } from "@langwatch/time";
import type { ReactElement } from "react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

type Mutation =
  | "enrolOptions"
  | "enrol"
  | "revokeRequester"
  | "approvalOptions"
  | "markApprovalPasskeyOptions"
  | "markApprovalPasskey"
  | "approve"
  | "deny"
  | "revokeSession"
  | "revokeAll"
  | "setNotificationPreference"
  | "subscribeWebPush"
  | "unsubscribeWebPush";

type Handler = (input: unknown) => unknown;

export const PASSKEY_OPTIONS = {
  challenge: "c2lnbi10aGlzLWV4YWN0LWhhc2gtcGxlYXNl",
  rpId: "localhost",
  timeout: 60_000,
  userVerification: "required" as const,
  allowCredentials: [{ id: "Y3JlZC0x", type: "public-key" as const, transports: ["internal"] }],
};

/** The operator's marked approval passkey: added a week before the test clock's requests. */
export const APPROVAL_PASSKEY = {
  name: "Work laptop",
  createdAt: "2026-10-26T09:00:00.000Z",
  usableFrom: "2026-10-27T09:00:00.000Z",
  markedAt: "2026-11-01T09:00:00.000Z",
};

/** A refusal as the tRPC transport carries it. */
export function handledError(code: string, httpStatus: number, meta: object = {}) {
  return Object.assign(new Error(code), {
    data: { error: { code, httpStatus, fault: "customer", meta } },
  });
}

function minutesFromNow(minutes: number): string {
  return nowInstant().add({ minutes }).toString();
}

export function requester(overrides: Partial<StaffAccessRequesterView> = {}) {
  return {
    id: "req_1",
    name: "laptop agent",
    createdAt: "2026-10-01T10:00:00.000Z",
    expiresAt: "2026-12-30T10:00:00.000Z",
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  } satisfies StaffAccessRequesterView;
}

export function session(overrides: Partial<StaffAccessSessionView> = {}) {
  return {
    requestId: "sar_1",
    status: "redeemed",
    scopes: ["org:metadata"],
    organizationId: "org_acme",
    organizationName: "ACME",
    functions: [
      {
        name: "org.snapshot",
        title: "Plan, member and project counts, creation and flags",
        scope: "org",
      },
    ],
    counterpartOrganizationId: null,
    counterpartOrganizationName: null,
    subjects: [],
    bannedDomains: [],
    reason: "check why the ACME evaluator fails",
    machine: "olivia-mbp",
    requestIp: "203.0.113.7",
    requesterName: "laptop agent",
    ownerUserId: "user_olivia",
    ownerEmail: "olivia@langwatch.ai",
    isOwnedByViewer: true,
    spendApproved: false,
    createdAt: "2026-11-02T09:00:00.000Z",
    expiresAt: "2026-11-02T09:10:00.000Z",
    approvedAt: "2026-11-02T09:01:00.000Z",
    redeemedAt: "2026-11-02T09:02:00.000Z",
    accessExpiresAt: minutesFromNow(30),
    revokedAt: null,
    ...overrides,
  } satisfies StaffAccessSessionView;
}

export function approvalView(overrides: Partial<StaffAccessApprovalView> = {}) {
  return {
    ...session({
      status: "pending",
      approvedAt: null,
      redeemedAt: null,
      accessExpiresAt: null,
      expiresAt: minutesFromNow(10),
    }),
    typedNameRequired: { withSpend: false, withoutSpend: false },
    spendOffered: false,
    copyGrant: [],
    typedAccountEmailRequired: false,
    suspendPreviews: null,
    ...overrides,
  } satisfies StaffAccessApprovalView;
}

class FakeStaffAccessBackend {
  overview: StaffAccessOverview | undefined;
  overviewError: unknown = null;
  approval: StaffAccessApprovalView | undefined;
  approvalError: unknown = null;
  /** The reader's staff access notification choice. */
  choice: "enabled" | "declined" | null = null;
  /** Another feature's notifications are on for the reader. */
  otherTopicOn = false;
  /** Answers an overview read still on its way; none once it was cancelled. */
  landOverviewRead: (() => void) | undefined;
  /** Answers a choice read still on its way; none once it was cancelled. */
  landChoiceRead: (() => void) | undefined;
  /** How many times a screen asked to read the overview again. */
  refetches = 0;
  readonly calls: { procedure: Mutation; input: unknown }[] = [];
  handlers: Partial<Record<Mutation, Handler>> = {};
  private version = 0;
  private readonly listeners = new Set<() => void>();

  reset() {
    this.overview = {
      hasPasskey: true,
      approvalPasskey: APPROVAL_PASSKEY,
      requesters: [requester()],
      sessions: [session()],
      awaitingYou: [],
    };
    this.overviewError = null;
    this.approval = approvalView();
    this.approvalError = null;
    this.choice = null;
    this.otherTopicOn = false;
    this.landOverviewRead = undefined;
    this.landChoiceRead = undefined;
    this.calls.length = 0;
    this.refetches = 0;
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
    return this.defaultAnswer(procedure, input);
  }

  private defaultAnswer(procedure: Mutation, input: unknown): unknown {
    switch (procedure) {
      case "setNotificationPreference": {
        const { topic, choice } = input as { topic: string; choice: "enabled" | "declined" };
        this.choice = choice;
        return { topic, choice, isAnyTopicEnabled: this.otherTopicOn || choice === "enabled" };
      }
      case "subscribeWebPush":
      case "unsubscribeWebPush":
        return { ok: true };
      case "enrolOptions":
      case "approvalOptions":
      case "markApprovalPasskeyOptions":
        return PASSKEY_OPTIONS;
      case "markApprovalPasskey":
        return APPROVAL_PASSKEY;
      case "enrol":
        return {
          requesterKey: "lwsr_lookup123_s3cr3t",
          requester: requester({ id: "req_new", name: "desk agent" }),
        };
      case "approve":
        return { ...this.approval, status: "approved", approvedAt: nowInstant().toString() };
      case "deny":
        return { ...this.approval, status: "denied" };
      case "revokeRequester":
      case "revokeSession":
        return { ok: true };
      case "revokeAll":
        return { revoked: 2, failed: 0 };
    }
  }
}

export const backend = new FakeStaffAccessBackend();

type QueryOptions = { refetchOnWindowFocus?: boolean | "always" };

function useQuery<T>(
  read: () => { data: T | undefined; error: unknown },
  { refetchOnWindowFocus }: QueryOptions = {},
) {
  useSyncExternalStore(backend.subscribe, backend.snapshot);
  useEffect(() => {
    const reread = () => backend.changed();
    if (refetchOnWindowFocus) window.addEventListener("focus", reread);
    return () => window.removeEventListener("focus", reread);
  }, [refetchOnWindowFocus]);
  const { data, error } = read();
  // As in the app, a failed reread keeps what was read before it.
  const lastRead = useRef<T | undefined>(undefined);
  if (!error) lastRead.current = data;
  return {
    data: lastRead.current,
    error: error ?? null,
    isLoading: false,
    refetch: async () => {
      backend.refetches += 1;
      backend.changed();
      return { data };
    },
  };
}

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

/** Stands in for `staffAccessApi`: `vi.mock` the binding module to answer with it. */
export const fakeStaffAccessApi = {
  useUtils: () => ({
    user: {
      getNotificationPreference: {
        cancel: async () => {
          backend.landChoiceRead = undefined;
        },
        setData: () => backend.changed(),
      },
    },
    notification: { webPushPublicKey: { fetch: async () => ({ publicKey: "vapid-key" }) } },
    staffAccess: {
      overview: {
        cancel: async () => {
          backend.landOverviewRead = undefined;
        },
        setData: (
          _input: unknown,
          update: (current: StaffAccessOverview | undefined) => StaffAccessOverview | undefined,
        ) => {
          backend.overview = update(backend.overview);
          backend.changed();
        },
      },
      getApprovalRequest: {
        setData: (_input: unknown, view: StaffAccessApprovalView) => {
          backend.approval = view;
          backend.changed();
        },
      },
    },
  }),
  user: {
    getNotificationPreference: {
      useQuery: ({ topic }: { topic: string }) =>
        useQuery(() => ({ data: { topic, choice: backend.choice }, error: null })),
    },
    setNotificationPreference: mutation("setNotificationPreference"),
  },
  notification: {
    subscribeWebPush: mutation("subscribeWebPush"),
    unsubscribeWebPush: mutation("unsubscribeWebPush"),
  },
  staffAccess: {
    overview: {
      useQuery: (_input: undefined, options: QueryOptions) =>
        useQuery(() => ({ data: backend.overview, error: backend.overviewError }), options),
    },
    getApprovalRequest: {
      useQuery: () => useQuery(() => ({ data: backend.approval, error: backend.approvalError })),
    },
    enrolOptions: mutation("enrolOptions"),
    enrol: mutation("enrol"),
    revokeRequester: mutation("revokeRequester"),
    approvalOptions: mutation("approvalOptions"),
    markApprovalPasskeyOptions: mutation("markApprovalPasskeyOptions"),
    markApprovalPasskey: mutation("markApprovalPasskey"),
    approve: mutation("approve"),
    deny: mutation("deny"),
    revokeSession: mutation("revokeSession"),
    revokeAll: mutation("revokeAll"),
  },
};

/** What `startAuthentication` resolves with when the operator touches their passkey. */
export const PASSKEY_ASSERTION = {
  id: "Y3JlZC0x",
  rawId: "Y3JlZC0x",
  type: "public-key" as const,
  response: {
    clientDataJSON: "Y2xpZW50",
    authenticatorData: "YXV0aA",
    signature: "c2ln",
  },
  clientExtensionResults: {},
};

export function renderStaffAccess(element: ReactElement) {
  return renderWithDesignSystem(element);
}
