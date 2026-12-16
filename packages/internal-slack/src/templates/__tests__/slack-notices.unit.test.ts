import { Temporal } from "@langwatch/time";
import type { KnownBlock } from "@slack/types";
import { describe, expect, it } from "vitest";

import { NOTICE_TONES, type RegisteredNotice, type SlackNoticeMessage } from "../../notice.ts";
import {
  billingThresholdFailureNotice,
  creditsPaymentNotice,
  licensePurchaseNotice,
  planLimitReachedNotice,
  resourceLimitReachedNotice,
  renderSignUpCardLine,
  scimSyncSummaryNotice,
  selfHostedSignalNotice,
  signUpCardNotice,
  signUpRefusalDigestNotice,
  slackNotices,
  subscriptionActivatedNotice,
  subscriptionCancelledNotice,
  subscriptionProspectiveNotice,
} from "../index.ts";

const origin = { environment: "app.langwatch.ai", sentAt: 1_790_000_000_000 };
const TONE_EMOJI = Object.values(NOTICE_TONES);

/** Sign-up cards and their digest lead with their own verdict marks (ADR-228). */
const STATUS_EMOJI = [...TONE_EMOJI, "✅", "⛔"];

/** A two-line card (ADR-228): no header block, its first line is a section. */
const isLines = (message: SlackNoticeMessage): boolean => message.blocks[0]?.type === "section";

const headerOf = (message: SlackNoticeMessage): string => {
  const header = message.blocks[0];
  if (header?.type === "card" && header.title) return header.title.text;
  if (header?.type === "section" && header.text) return header.text.text.replaceAll("*", "");
  if (header?.type !== "header") throw new Error("expected the first block to be a header");
  return header.text.text;
};

const cardOf = (message: SlackNoticeMessage) => {
  const card = message.blocks[0];
  if (card?.type !== "card") throw new Error("expected the first block to be a card");
  return card;
};

const fieldLabelsOf = (message: SlackNoticeMessage): string[] =>
  message.blocks.flatMap((block: KnownBlock) =>
    block.type === "section" && block.fields
      ? block.fields.map((field) => field.text.split("\n")[0]?.replaceAll("*", "") ?? "")
      : [],
  );

const buttonUrlsOf = (message: SlackNoticeMessage): string[] =>
  message.blocks.flatMap((block) => {
    if (block.type === "card") return (block.actions ?? []).flatMap((b) => (b.url ? [b.url] : []));
    if (block.type !== "actions") return [];
    return block.elements.flatMap((element) =>
      element.type === "button" && element.url ? [element.url] : [],
    );
  });

const urlsIn = (props: unknown): string[] =>
  typeof props === "object" && props !== null
    ? Object.entries(props)
        .filter(([key]) => key !== "appUrl")
        .map(([, value]) => value)
        .filter(
          (value): value is string => typeof value === "string" && value.startsWith("https://"),
        )
    : [];

