// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The sync over the real Customer.io channel, a recording fetch and a keyset-paging user API.
 * @see enterprise/modules/nurturing/specs/email-verified-sync.feature
 */
import { nurturingConfig } from "@langwatch/enterprise-nurturing-contract";
import { InMemoryProcessStore } from "@langwatch/eventing";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type {
  UserApi,
  UserEmailVerification,
  UserEmailVerificationPosition,
  UserSignInMethod,
} from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { NurturingModule } from "../../app/nurturing.app.ts";
import { HttpCustomerIoChannel } from "../../channels/http/http.customer-io.channel.ts";
import { nurturingEmailVerifiedSyncEventing } from "../../eventing/nurturing-email-verified-sync.pipeline.ts";
import {
  EMAIL_VERIFIED_SYNC_PROCESS_NAME,
  runEmailVerifiedSync,
} from "../../eventing/nurturing-email-verified-sync.process.ts";
import { MemoryNurturingEmailVerifiedSyncRepository } from "../../repositories/memory/memory.nurturing-email-verified-sync.repository.ts";
import { MemoryNurturingRepositories } from "../../repositories/memory/memory.nurturing.repositories.ts";
import {
  EMAIL_VERIFIED_SYNC_ALARM_REFUSALS_IN_A_ROW,
  EMAIL_VERIFIED_SYNC_FULL_PASS_MS,
  EMAIL_VERIFIED_SYNC_RUN_BUDGET_MS,
  type EmailVerifiedSyncSettings,
  NurturingEmailVerifiedSyncService,
} from "../nurturing-email-verified-sync.service.ts";

const NOW = Date.UTC(2026, 11, 1);
const CHANGED_AT = NOW - 60 * 60 * 1000;
const TRACK_PERSON_URL = "https://track-eu.customer.io/api/v1/customers/";

type SentRequest = Readonly<{ url: string; method: string; body: Record<string, unknown> }>;
/** How Customer.io answers a request: an HTTP status, or no answer at all (a timeout). */
type Answer = number | "no answer";
type LogLine = Readonly<{ level: "warn" | "error"; payload: unknown; message: string }>;

function person({
  userId,
  emailVerified = true,
  methods = ["password"],
  updatedAt = CHANGED_AT,
}: {
  userId: string;
  emailVerified?: boolean;
  methods?: UserSignInMethod[];
  updatedAt?: number;
}): UserEmailVerification {
  return { userId, emailVerified, methods, updatedAt };
}

/** `count` people, ids sortable by number; each changed at `updatedAt(index)`. */
function people(count: number, updatedAt: (index: number) => number = () => CHANGED_AT) {
  return Array.from({ length: count }, (_, index) =>
    person({ userId: `user-${String(index).padStart(3, "0")}`, updatedAt: updatedAt(index) }),
  );
}

function compare(a: UserEmailVerificationPosition, b: UserEmailVerificationPosition): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
  if (a.userId === b.userId) return 0;
  return a.userId < b.userId ? -1 : 1;
}

/** User's read as its contract states it: by (updatedAt, userId), strictly after `after`. */
function usersOver(rows: readonly UserEmailVerification[]) {
  const reads: number[] = [];
  const users = createApiFixture<UserApi>(
    {
      listEmailVerifications: async ({ after, upTo, limit, userIds }) => {
        reads.push(limit);
        return rows
          .filter(
            (row) =>
              row.updatedAt <= upTo &&
              (!userIds || userIds.includes(row.userId)) &&
              (!after || compare(row, after) > 0),
          )
          .toSorted(compare)
          .slice(0, Math.min(Math.max(limit, 1), 500));
      },
    },
    "UserApi",
  );
  return { users, reads };
}

/** The real HTTP channel over a fetch that records each request and answers as `failWith` says. */
function customerIo({
  failWith,
  apiKey = "sk_test",
  baseUrl,
  region = "eu",
}: {
  failWith?: (request: SentRequest) => Answer | undefined;
  apiKey?: string;
  baseUrl?: string;
  region?: "us" | "eu";
} = {}) {
  const requests: SentRequest[] = [];
  const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
    const request = {
      url: url instanceof Request ? url.url : url.toString(),
      method: init?.method ?? "GET",
      body: JSON.parse(typeof init?.body === "string" ? init.body : "") as Record<string, unknown>,
    };
    requests.push(request);
    const answer = failWith?.(request);
    if (answer === "no answer") throw new DOMException("The operation was aborted.", "AbortError");
    return answer === undefined
      ? new Response("{}", { status: 200 })
      : new Response("refused", { status: answer });
  });
  const channel = HttpCustomerIoChannel.create({
    config: { customerIoApiKey: apiKey, customerIoRegion: region, customerIoBaseUrl: baseUrl },
    fetchFn,
    errorReporter: { capture: () => undefined },
  });
  return { channel, requests };
}

function sentIds(requests: readonly SentRequest[]): string[] {
  return requests.map(({ url }) => decodeURIComponent(url.slice(TRACK_PERSON_URL.length)));
}

/** People whose sends Customer.io answers with `status`, by user id. */
function answering(status: Answer, userIds: readonly string[]) {
  return (request: SentRequest) =>
    userIds.some((userId) => request.url.endsWith(`/${userId}`)) ? status : undefined;
}

