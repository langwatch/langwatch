/** @vitest-environment node */
import { TRIGGER_NOTIFY_DAILY_CEILING } from "@langwatch/automation-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  createSettlementFixture,
  settlementContext,
  settlementSummary,
  settlementTrace,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";

/** @see modules/automation/specs/trigger-follow-up-lifecycle.feature */
type EmailSend = {
  isRecipientSent: (hash: string) => Promise<boolean>;
  recordRecipientSent: (hash: string) => Promise<void>;
};

const NOW = Temporal.Instant.from("2026-01-01T00:00:00.000Z");

function webhookFixture(filterQuery: string | null = null) {
  const fixture = createSettlementFixture(
    settlementTrigger("SEND_WEBHOOK", {
      filterQuery,
      actionParams: {
        url: "https://example.com/hook",
        method: "POST",
        bodyTemplate:
          '{"count": {{ digest.count }}, "unlisted": {{ digest.unlisted }}, "listed": {{ matches.size }}, "link": "{{ digest.tracesUrl }}"}',
      },
    }),
  );
  for (const traceId of ["trace-3", "trace-4"]) {
    fixture.traces.summaries.set(traceId, settlementSummary(traceId));
    fixture.traces.records.set(traceId, settlementTrace(traceId));
  }
  return fixture;
}

async function listedAlready(
  notifyCaps: ReturnType<typeof webhookFixture>["notifyCaps"],
  count: number,
) {
  for (let index = 0; index < count; index++) {
    await notifyCaps.consumeSlot({
      projectId: "project-1",
      triggerId: "trigger-1",
      now: NOW,
      dedupKey: `earlier-${index}`,
    });
  }
}

function sentBody(fixture: ReturnType<typeof webhookFixture>, index = 0): unknown {
  const body = fixture.delivery.webhooks[index]?.body;
  return typeof body === "string" ? JSON.parse(body) : body;
}

