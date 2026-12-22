// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The sync over the real Customer.io channel, a recording fetch and a keyset-paging user API.
 * @see enterprise/modules/nurturing/specs/email-verified-sync.feature
 */
import { nurturingConfig } from "@langwatch/enterprise-nurturing-contract";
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
import { MemoryNurturingEmailVerifiedSyncRepository } from "../../repositories/memory/memory.nurturing-email-verified-sync.repository.ts";
import { MemoryNurturingRepositories } from "../../repositories/memory/memory.nurturing.repositories.ts";
import {
  EMAIL_VERIFIED_SYNC_FULL_PASS_MS,
  type EmailVerifiedSyncSettings,
  NurturingEmailVerifiedSyncService,
} from "../nurturing-email-verified-sync.service.ts";

const NOW = Date.UTC(2026, 11, 1);
const CHANGED_AT = NOW - 60 * 60 * 1000;
const TRACK_PERSON_URL = "https://track-eu.customer.io/api/v1/customers/";

type SentRequest = Readonly<{ url: string; method: string; body: Record<string, unknown> }>;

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

/** The real HTTP channel over a fetch that records each request and answers 503 when refused. */
function customerIo({ refuse }: { refuse?: (request: SentRequest) => boolean } = {}) {
  const requests: SentRequest[] = [];
  const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
    const request = {
      url: String(url),
      method: init?.method ?? "GET",
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    };
    requests.push(request);
    return refuse?.(request)
      ? new Response("unavailable", { status: 503 })
      : new Response("{}", { status: 200 });
  });
  const channel = HttpCustomerIoChannel.create({
    config: { customerIoApiKey: "sk_test", customerIoRegion: "eu" },
    fetchFn,
    errorReporter: { capture: () => undefined },
  });
  return { channel, requests };
}

function sentIds(requests: readonly SentRequest[]): string[] {
  return requests.map(({ url }) => decodeURIComponent(url.slice(TRACK_PERSON_URL.length)));
}

function syncOver({
  rows,
  settings = {},
  refuse,
}: {
  rows: readonly UserEmailVerification[];
  settings?: Partial<EmailVerifiedSyncSettings>;
  refuse?: (request: SentRequest) => boolean;
}) {
  const { users, reads } = usersOver(rows);
  const { channel, requests } = customerIo({ refuse });
  const progress = MemoryNurturingEmailVerifiedSyncRepository.create();
  const sync = NurturingEmailVerifiedSyncService.create({
    users,
    progress,
    updatePerson: (input) => channel.updatePersonOrThrow(input),
    settings: { enabled: true, userIds: [], maxPerRun: 1000, ...settings },
  });
  return { sync, requests, reads, progress };
}

/** The real module, wired as the worker wires it, over the recording channel. */
async function moduleOver({
  rows,
  emailVerifiedSync,
}: {
  rows: readonly UserEmailVerification[];
  emailVerifiedSync: EmailVerifiedSyncSettings;
}) {
  const { users, reads } = usersOver(rows);
  const { channel, requests } = customerIo();
  const app = await NurturingModule.create({
    dependencies: {
      users,
      organizations: createApiFixture<OrganizationApi>({}, "OrganizationApi"),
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

describe("the email verified sync", () => {
  describe("given a deployment that sets no switch", () => {
    /** @scenario "The email verified sync sends nothing until it is switched on" */
    it("reads nobody and sends nothing", async () => {
      const leaves = nurturingConfig.emailVerifiedSync;
      const defaults = {
        enabled: leaves.enabled.schema.parse(undefined),
        userIds: leaves.userIds.schema.parse(undefined),
        maxPerRun: leaves.maxPerRun.schema.parse(undefined),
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
        emailVerifiedSync: { enabled: true, userIds: [], maxPerRun: 500 },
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
        ],
      });

      await sync.run({ now: NOW });

      expect(requests.map(({ url, body }) => [url, body.email_verified])).toEqual([
        [`${TRACK_PERSON_URL}b-microsoft-and-password`, false],
        [`${TRACK_PERSON_URL}c-confirmed-microsoft`, true],
      ]);
    });
  });

  describe("given Customer.io refuses a call in the second page", () => {
    /** @scenario "A refused send is sent again on the next run" */
    it("sends the whole second page and the rest on the next run, and not the first page", async () => {
      const rows = people(250, (index) => CHANGED_AT + index);
      const ids = rows.map(({ userId }) => userId);
      let refusing = true;
      const { sync, requests } = syncOver({
        rows,
        refuse: (request) => refusing && request.url.endsWith("/user-150"),
      });

      await expect(sync.run({ now: NOW })).rejects.toThrow();
      const firstRun = requests.length;
      refusing = false;
      await sync.run({ now: NOW });

      expect(sentIds(requests.slice(0, firstRun))).toEqual(ids.slice(0, 151));
      expect(sentIds(requests.slice(firstRun))).toEqual(ids.slice(100));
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

      for (let run = 0; run < 6; run++) await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(rows.map(({ userId }) => userId));
    });
  });

  describe("given a list of two user ids", () => {
    /** @scenario "A list of people limits the sync to them and moves no watermark" */
    it("sends those two each run and leaves the walk unstarted", async () => {
      const { sync, requests, progress } = syncOver({
        rows: people(5),
        settings: { userIds: ["user-001", "user-003"] },
      });

      await sync.run({ now: NOW });
      await sync.run({ now: NOW });

      expect(sentIds(requests)).toEqual(["user-001", "user-003", "user-001", "user-003"]);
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
      await sync.run({ now: NOW + EMAIL_VERIFIED_SYNC_FULL_PASS_MS });
      const beforeRestart = requests.length;
      await sync.run({ now: NOW + EMAIL_VERIFIED_SYNC_FULL_PASS_MS + 15 * 60 * 1000 });

      expect(sentIds(requests.slice(0, beforeRestart))).toEqual(ids);
      expect(sentIds(requests.slice(beforeRestart))).toEqual(ids);
    });
  });
});