function syncOver({
  rows,
  settings = {},
  failWith,
  users: usersApi,
  updatePerson,
  saveProgressFails = false,
  clock = () => NOW,
}: {
  rows: readonly UserEmailVerification[];
  settings?: Partial<EmailVerifiedSyncSettings>;
  failWith?: (request: SentRequest) => Answer | undefined;
  users?: Pick<UserApi, "listEmailVerifications">;
  updatePerson?: () => Promise<boolean>;
  saveProgressFails?: boolean;
  clock?: () => number;
}) {
  const over = usersOver(rows);
  const users = usersApi ?? over.users;
  const reads = over.reads;
  const { channel, requests } = customerIo({ failWith });
  const progress = MemoryNurturingEmailVerifiedSyncRepository.create();
  if (saveProgressFails) {
    progress.saveProgress = () => Promise.reject(new Error("the save failed"));
  }
  const logs: LogLine[] = [];
  const summaries: { payload: unknown; message: string }[] = [];
  const failures: Record<string, unknown>[] = [];
  const sync = NurturingEmailVerifiedSyncService.create({
    clock: { nowMs: clock },
    users,
    progress,
    updatePerson:
      updatePerson ??
      (async (input) => {
        await channel.updatePersonOrThrow(input);
        return true;
      }),
    settings: {
      enabled: true,
      scope: "everyone",
      userIds: [],
      maxPerRun: 1000,
      laterRunsBeforeAlarm: 4,
      ...settings,
    },
    failures: { inc: (attributes) => void failures.push(attributes ?? {}) },
    logger: {
      info: (payload, message) => void summaries.push({ payload, message }),
      warn: (payload, message) => void logs.push({ level: "warn", payload, message }),
      error: (payload, message) => void logs.push({ level: "error", payload, message }),
    },
  });
  return { sync, requests, reads, progress, logs, summaries, failures };
}

/** A clock at NOW when the run starts and past the run's budget at every read after. */
function clockPastBudgetAfterStart() {
  let reads = 0;
  return () => (reads++ === 0 ? NOW : NOW + EMAIL_VERIFIED_SYNC_RUN_BUDGET_MS);
}