describe("the daily ceiling of listed matches on a notify automation", () => {
  /** @scenario "Matches past the daily ceiling are counted, not listed or recorded" */
  it("counts every match past the ceiling and records none of them as sent", async () => {
    const fixture = webhookFixture();
    await listedAlready(fixture.notifyCaps, TRIGGER_NOTIFY_DAILY_CEILING);

    await fixture.service.notifyDigest(
      { triggerId: "trigger-1", traceIds: ["trace-1", "trace-2", "trace-3"], boundary: 1_000 },
      settlementContext(),
    );

    expect(sentBody(fixture)).toEqual({
      count: 3,
      unlisted: 3,
      listed: 0,
      link: "https://app.example.com/test-project/traces",
    });
    expect(fixture.automation.claims).toEqual([]);
  });

  /** @scenario "A digest that crosses the ceiling lists the matches under it and counts the rest" */
  it("lists the matches up to the ceiling and counts the rest", async () => {
    const fixture = webhookFixture();
    await listedAlready(fixture.notifyCaps, TRIGGER_NOTIFY_DAILY_CEILING - 1);

    await fixture.service.notifyDigest(
      { triggerId: "trigger-1", traceIds: ["trace-1", "trace-2", "trace-3"], boundary: 1_000 },
      settlementContext(),
    );

    expect(sentBody(fixture)).toMatchObject({ count: 3, unlisted: 2, listed: 1 });
    expect(fixture.automation.claims.map(({ traceId }) => traceId)).toEqual(["trace-1"]);
  });

  /** @scenario "A redelivered digest past the ceiling counts each trace once" */
  it("does not spend the ceiling again when the same digest is delivered twice", async () => {
    const fixture = webhookFixture();
    await listedAlready(fixture.notifyCaps, TRIGGER_NOTIFY_DAILY_CEILING - 2);
    const payload = { triggerId: "trigger-1", traceIds: ["trace-1", "trace-2"], boundary: 1_000 };

    await fixture.service.notifyDigest(payload, settlementContext("digest:first"));
    await fixture.service.notifyDigest(payload, settlementContext("digest:again"));
    await fixture.service.notifyDigest(
      { ...payload, traceIds: ["trace-4"] },
      settlementContext("digest:next"),
    );

    expect(sentBody(fixture, 0)).toMatchObject({ count: 2, unlisted: 0, listed: 2 });
    expect(fixture.delivery.webhooks).toHaveLength(2);
    expect(sentBody(fixture, 1)).toMatchObject({ count: 1, unlisted: 1, listed: 0 });
  });

  /** @scenario "A digest retried after midnight counts against the new day" */
  it("counts a digest retried after midnight against the new day", async () => {
    const fixture = webhookFixture();
    const payload = { triggerId: "trigger-1", traceIds: ["trace-1"], boundary: 1_000 };
    fixture.delivery.sendWebhook = async () => {
      throw new Error("receiver down");
    };
    await fixture.service.notifyDigest(payload, settlementContext("digest:first")).catch(() => {});

    const nextDay = NOW.add({ hours: 24 });
    fixture.clock.set(nextDay);
    for (let index = 0; index < TRIGGER_NOTIFY_DAILY_CEILING; index++) {
      await fixture.notifyCaps.consumeSlot({
        projectId: "project-1",
        triggerId: "trigger-1",
        now: nextDay,
        dedupKey: `next-day-${index}`,
      });
    }
    fixture.delivery.sendWebhook = async (input) => {
      fixture.delivery.webhooks.push(input);
      return { dispatchId: input.eventId, status: 200 };
    };
    await fixture.service.notifyDigest(payload, settlementContext("digest:first"));

    expect(sentBody(fixture)).toMatchObject({ count: 1, unlisted: 1, listed: 0 });
  });

  /** @scenario "A retried digest keeps each match's first admission" */
  it("keeps the listed match listed when its digest is retried after more were counted", async () => {
    const fixture = webhookFixture();
    await listedAlready(fixture.notifyCaps, TRIGGER_NOTIFY_DAILY_CEILING - 1);
    const payload = { triggerId: "trigger-1", traceIds: ["trace-1", "trace-2"], boundary: 1_000 };
    fixture.delivery.sendWebhook = async () => {
      throw new Error("receiver down");
    };
    await fixture.service.notifyDigest(payload, settlementContext("digest:first")).catch(() => {});
    await listedAlready(fixture.notifyCaps, TRIGGER_NOTIFY_DAILY_CEILING + 5);
    fixture.delivery.sendWebhook = async (input) => {
      fixture.delivery.webhooks.push(input);
      return { dispatchId: input.eventId, status: 200 };
    };

    await fixture.service.notifyDigest(payload, settlementContext("digest:first"));

    expect(sentBody(fixture)).toMatchObject({ count: 2, unlisted: 1, listed: 1 });
  });

  /** @scenario "The unlisted matches link opens the traces the trigger's filter matches" */
  it("links the unlisted matches to the traces page searched by the trigger's filter", async () => {
    const fixture = webhookFixture("error:true AND model:gpt-5");
    await listedAlready(fixture.notifyCaps, TRIGGER_NOTIFY_DAILY_CEILING);

    await fixture.service.notifyDigest(
      { triggerId: "trigger-1", traceIds: ["trace-1"], boundary: 1_000 },
      settlementContext(),
    );

    expect(sentBody(fixture)).toMatchObject({
      link: "https://app.example.com/test-project/traces#all-traces?q=error%3Atrue+AND+model%3Agpt-5",
    });
  });

  /** @scenario "Past the ceiling, a digest of only the notice goes out once a day per trigger" */
  it("sends one notice-only digest a day and holds the next ones back", async () => {
    const fixture = webhookFixture();
    await listedAlready(fixture.notifyCaps, TRIGGER_NOTIFY_DAILY_CEILING);
    const digest = (traceIds: string[], key: string) =>
      fixture.service.notifyDigest(
        { triggerId: "trigger-1", traceIds, boundary: 1_000 },
        settlementContext(key),
      );

    await digest(["trace-1"], "digest:first");
    await digest(["trace-2"], "digest:second");
    await digest(["trace-3", "trace-4"], "digest:third");

    expect(fixture.delivery.webhooks).toHaveLength(1);
    expect(sentBody(fixture, 0)).toMatchObject({ count: 1, unlisted: 1, listed: 0 });
    expect(fixture.automation.claims).toEqual([]);
  });

  /** @scenario "A notice-only email goes out again the next day" */
  it("gives a notice-only email a new identity each day", async () => {
    const fixture = createSettlementFixture(
      settlementTrigger("SEND_EMAIL", { actionParams: { members: ["ops@example.com"] } }),
    );
    await listedAlready(fixture.notifyCaps, TRIGGER_NOTIFY_DAILY_CEILING);
    await fixture.service.notifyDigest(
      { triggerId: "trigger-1", traceIds: ["trace-1"], boundary: 1_000 },
      settlementContext("digest:day-1"),
    );
    const firstDay = fixture.delivery.emails[0] as EmailSend;
    await firstDay.recordRecipientSent("recipient");

    const nextDay = NOW.add({ hours: 24 });
    fixture.clock.set(nextDay);
    for (let index = 0; index < TRIGGER_NOTIFY_DAILY_CEILING; index++) {
      await fixture.notifyCaps.consumeSlot({
        projectId: "project-1",
        triggerId: "trigger-1",
        now: nextDay,
        dedupKey: `next-day-${index}`,
      });
    }
    await fixture.service.notifyDigest(
      { triggerId: "trigger-1", traceIds: ["trace-2"], boundary: 2_000 },
      settlementContext("digest:day-2"),
    );

    const secondDay = fixture.delivery.emails[1] as EmailSend;
    expect(await secondDay.isRecipientSent("recipient")).toBe(false);
  });

  /** @scenario "A default email or Slack digest past the ceiling carries the notice" */
  it("renders the notice into the default email and Slack message past the ceiling", async () => {
    const email = createSettlementFixture(
      settlementTrigger("SEND_EMAIL", { actionParams: { members: ["ops@example.com"] } }),
    );
    const slack = createSettlementFixture(
      settlementTrigger("SEND_SLACK_MESSAGE", {
        actionParams: { slackWebhook: "https://hooks.slack.com/services/T1/B1/secret" },
      }),
    );
    for (const fixture of [email, slack]) {
      for (const traceId of ["trace-3"]) {
        fixture.traces.summaries.set(traceId, settlementSummary(traceId));
        fixture.traces.records.set(traceId, settlementTrace(traceId));
      }
      await listedAlready(fixture.notifyCaps, TRIGGER_NOTIFY_DAILY_CEILING);
      await fixture.service.notifyDigest(
        { triggerId: "trigger-1", traceIds: ["trace-1", "trace-2", "trace-3"], boundary: 1_000 },
        settlementContext(),
      );
    }

    expect(email.delivery.legacyEmails).toEqual([]);
    expect(JSON.stringify(email.delivery.emails[0])).toMatch(
      /3 more matches today.*https:\/\/app\.example\.com\/test-project\/traces/,
    );
    expect(slack.delivery.legacySlackWebhooks).toEqual([]);
    expect(JSON.stringify(slack.delivery.slackWebhooks[0])).toMatch(
      /3 more matches today.*https:\/\/app\.example\.com\/test-project\/traces/,
    );
  });

  /** @scenario "A default digest past the ceiling keeps the configured message" */
  it("keeps the trigger's message in the default email and Slack message past the ceiling", async () => {
    const message = "Page the on-call agent owner";
    const email = createSettlementFixture(
      settlementTrigger("SEND_EMAIL", { message, actionParams: { members: ["ops@example.com"] } }),
    );
    const slack = createSettlementFixture(
      settlementTrigger("SEND_SLACK_MESSAGE", {
        message,
        actionParams: { slackWebhook: "https://hooks.slack.com/services/T1/B1/secret" },
      }),
    );
    const blockKit = createSettlementFixture(
      settlementTrigger("SEND_SLACK_MESSAGE", {
        message,
        actionParams: { slackWebhook: "https://hooks.slack.com/services/T1/B1/secret" },
        templates: {
          slackTemplateType: "block_kit",
          slackTemplate: null,
          emailSubjectTemplate: null,
          emailBodyTemplate: null,
        },
      }),
    );
    for (const fixture of [email, slack, blockKit]) {
      await listedAlready(fixture.notifyCaps, TRIGGER_NOTIFY_DAILY_CEILING - 1);
      await fixture.service.notifyDigest(
        { triggerId: "trigger-1", traceIds: ["trace-1", "trace-2"], boundary: 1_000 },
        settlementContext(),
      );
    }

    expect(JSON.stringify(email.delivery.emails[0])).toContain(message);
    expect(JSON.stringify(slack.delivery.slackWebhooks[0])).toContain(message);
    expect(blockKit.delivery.slackWebhooks[0]?.payload).toHaveProperty("blocks");
    expect(JSON.stringify(blockKit.delivery.slackWebhooks[0])).toContain(message);
  });

  it("sends a digest under the ceiling with nothing unlisted and no link", async () => {
    const fixture = webhookFixture();

    await fixture.service.notifyDigest(
      { triggerId: "trigger-1", traceIds: ["trace-1"], boundary: 1_000 },
      settlementContext(),
    );

    expect(sentBody(fixture)).toEqual({ count: 1, unlisted: 0, listed: 1, link: "" });
  });
});