describe("given the Slack notice registry", () => {
  it("gives every notice a unique identifier", () => {
    const ids = slackNotices.map((notice) => notice.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives every notice at least one fixture", () => {
    for (const notice of slackNotices) expect(notice.fixtures.length).toBeGreaterThan(0);
  });

  describe.each(
    slackNotices.flatMap((notice) =>
      notice.fixtures.map((fixture) => ({
        notice,
        fixture,
        label: `${notice.id} / ${fixture.name}`,
      })),
    ),
  )("when $label is rendered", ({ notice, fixture }) => {
    const message = notice.renderUnknown({ props: fixture.props, origin });

    /** @scenario "Every notice renders from each of its fixtures" */
    it("matches its stored rendering", () => {
      expect(message).toMatchSnapshot();
    });

    /** @scenario "Every notice opens with one status emoji in its header" */
    /** @scenario "A card notice opens its title with one status emoji" */
    it("opens its header with exactly one status emoji", () => {
      const header = headerOf(message);
      expect(STATUS_EMOJI.filter((emoji) => header.startsWith(`${emoji} `))).toHaveLength(1);
      expect(STATUS_EMOJI.filter((emoji) => header.includes(emoji))).toHaveLength(1);
    });

    it("carries a plain-text fallback led by its header", () => {
      expect(message.text.startsWith(headerOf(message))).toBe(true);
    });

    it.runIf(isLines(message))("has no footer, as a two-line card", () => {
      const contexts = message.blocks.filter((block) => block.type === "context");
      expect(JSON.stringify(contexts)).not.toContain("app.langwatch.ai");
    });

    it.skipIf(isLines(message))("ends with where and when it was sent", () => {
      const footer = message.blocks.at(-1);
      expect(footer?.type).toBe("context");
      expect(JSON.stringify(footer)).toContain("app.langwatch.ai");
    });

    /** @scenario "Every link the props carry becomes a button" */
    it("turns every link in its props into a button", () => {
      expect(buttonUrlsOf(message)).toEqual(expect.arrayContaining(urlsIn(fixture.props)));
    });
  });
});

const render = ({ notice, props }: { notice: RegisteredNotice; props: unknown }) =>
  notice.renderUnknown({ props, origin });

/** The two lines of a sign-up card, as Slack shows them. */
const linesOf = (message: SlackNoticeMessage): string[] =>
  message.blocks.flatMap((block) => {
    if (block.type === "section" && block.text) return [block.text.text];
    if (block.type === "context") {
      return block.elements.flatMap((element) => ("text" in element ? [element.text] : []));
    }
    return [];
  });

const buttonsOf = (message: SlackNoticeMessage): string[] =>
  message.blocks.flatMap((block) =>
    block.type === "actions"
      ? block.elements.flatMap((element) => (element.type === "button" ? [element.text.text] : []))
      : [],
  );

describe("the sign-up card notice", () => {
  const fixture = (name: string) => {
    const found = signUpCardNotice.fixtures.find((one) => one.name === name);
    if (!found) throw new Error(`no fixture ${name}`);
    return render({ notice: signUpCardNotice, props: found.props });
  };

  /** @scenario "An allowed Google sign-up reads Allowed with its door and why, and an Ops button" */
  it("reads Allowed in green with its door, why and company, and one Ops button", () => {
    const message = fixture("google, all fine, then a company");
    expect(linesOf(message)).toEqual([
      "✅ *Allowed* · noor.haddad@acme.example",
      "Google · No warning signs · Haddad Labs",
    ]);
    expect(message.colour).toBe("#2EB67D");
    expect(buttonsOf(message)).toEqual(["Ops"]);
  });

  /** @scenario "A company series holds the card with the pattern count, never the names" */
  it("holds in amber with the pattern count and no look-alike names, with Accept and Switch off", () => {
    const message = fixture("allowed, then held for a company series");
    expect(linesOf(message)).toEqual([
      "⚠️ *Held* · jordan.mvx@acme.example",
      "Email · acme52116 · fake pattern ×37",
    ]);
    expect(message.colour).toBe("#ECB22E");
    expect(buttonsOf(message)).toEqual(["Accept", "Switch off"]);
  });

  /** @scenario "When the AI judge decided, the card names it with its confidence" */
  it("names the AI judge with its confidence as a whole percentage", () => {
    expect(linesOf(fixture("old account, the AI judge says no"))).toEqual([
      "🚨 *Held* · kx7wq2mz@acme.example",
      "Old account · AI 93% fake",
    ]);
    expect(linesOf(fixture("the AI judge says no"))[1]).toBe("Google · AI 93% fake · No account");
  });

  /** @scenario "A banned domain is called banned on the card, and the person sees the usual refusal" */
  it("calls a banned domain banned, at every door it was tried, with no buttons", () => {
    const message = fixture("banned domain, at two doors");
    expect(linesOf(message)).toEqual([
      "⛔ *Refused* · sam@acme-banned.example",
      "Email, Google · Banned domain · No account",
    ]);
    expect(buttonsOf(message)).toEqual([]);
    expect(linesOf(fixture("trash email"))[1]).toBe("Email · Trash email · No account");
  });

  /** @scenario "The address is shown once" */
  it("shows the address once, alias tries as a count", () => {
    const message = fixture("gmail alias tries");
    const shown = JSON.stringify(message.blocks);
    expect(shown.split("riley.chen@mailbox.example")).toHaveLength(2);
    expect(linesOf(message)[1]).toBe("Email · No warning signs · 2 alias tries");
  });

  /** @scenario "Words are printed once" */
  it("has no header, footer or note repeating the lines", () => {
    const message = fixture("allowed, then held for a company series");
    expect(message.blocks.map((block) => block.type)).toEqual(["section", "context", "actions"]);
    expect(JSON.stringify(message.blocks).split("acme52116")).toHaveLength(2);
  });

  /** @scenario "A thread line shows its own time only when it was delivered late" */
  it("writes only the words, escaped, when the line is posted within two minutes", () => {
    const at = Temporal.Instant.from("2026-12-08T17:15:50Z").epochMilliseconds;
    const postedAt = at + 120_000;
    expect(renderSignUpCardLine({ at, postedAt, words: "Company A&B <x>" }).text).toBe(
      "Company A&amp;B &lt;x&gt;",
    );
  });

  /** @scenario "A thread line shows its own time only when it was delivered late" */
  it("starts a late line with the event's own day and time in Slack's date form", () => {
    const at = Temporal.Instant.from("2026-12-08T17:15:00Z").epochMilliseconds;
    const postedAt = Temporal.Instant.from("2026-12-08T17:17:01Z").epochMilliseconds;
    expect(renderSignUpCardLine({ at, postedAt, words: "Held" }).text).toBe(
      `<!date^${at / 1_000}^{date_short_pretty} at {time}|2026-12-08T17:15Z> Held`,
    );
  });
});

describe("the sign-up refusal digest notice", () => {
  const [flood] = signUpRefusalDigestNotice.fixtures;

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("counts the held-back refusals in red and tallies their reasons, with no address", () => {
    const message = render({ notice: signUpRefusalDigestNotice, props: flood?.props });
    expect(message.colour).toBe("#E01E5A");
    expect(linesOf(message)).toEqual([
      "⛔ *37 more would be refused* · more than 10 within 15 minutes",
      "Random-looking address ×31 · Numbered suffix ×29 · Trash email ×6",
    ]);
    expect(message.text).not.toContain("@");
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("counts real refusals apart from watch mode's would-be refusals in one summary", () => {
    const message = render({
      notice: signUpRefusalDigestNotice,
      props: {
        refused: 2,
        wouldBeRefused: 1,
        windowMinutes: 15,
        reasons: [{ reason: "Trash email", count: 3 }],
        appUrl: "https://app.langwatch.ai",
      },
    });
    expect(linesOf(message)[0]).toBe(
      "⛔ *2 more refused, 1 would be refused* · more than 10 within 15 minutes",
    );
  });
});

describe("the SCIM sync summary notice", () => {
  const [large, deactivations] = scimSyncSummaryNotice.fixtures;

  /** @scenario "A SCIM summary omits zero counts and caps the names" */
  it("caps the added names at three and counts the rest", () => {
    const card = cardOf(render({ notice: scimSyncSummaryNotice, props: large?.props }));
    expect(card.title?.text).toBe("📇 SCIM updated Acme Robotics");
    expect(card.subtitle?.text).toBe("42 added · 3 updated · 2 deactivated · 1 failed");
    expect(card.body?.text).toBe("Added: Riley Chen, Morgan Ellis, Sam Okafor and 39 more");
  });

  it("omits zero counts and the names line", () => {
    const card = cardOf(render({ notice: scimSyncSummaryNotice, props: deactivations?.props }));
    expect(card.subtitle?.text).toBe("2 deactivated");
    expect(card.body).toBeUndefined();
  });
});

describe("the subscription notices", () => {
  /** @scenario "A subscription notice names the organization, the plan and the subscription" */
  it("names the prospect's organization, plan and customer", () => {
    const message = render({
      notice: subscriptionProspectiveNotice,
      props: subscriptionProspectiveNotice.fixtures[0]?.props,
    });
    expect(fieldLabelsOf(message)).toEqual(["Organization", "Plan", "Customer"]);
    expect(JSON.stringify(message.blocks)).toContain("Asked about annual billing for 40 seats.");
  });

  it("names the activated subscription, its start, seats and traces", () => {
    const message = render({
      notice: subscriptionActivatedNotice,
      props: subscriptionActivatedNotice.fixtures[0]?.props,
    });
    expect(fieldLabelsOf(message)).toEqual([
      "Subscription ID",
      "Start date",
      "Seats",
      "Traces/month",
    ]);
    expect(message.text).toContain("Seats: 12");
    expect(message.text).toContain("Traces/month: 200,000");
  });

  it("says Now for a subscription with no start date", () => {
    const message = render({
      notice: subscriptionActivatedNotice,
      props: subscriptionActivatedNotice.fixtures[1]?.props,
    });
    expect(message.text).toContain("Start date: Now");
    expect(message.text).toContain("Seats: -");
  });

  it("names the cancelled subscription and when", () => {
    const message = render({
      notice: subscriptionCancelledNotice,
      props: subscriptionCancelledNotice.fixtures[0]?.props,
    });
    expect(fieldLabelsOf(message)).toEqual(["Subscription ID", "Cancellation date"]);
  });
});

describe("the limit notices", () => {
  /** @scenario "A limit notice names the organization, its admin, its plan and the cap it hit" */
  it.each([planLimitReachedNotice, resourceLimitReachedNotice])(
    "$id names the cap as used/allowed",
    (notice) => {
      const message = render({ notice, props: notice.fixtures[0]?.props });
      expect(fieldLabelsOf(message).slice(0, 3)).toEqual(["Organization", "Admin", "Plan"]);
      expect(message.text).toMatch(/: [\d,]+\/[\d,]+/);
    },
  );

  it("says unknown where the organization has no admin on record", () => {
    const message = render({
      notice: resourceLimitReachedNotice,
      props: resourceLimitReachedNotice.fixtures[1]?.props,
    });
    expect(message.text).toContain("Admin: unknown");
  });
});

describe("the self-hosted signal notice", () => {
  /** @scenario "A self-hosted lead signal names the install and what it reports" */
  it("heads with the signal and names the company, release, users, traces and instance", () => {
    const message = render({
      notice: selfHostedSignalNotice,
      props: selfHostedSignalNotice.fixtures[0]?.props,
    });
    expect(headerOf(message)).toContain("run by a company we already know");
    expect(fieldLabelsOf(message)).toEqual([
      "Company",
      "Release",
      "Users",
      "Traces, last 28 days",
      "Instance",
    ]);
  });

  it("falls back to dashes and unknowns where the report said nothing", () => {
    const message = render({
      notice: selfHostedSignalNotice,
      props: selfHostedSignalNotice.fixtures[1]?.props,
    });
    expect(message.text).toContain("Company: Unknown");
    expect(message.text).toContain("Release: unknown");
    expect(message.text).toContain("Users: -");
  });
});

describe("the license purchase notice", () => {
  /** @scenario "A license purchase names the buyer, the plan, the seats and the amount" */
  it("formats the amount from Stripe's minor unit", () => {
    const message = render({
      notice: licensePurchaseNotice,
      props: licensePurchaseNotice.fixtures[0]?.props,
    });
    expect(fieldLabelsOf(message)).toEqual(["Buyer", "Plan", "Seats", "Amount"]);
    expect(message.text).toContain("Amount: $12,500.00");
  });
});

describe("the billing threshold failure notice", () => {
  /** @scenario "A billing threshold failure links to the subscription in Stripe" */
  it("names the subscription and the reason, and links to it in Stripe", () => {
    const message = render({
      notice: billingThresholdFailureNotice,
      props: billingThresholdFailureNotice.fixtures[0]?.props,
    });
    expect(fieldLabelsOf(message)).toEqual(["Stripe subscription", "Reason"]);
    expect(buttonUrlsOf(message)).toEqual([
      "https://dashboard.stripe.com/subscriptions/sub_1QxAcmeExample",
    ]);
    expect(JSON.stringify(message.blocks)).toContain("one renewal invoice");
  });

  it("links to Stripe's test dashboard for a test-mode subscription", () => {
    const message = render({
      notice: billingThresholdFailureNotice,
      props: billingThresholdFailureNotice.fixtures[1]?.props,
    });
    expect(buttonUrlsOf(message)).toEqual([
      "https://dashboard.stripe.com/test/subscriptions/sub_1QxAcmeExample",
    ]);
  });
});

describe("the credits payment notice", () => {
  /** @scenario "Ops hear of every credits payment event in Slack" */
  it.each([
    { event: "purchase_recorded", title: "Credits purchased", tone: "win" },
    { event: "payment_failed", title: "Credits payment failed", tone: "warning" },
    { event: "dispute_opened", title: "Credits payment disputed", tone: "failure" },
    { event: "dispute_won", title: "Credits dispute won", tone: "win" },
    { event: "dispute_lost", title: "Credits dispute lost", tone: "loss" },
    { event: "refunded", title: "Credits payment refunded", tone: "loss" },
    { event: "amount_mismatch", title: "Credits paid a different amount", tone: "failure" },
    { event: "auto_top_up_on", title: "Auto top-up turned on", tone: "win" },
    { event: "auto_top_up_charged", title: "Auto top-up charged", tone: "win" },
    {
      event: "auto_top_up_needs_confirmation",
      title: "Auto top-up needs the cardholder",
      tone: "warning",
    },
    { event: "auto_top_up_off", title: "Auto top-up turned off", tone: "warning" },
    {
      event: "auto_top_up_limit_reached",
      title: "Auto top-up monthly limit reached",
      tone: "warning",
    },
    { event: "auto_top_up_daily_max", title: "Auto top-up daily cap reached", tone: "failure" },
    { event: "auto_top_up_unanswered", title: "Auto top-up never answered", tone: "failure" },
  ] as const)("titles $event as $title", ({ event, title, tone }) => {
    const message = render({
      notice: creditsPaymentNotice,
      props: {
        event,
        organizationId: "organization_KAXYxPR8MU",
        amount: "$10.00 (EUR 8.50 charged)",
        stripeId: "pi_1QxAcmeExample",
        stripeTestMode: true,
      },
    });

    expect(headerOf(message)).toBe(`${NOTICE_TONES[tone]} ${title}`);
    expect(fieldLabelsOf(message)).toEqual(["Organization id", "Amount", "Stripe payment"]);
    expect(buttonUrlsOf(message)).toEqual([
      "https://dashboard.stripe.com/test/payments/pi_1QxAcmeExample",
    ]);
  });

  it("links a customer id to the customer's page", () => {
    const message = render({
      notice: creditsPaymentNotice,
      props: {
        event: "auto_top_up_off",
        organizationId: "organization_KAXYxPR8MU",
        amount: "$25.00",
        stripeId: "cus_QxAcmeExample",
        stripeTestMode: true,
      },
    });

    expect(buttonUrlsOf(message)).toEqual([
      "https://dashboard.stripe.com/test/customers/cus_QxAcmeExample",
    ]);
  });

  it("adds Stripe's reason when it gives one", () => {
    const message = render({
      notice: creditsPaymentNotice,
      props: {
        event: "payment_failed",
        organizationId: "organization_KAXYxPR8MU",
        amount: "$10.00",
        stripeId: "pi_1QxAcmeExample",
        reason: "insufficient_funds",
      },
    });

    expect(fieldLabelsOf(message)).toEqual([
      "Organization id",
      "Amount",
      "Stripe payment",
      "Reason",
    ]);
  });
});