/** The real module, wired as the worker wires it, over the recording channel. */
async function moduleOver({
  rows,
  emailVerifiedSync,
  apiKey,
  findHeldSignUps = async () => [],
}: {
  rows: readonly UserEmailVerification[];
  emailVerifiedSync: Parameters<typeof NurturingModule.create>[0]["config"]["emailVerifiedSync"];
  apiKey?: string;
  findHeldSignUps?: OrganizationApi["findHeldSignUps"];
}) {
  const { users, reads } = usersOver(rows);
  const { channel, requests } = customerIo({ apiKey });
  const app = await NurturingModule.create({
    dependencies: {
      users,
      organizations: createApiFixture<OrganizationApi>({ findHeldSignUps }, "OrganizationApi"),
    },
    config: {
      customerIoRegion: "eu",
      customerIoBaseUrl: void 0,
      posthogKey: void 0,
      posthogHost: void 0,
      emailVerifiedSync,
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    repositories: MemoryNurturingRepositories.create(),
    channels: { customerIo: channel, posthog: void 0 },
  });
  return { app, requests, reads };
}

/** Whether the pipeline the module declares for this app holds the scheduled process. */
function schedulesRuns(app: NurturingModule): boolean {
  const pipeline = nurturingEmailVerifiedSyncEventing.build({
    participation: "consume",
    repositories: MemoryNurturingRepositories.create(),
    app,
    processStore: InMemoryProcessStore.createForTesting(),
  });
  return pipeline.processManagers.has(EMAIL_VERIFIED_SYNC_PROCESS_NAME);
}

describe("the email verified sync", () => {
  describe("given a deployment that sets no switch", () => {
    /** @scenario "The email verified sync sends nothing until it is switched on" */
    it("reads nobody and sends nothing", async () => {
      const leaves = nurturingConfig.emailVerifiedSync;
      const defaults = {
        enabled: leaves.enabled.schema.parse(undefined),
        scope: leaves.scope.schema.parse(undefined),
        userIds: leaves.userIds.schema.parse(undefined),
        maxPerRun: leaves.maxPerRun.schema.parse(undefined),
        laterRunsBeforeAlarm: leaves.laterRunsBeforeAlarm.schema.parse(undefined),
      };
      const rows = [
        person({ userId: "confirmed" }),
        person({ userId: "unconfirmed", emailVerified: false }),
      ];
      const { app, requests, reads } = await moduleOver({ rows, emailVerifiedSync: defaults });

      await app.syncEmailVerified({ now: NOW });

      expect(defaults.enabled).toBe(false);
      expect(requests).toEqual([]);
      expect(reads).toEqual([]);
    });
  });

  describe("given the switch is off over people the sync would otherwise send", () => {
    const rows = [
      person({ userId: "confirmed" }),
      person({ userId: "unconfirmed", emailVerified: false }),
    ];

    /** @scenario "The email verified sync sends nothing until it is switched on" */
    it("reads nobody, sends nothing and logs no summary in the everyone scope", async () => {
      const { sync, requests, reads, summaries } = syncOver({
        rows,
        settings: { enabled: false, scope: "everyone" },
      });

      await sync.run({ now: NOW });

      expect(reads).toEqual([]);
      expect(requests).toEqual([]);
      expect(summaries).toEqual([]);
    });

    /** @scenario "The email verified sync sends nothing until it is switched on" */
    it("reads nobody, sends nothing and logs no summary for a list of existing people", async () => {
      const { sync, requests, reads, summaries } = syncOver({
        rows,
        settings: { enabled: false, scope: "list", userIds: ["confirmed", "unconfirmed"] },
      });

      await sync.run({ now: NOW });

      expect(reads).toEqual([]);
      expect(requests).toEqual([]);
      expect(summaries).toEqual([]);
    });
  });

  describe("given the sync is switched on in the module", () => {
    /** @scenario "Every email verified call the sync makes is update-only" */
    it("sends only Track API person updates carrying _update true", async () => {
      const rows = [
        person({ userId: "confirmed" }),
        person({ userId: "unconfirmed", emailVerified: false }),
        person({ userId: "both", emailVerified: false, methods: ["microsoft", "password"] }),
      ];
      const { app, requests } = await moduleOver({
        rows,
        emailVerifiedSync: {
          enabled: true,
          scope: "everyone",
          userIds: [],
          maxPerRun: 500,
          laterRunsBeforeAlarm: 4,
        },
      });

      await app.syncEmailVerified({ now: NOW });

      expect(requests).toHaveLength(3);
      for (const request of requests) {
        expect(request.method).toBe("PUT");
        expect(request.url.startsWith(TRACK_PERSON_URL)).toBe(true);
        expect(request.body._update).toBe(true);
      }
      expect(requests.some(({ url }) => /\/(identify|batch|track|group)$/.test(url))).toBe(false);
    });
  });

  describe("given whether one of two people is held cannot be read", () => {
    /** @scenario "A failed hold read in a shared sweep skips only that person or organization" */
    it("sends the other person and completes the run", async () => {
      const { app, requests } = await moduleOver({
        rows: [person({ userId: "unreadable" }), person({ userId: "readable" })],
        emailVerifiedSync: {
          enabled: true,
          scope: "everyone",
          userIds: [],
          maxPerRun: 500,
          laterRunsBeforeAlarm: 4,
        },
        findHeldSignUps: async ({ userIds }) => {
          if (userIds.includes("unreadable")) throw new Error("database unavailable");
          return [];
        },
      });

      await expect(app.syncEmailVerified({ now: NOW })).resolves.toBeUndefined();

      expect(sentIds(requests)).toEqual(["readable"]);
    });

    /** @scenario "A failed hold read in a shared sweep skips only that person or organization" */
    it("counts the unread person as skipped and keeps the refusal streak open", async () => {
      const userIds = ["r1", "r2", "r3", "r4", "unreadable", "r5"];
      const { sync, summaries } = syncOver({
        rows: userIds.map((userId) => person({ userId })),
        updatePerson: async () => false,
      });

      await sync.run({ now: NOW });

      expect(summaries.map(({ payload }) => payload)).toEqual([
        expect.objectContaining({ sent: 0, skipped: 6, refused: 0 }),
      ]);
    });
  });

  describe("given the sync is switched on over a Customer.io channel with no key", () => {
    /** @scenario "Without a Customer.io key the email verified sync does not run" */
    it("schedules no run, reads nobody and counts no send", async () => {
      const { app, requests, reads } = await moduleOver({
        rows: [person({ userId: "confirmed" })],
        emailVerifiedSync: {
          enabled: true,
          scope: "everyone",
          userIds: [],
          maxPerRun: 500,
          laterRunsBeforeAlarm: 4,
        },
        apiKey: "",
      });

      await app.syncEmailVerified({ now: NOW });

      expect(app.syncsEmailVerified()).toBe(false);
      expect(schedulesRuns(app)).toBe(false);
      expect(reads).toEqual([]);
      expect(requests).toEqual([]);
    });
  });

  describe("given the sync over a Customer.io channel with a key", () => {
    it("schedules the run", async () => {
      const { app } = await moduleOver({
        rows: [],
        emailVerifiedSync: {
          enabled: true,
          scope: "everyone",
          userIds: [],
          maxPerRun: 500,
          laterRunsBeforeAlarm: 4,
        },
      });

      expect(schedulesRuns(app)).toBe(true);
    });
  });

  describe("given an overridden Customer.io base ending in /v1", () => {
    /** @scenario "An overridden Customer.io base takes the Track calls under its path" */
    it.each([
      { base: "http://127.0.0.1:5596/v1", track: "http://127.0.0.1:5596" },
      { base: "https://proxy.example/cio/v1", track: "https://proxy.example/cio" },
      { base: "https://proxy.example/cio/v1/", track: "https://proxy.example/cio" },
    ])("puts the person on the Track path under $base", async ({ base, track }) => {
      const { channel, requests } = customerIo({ baseUrl: base });

      await channel.updatePersonOrThrow({ userId: "confirmed", traits: { email_verified: true } });

      expect(requests.map(({ method, url }) => [method, url])).toEqual([
        ["PUT", `${track}/api/v1/customers/confirmed`],
      ]);
    });
  });

  describe("given a Customer.io base set to a regional CDP endpoint", () => {
    /** @scenario "A regional CDP base takes the Track calls at that region's Track host" */
    it.each([
      { base: "https://cdp.customer.io/v1", track: "https://track.customer.io" },
      { base: "https://cdp-eu.customer.io/v1", track: "https://track-eu.customer.io" },
      { base: "https://cdp.customer.io/v1/", track: "https://track.customer.io" },
    ])("sends the person of $base to $track", async ({ base, track }) => {
      const { channel, requests } = customerIo({ baseUrl: base });

      await channel.updatePersonOrThrow({ userId: "confirmed", traits: { email_verified: true } });

      expect(requests.map(({ url }) => url)).toEqual([`${track}/api/v1/customers/confirmed`]);
    });
  });

  describe("given the US region and no Customer.io base override", () => {
    /** @scenario "A US deployment takes the Track calls at the US Track host" */
    it("sends the person to the US Track host", async () => {
      const { channel, requests } = customerIo({ region: "us" });

      await channel.updatePersonOrThrow({ userId: "confirmed", traits: { email_verified: true } });

      expect(requests.map(({ url }) => url)).toEqual([
        "https://track.customer.io/api/v1/customers/confirmed",
      ]);
    });
  });

  describe("given a Customer.io base carrying a user name or password", () => {
    /** @scenario "A Customer.io base carrying credentials refuses the boot" */
    it.each(["https://user:pass@proxy.example/v1", "https://user@proxy.example/v1"])(
      "refuses %s without repeating it",
      (base) => {
        const result = nurturingConfig.customerIoBaseUrl.schema.safeParse(base);

        expect(result.success).toBe(false);
        expect(result.error?.message).not.toContain("proxy.example");
      },
    );
  });

  describe("given a per-run cap too low for the refusals alarm", () => {
    /** @scenario "A per-run cap below the refusals alarm refuses the boot" */
    it("is refused by the config leaf, while the alarm's count is taken", () => {
      const { schema } = nurturingConfig.emailVerifiedSync.maxPerRun;

      expect(schema.validate(String(EMAIL_VERIFIED_SYNC_ALARM_REFUSALS_IN_A_ROW - 1))).toBe(false);
      expect(schema.validate(String(EMAIL_VERIFIED_SYNC_ALARM_REFUSALS_IN_A_ROW))).toBe(true);
    });
  });

  describe("given a Customer.io base that is not an http or https URL", () => {
    /** @scenario "A Customer.io base that is not an http or https URL refuses the boot" */
    it("is refused by the config leaf, while an http one is taken", () => {
      const { schema } = nurturingConfig.customerIoBaseUrl;

      expect(schema.validate("cdp.customer.io/v1")).toBe(false);
      expect(schema.validate("localhost:5596/v1")).toBe(false);
      expect(schema.validate("http://127.0.0.1:5596/v1")).toBe(true);
    });
  });

  describe("given people who sign in with a password", () => {
    /** @scenario "A confirmed person is sent true and an unconfirmed one false" */
    it("tells Customer.io true for the confirmed one and false for the other", async () => {
      const { sync, requests } = syncOver({
        rows: [
          person({ userId: "confirmed" }),
          person({ userId: "unconfirmed", emailVerified: false }),
        ],
      });

      await sync.run({ now: NOW });

      expect(requests.map(({ url, body }) => [url, body])).toEqual([
        [`${TRACK_PERSON_URL}confirmed`, { email_verified: true, _update: true }],
        [`${TRACK_PERSON_URL}unconfirmed`, { email_verified: false, _update: true }],
      ]);
    });
  });

  describe("given people who sign in with Microsoft", () => {
    /** @scenario "An unconfirmed person whose only sign-in is Microsoft is sent no value" */
    it("sends nothing for the unconfirmed Microsoft-only person", async () => {
      const { sync, requests } = syncOver({
        rows: [
          person({ userId: "a-only-microsoft", emailVerified: false, methods: ["microsoft"] }),
          person({
            userId: "b-microsoft-and-password",
            emailVerified: false,
            methods: ["microsoft", "password"],
          }),
          person({ userId: "c-confirmed-microsoft", methods: ["microsoft"] }),
          person({ userId: "d-no-sign-in-methods", emailVerified: false, methods: [] }),
        ],
      });

      await sync.run({ now: NOW });

      expect(requests.map(({ url, body }) => [url, body.email_verified])).toEqual([
        [`${TRACK_PERSON_URL}b-microsoft-and-password`, false],
        [`${TRACK_PERSON_URL}c-confirmed-microsoft`, true],
        [`${TRACK_PERSON_URL}d-no-sign-in-methods`, false],
      ]);
    });
  });

  describe("given Customer.io refuses one person", () => {
    /** @scenario "A person Customer.io refuses is skipped and the people after them are sent" */
    it.each([400, 404, 422])(
      "on %s skips that person, logs only their id, and sends everyone after them",
      async (status) => {
        const rows = people(5);
        const ids = rows.map(({ userId }) => userId);
        const { sync, requests, progress, logs, failures } = syncOver({
          rows,
          failWith: answering(status, ["user-002"]),
        });

        await sync.run({ now: NOW });

        expect(sentIds(requests)).toEqual(ids);
        expect(logs).toEqual([
          {
            level: "warn",
            payload: { userId: "user-002", status },
            message: expect.any(String),
          },
        ]);
        expect(failures).toEqual([{ outcome: "refused" }]);
        expect((await progress.getProgress()).after?.userId).toBe("user-004");
      },
    );
  });

  describe("given Customer.io cannot take a call in the second page for now", () => {
    /** @scenario "A send Customer.io cannot take for now stops the run and the next run starts at that person" */
    it.each([408, 429, 503, "no answer"] as const)(
      "on %s stops there, and the next run starts at that person and sends everyone after",
      async (answer) => {
        const rows = people(250, (index) => CHANGED_AT + index);
        const ids = rows.map(({ userId }) => userId);
        let failing = true;
        const { sync, requests, logs, failures } = syncOver({
          rows,
          failWith: (request) => (failing ? answering(answer, ["user-150"])(request) : undefined),
        });

        await sync.run({ now: NOW });
        const firstRun = requests.length;
        failing = false;
        await sync.run({ now: NOW });

        expect(sentIds(requests.slice(0, firstRun))).toEqual(ids.slice(0, 151));
        expect(sentIds(requests.slice(firstRun))).toEqual(ids.slice(150));
        expect(logs).toEqual([]);
        expect(failures).toEqual([{ outcome: "later" }]);
      },
    );
  });

  describe("given Customer.io rejects the key", () => {
    /** @scenario "A rejected key stops the run with an alarm" */
    it.each([401, 403])("on %s stops the run and fires the alarm", async (status) => {
      const { sync, requests, progress, logs, failures } = syncOver({
        rows: people(3),
        failWith: answering(status, ["user-001"]),
      });

      await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(["user-000", "user-001"]);
      expect(logs).toEqual([
        {
          level: "error",
          payload: { reason: "key_rejected", status },
          message: expect.stringContaining("the email verified sync stopped"),
        },
      ]);
      expect(failures).toEqual([{ outcome: "key_rejected" }]);
      expect((await progress.getProgress()).after?.userId).toBe("user-000");
    });
  });

  describe("given Customer.io refuses several people in a row", () => {
    /** @scenario "Five refusals in a row stop the run with an alarm" */
    it("stops at the last of them, fires the alarm, and keeps its place before them", async () => {
      const rows = people(10);
      const refused = rows
        .slice(2, 2 + EMAIL_VERIFIED_SYNC_ALARM_REFUSALS_IN_A_ROW)
        .map(({ userId }) => userId);
      const { sync, requests, progress, logs, failures } = syncOver({
        rows,
        failWith: answering(400, refused),
      });

      await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(["user-000", "user-001", ...refused]);
      expect(logs.filter(({ level }) => level === "error")).toEqual([
        {
          level: "error",
          payload: { reason: "refusals_in_a_row", status: 400 },
          message: expect.stringContaining("the email verified sync stopped"),
        },
      ]);
      expect(failures.at(-1)).toEqual({ outcome: "refusals_in_a_row" });
      expect((await progress.getProgress()).after?.userId).toBe("user-001");
    });
  });

  describe("given refusals in a row that span two pages", () => {
    /** @scenario "After an alarm on refusals the walk keeps its place before the first of them" */
    it("keeps its place before the first of them, on the earlier page", async () => {
      const rows = people(150, (index) => CHANGED_AT + index);
      const refused = ["user-098", "user-099", "user-100", "user-101", "user-102"];
      const { sync, requests, progress, failures } = syncOver({
        rows,
        failWith: answering(400, refused),
      });

      await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(rows.slice(0, 103).map(({ userId }) => userId));
      expect(failures.at(-1)).toEqual({ outcome: "refusals_in_a_row" });
      expect((await progress.getProgress()).after?.userId).toBe("user-097");
    });
  });

  describe("given a person who is sent nothing between refused ones", () => {
    /** @scenario "A person who is sent nothing does not end a run of refusals" */
    it("keeps counting the refusals and fires the alarm at the fifth", async () => {
      const rows = people(8).map((row, index) =>
        index === 4 ? { ...row, emailVerified: false, methods: ["microsoft" as const] } : row,
      );
      const refused = ["user-000", "user-001", "user-002", "user-003", "user-005"];
      const { sync, requests, progress, failures } = syncOver({
        rows,
        failWith: answering(400, refused),
      });

      await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(refused);
      expect(failures.at(-1)).toEqual({ outcome: "refusals_in_a_row" });
      expect((await progress.getProgress()).after).toBeUndefined();
    });
  });

  describe("given a taken send between two streaks of four refusals", () => {
    /** @scenario "A taken send ends a run of refusals" */
    it("starts counting again and raises no alarm", async () => {
      const rows = people(9);
      const ids = rows.map(({ userId }) => userId);
      const { sync, requests, logs } = syncOver({
        rows,
        failWith: answering(
          400,
          ids.filter((userId) => userId !== "user-004"),
        ),
      });

      await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(ids);
      expect(logs.filter(({ level }) => level === "error")).toEqual([]);
    });
  });

  describe("given runs that keep stopping for later", () => {
    /** @scenario "Several runs in a row stopping for later raise the alarm" */
    it("fires the alarm at the configured run and not before", async () => {
      const { sync, logs, failures } = syncOver({
        rows: people(3),
        settings: { laterRunsBeforeAlarm: 3 },
        failWith: answering(503, ["user-000"]),
      });

      await sync.run({ now: NOW });
      await sync.run({ now: NOW });
      const beforeThird = [...logs];
      await sync.run({ now: NOW });

      expect(beforeThird).toEqual([]);
      expect(logs).toEqual([
        {
          level: "error",
          payload: { reason: "stuck_on_later", runs: 3 },
          message: expect.stringContaining("the email verified sync stopped"),
        },
      ]);
      expect(failures.at(-1)).toEqual({ outcome: "stuck_on_later" });
    });

    /** @scenario "Several runs in a row stopping for later raise the alarm" */
    it("starts counting again after a run that did not stop for later", async () => {
      let failing = true;
      const { sync, logs } = syncOver({
        rows: people(3),
        settings: { scope: "list", userIds: ["user-000"], laterRunsBeforeAlarm: 3 },
        failWith: () => (failing ? 503 : undefined),
      });

      await sync.run({ now: NOW });
      await sync.run({ now: NOW });
      failing = false;
      await sync.run({ now: NOW });
      failing = true;
      await sync.run({ now: NOW });
      await sync.run({ now: NOW });

      expect(logs).toEqual([]);
    });
  });

  describe("given the sync runs as its scheduled process", () => {
    /** The process's handler over the real sync; resolving tells the outbox not to retry. */
    function scheduledRun({
      pruneFails = false,
      ...over
    }: Parameters<typeof syncOver>[0] & { pruneFails?: boolean }) {
      const synced = syncOver(over);
      const prunes: unknown[] = [];
      const handle = runEmailVerifiedSync({
        syncEmailVerified: (input) => synced.sync.run(input),
        deleteDispatchedBefore: async (params) => {
          prunes.push(params);
          if (pruneFails) throw new Error("the prune failed");
          return 0;
        },
        now: () => NOW,
      });
      return { ...synced, prunes, handle: () => handle({ scheduledFor: NOW }) };
    }
    const alarmLines = (logs: readonly LogLine[]) =>
      logs.filter(({ message }) => message.includes("the email verified sync stopped"));

    /** @scenario "A stopped run is not retried before the next scheduled run" */
    it.each([
      {
        stop: "for later (503)",
        failWith: answering(503, ["user-001"]),
        stopped: "later",
        alarms: 0,
      },
      {
        stop: "with the alarm (401)",
        failWith: answering(401, ["user-001"]),
        stopped: "alarm",
        alarms: 1,
      },
      {
        stop: "with the alarm (refusals in a row)",
        failWith: answering(
          400,
          people(6)
            .slice(1)
            .map(({ userId }) => userId),
        ),
        stopped: "alarm",
        alarms: 1,
      },
    ])("a stop $stop completes the run once, with one summary line", async (example) => {
      const { handle, summaries, logs, prunes } = scheduledRun({
        rows: people(6),
        failWith: example.failWith,
      });

      await expect(handle()).resolves.toBeUndefined();

      expect(summaries).toEqual([
        {
          payload: expect.objectContaining({ stopped: example.stopped }),
          message: expect.any(String),
        },
      ]);
      expect(alarmLines(logs)).toHaveLength(example.alarms);
      expect(prunes).toHaveLength(1);
    });

    /** @scenario "A run prunes its own outbox rows older than a week" */
    it("prunes this process's rows dispatched over seven days ago", async () => {
      const { handle, prunes } = scheduledRun({ rows: [] });

      await handle();

      expect(prunes).toEqual([
        { processName: EMAIL_VERIFIED_SYNC_PROCESS_NAME, before: NOW - 7 * 24 * 60 * 60 * 1000 },
      ]);
    });

    /** @scenario "A run prunes its own outbox rows older than a week" */
    it("completes the run when the prune is rejected", async () => {
      const { handle, prunes } = scheduledRun({ rows: [], pruneFails: true });

      await expect(handle()).resolves.toBeUndefined();

      expect(prunes).toHaveLength(1);
    });

    /** @scenario "A stopped run is not retried before the next scheduled run" */
    it("an unexpected failure throws, so the outbox retries it", async () => {
      const broken = createApiFixture<UserApi>(
        { listEmailVerifications: () => Promise.reject(new Error("the read failed")) },
        "UserApi",
      );
      const { handle, summaries } = scheduledRun({ rows: [], users: broken });

      await expect(handle()).rejects.toThrow("the read failed");

      expect(summaries).toEqual([
        {
          payload: { sent: 0, skipped: 0, refused: 0, stopped: "error" },
          message: expect.any(String),
        },
      ]);
    });

    /** @scenario "A stopped run is not retried before the next scheduled run" */
    it("a send that breaks in our own code fails the run without the alarm", async () => {
      const { handle, summaries, logs } = scheduledRun({
        rows: people(3),
        updatePerson: () => Promise.reject(new TypeError("a code bug")),
      });

      await expect(handle()).rejects.toThrow("a code bug");

      expect(alarmLines(logs)).toEqual([]);
      expect(summaries.map(({ payload }) => payload)).toEqual([
        { sent: 0, skipped: 0, refused: 0, stopped: "error" },
      ]);
    });

    /** @scenario "A stopped run is not retried before the next scheduled run" */
    it("a place that cannot be saved at an alarm stop fails the run before the alarm", async () => {
      const { handle, summaries, logs, failures } = scheduledRun({
        rows: people(3),
        failWith: answering(401, ["user-001"]),
        saveProgressFails: true,
      });

      await expect(handle()).rejects.toThrow("the save failed");

      expect(alarmLines(logs)).toEqual([]);
      expect(failures).toEqual([]);
      expect(summaries.map(({ payload }) => payload)).toEqual([
        { sent: 1, skipped: 0, refused: 0, stopped: "error" },
      ]);
    });
  });

  describe("given more people than two pages hold, all changed at one instant", () => {
    /** @scenario "Many people changed at the same instant are each sent once" */
    it("sends each of them once in one run", async () => {
      const rows = people(250);
      const { sync, requests } = syncOver({ rows });

      await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(rows.map(({ userId }) => userId));
    });

    /** @scenario "Many people changed at the same instant are each sent once" */
    it("sends each of them once across runs capped below a page", async () => {
      const rows = people(250);
      const { sync, requests } = syncOver({ rows, settings: { maxPerRun: 60 } });

      const sentPerRun: number[] = [];
      for (let run = 0; run < 6; run++) {
        const before = requests.length;
        await sync.run({ now: NOW });
        sentPerRun.push(requests.length - before);
      }

      expect(sentPerRun).toEqual([60, 60, 60, 60, 10, 0]);
      expect(sentIds(requests)).toEqual(rows.map(({ userId }) => userId));
    });
  });

  describe("given a person changed a minute before the run", () => {
    /** @scenario "A change made moments ago waits for a later run" */
    it("leaves them for now and sends them on a later run", async () => {
      const { sync, requests } = syncOver({
        rows: [person({ userId: "just-changed", updatedAt: NOW - 60_000 })],
      });

      await sync.run({ now: NOW });
      const atFirst = sentIds(requests);
      await sync.run({ now: NOW + 15 * 60 * 1000 });

      expect(atFirst).toEqual([]);
      expect(sentIds(requests)).toEqual(["just-changed"]);
    });
  });

  describe("given sends so slow that the run uses up its time budget", () => {
    /** @scenario "A walk that uses up its 8 minutes stops with its place saved" */
    it("stops mid-walk, keeps its place after the last sent person and says why", async () => {
      let time = NOW;
      const { sync, requests, progress, summaries, logs } = syncOver({
        rows: people(5),
        clock: () => time,
        failWith: () => {
          time += EMAIL_VERIFIED_SYNC_RUN_BUDGET_MS / 2;
          return undefined;
        },
      });

      await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(["user-000", "user-001"]);
      expect((await progress.getProgress()).after?.userId).toBe("user-001");
      expect(summaries.map(({ payload }) => payload)).toEqual([
        { sent: 2, skipped: 0, refused: 0, stopped: "out_of_time" },
      ]);
      expect(logs).toEqual([]);
    });
  });

  describe("given a list of more than 500 user ids", () => {
    const list = (count: number) =>
      people(count)
        .map(({ userId }) => userId)
        .join(",");

    it("is refused by the config leaf, while 500 are taken", () => {
      const { schema } = nurturingConfig.emailVerifiedSync.userIds;

      expect(schema.parse(list(500))).toHaveLength(500);
      expect(schema.validate(list(501))).toBe(false);
    });
  });

  describe("given the list scope and no user ids", () => {
    /** @scenario "An empty user list sends nobody" */
    it("reads and sends nobody, and the summary line says why", async () => {
      const { sync, requests, reads, progress, summaries } = syncOver({
        rows: people(3),
        settings: { scope: "list", userIds: [] },
      });

      await sync.run({ now: NOW });

      expect(requests).toEqual([]);
      expect(reads).toEqual([]);
      expect(await progress.getProgress()).toEqual({});
      expect(summaries).toEqual([
        {
          payload: { sent: 0, skipped: 0, refused: 0, stopped: "none" },
          message: "the email verified sync ran: the user list is empty, so nobody is sent",
        },
      ]);
    });
  });

  describe("given a list of two user ids", () => {
    /** @scenario "A list of people limits the sync to them and moves no watermark" */
    it("sends those two each run and leaves the walk unstarted", async () => {
      const { sync, requests, progress } = syncOver({
        rows: people(5),
        settings: { scope: "list", userIds: ["user-001", "user-003"] },
      });

      await sync.run({ now: NOW });
      await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(["user-001", "user-003", "user-001", "user-003"]);
      expect(await progress.getProgress()).toEqual({});
    });
  });

  describe("given a list run whose key Customer.io rejects", () => {
    /** @scenario "A rejected key stops the run with an alarm" */
    it("fires the alarm and says the run stopped with it", async () => {
      const { sync, logs, failures, summaries } = syncOver({
        rows: people(3),
        settings: { scope: "list", userIds: ["user-001"] },
        failWith: answering(401, ["user-001"]),
      });

      await sync.run({ now: NOW });

      expect(logs).toEqual([
        {
          level: "error",
          payload: { reason: "key_rejected", status: 401 },
          message: expect.stringContaining("the email verified sync stopped"),
        },
      ]);
      expect(failures).toEqual([{ outcome: "key_rejected" }]);
      expect(summaries.map(({ payload }) => payload)).toEqual([
        { sent: 0, skipped: 0, refused: 0, stopped: "alarm" },
      ]);
    });
  });

  describe("given a list whose sends outlast the run's time budget", () => {
    /** @scenario "A list run that uses up its 8 minutes stops" */
    it("sends no one after the budget is used and says it ran out of time", async () => {
      let time = NOW;
      const rows = people(5);
      const { sync, requests, summaries, progress } = syncOver({
        rows,
        settings: { scope: "list", userIds: rows.map(({ userId }) => userId) },
        clock: () => time,
        failWith: () => {
          time += EMAIL_VERIFIED_SYNC_RUN_BUDGET_MS / 2;
          return undefined;
        },
      });

      await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(["user-000", "user-001"]);
      expect(summaries.map(({ payload }) => payload)).toEqual([
        { sent: 2, skipped: 0, refused: 0, stopped: "out_of_time" },
      ]);
      expect(await progress.getProgress()).toEqual({});
    });
  });

  describe("given a walk that caught up", () => {
    /** @scenario "A walk that caught up starts over from the first person a week after its pass began" */
    it("sends everyone again on the run after the week's run", async () => {
      const rows = people(3);
      const ids = rows.map(({ userId }) => userId);
      const { sync, requests } = syncOver({ rows });

      await sync.run({ now: NOW });
      await sync.run({ now: NOW + EMAIL_VERIFIED_SYNC_FULL_PASS_MS - 1 });
      await sync.run({ now: NOW + EMAIL_VERIFIED_SYNC_FULL_PASS_MS });
      const beforeRestart = requests.length;
      await sync.run({ now: NOW + EMAIL_VERIFIED_SYNC_FULL_PASS_MS + 15 * 60 * 1000 });

      expect(sentIds(requests.slice(0, beforeRestart))).toEqual(ids);
      expect(sentIds(requests.slice(beforeRestart))).toEqual(ids);
    });
  });

  describe("given a person sent false who then confirms their address", () => {
    /** @scenario "A person who confirms after being sent false is sent true on a later run" */
    it("sends them true on a later run", async () => {
      const rows = [person({ userId: "confirms", emailVerified: false })];
      const { sync, requests } = syncOver({ rows });

      await sync.run({ now: NOW });
      rows[0] = person({ userId: "confirms", emailVerified: true, updatedAt: NOW });
      await sync.run({ now: NOW + 15 * 60 * 1000 });

      expect(requests.map(({ body }) => body.email_verified)).toEqual([false, true]);
    });
  });

  describe("given a password user sent true who then changes their address", () => {
    /** @scenario "A password user who changes their address after being sent true is sent false" */
    it("sends them false on a later run", async () => {
      const rows = [person({ userId: "changes-address", emailVerified: true })];
      const { sync, requests } = syncOver({ rows });

      await sync.run({ now: NOW });
      rows[0] = person({ userId: "changes-address", emailVerified: false, updatedAt: NOW });
      await sync.run({ now: NOW + 15 * 60 * 1000 });

      expect(requests.map(({ body }) => body.email_verified)).toEqual([true, false]);
    });
  });

  describe("given a run that ends", () => {
    /** @scenario "Every run leaves one summary line" */
    it.each([
      { ending: "with nothing to send", rows: [], counts: [0, 0, 0], stopped: "none" },
      {
        ending: "normally",
        rows: [
          ...people(2),
          person({ userId: "user-002", emailVerified: false, methods: ["microsoft"] }),
        ],
        failWith: answering(400, ["user-001"]),
        counts: [1, 1, 1],
        stopped: "none",
      },
      {
        ending: "out of time",
        rows: people(3),
        clock: clockPastBudgetAfterStart(),
        counts: [0, 0, 0],
        stopped: "out_of_time",
      },
      {
        ending: "on a stop for later",
        rows: people(3),
        failWith: answering(503, ["user-001"]),
        counts: [1, 0, 0],
        stopped: "later",
      },
      {
        ending: "with the alarm",
        rows: people(3),
        failWith: answering(401, ["user-001"]),
        counts: [1, 0, 0],
        stopped: "alarm",
      },
    ])("$ending leaves one line of counts", async ({ rows, failWith, clock, counts, stopped }) => {
      const { sync, summaries } = syncOver({ rows, failWith, clock });

      await sync.run({ now: NOW }).catch(() => undefined);

      const [sent, skipped, refused] = counts;
      expect(summaries).toEqual([
        {
          payload: { sent, skipped, refused, stopped },
          message: expect.stringMatching(/^the email verified sync ran/),
        },
      ]);
      expect(summaries[0]?.message).not.toContain("the email verified sync stopped");
    });
  });
});
