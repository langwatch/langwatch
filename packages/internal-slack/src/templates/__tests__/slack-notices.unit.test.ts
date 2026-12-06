import type { KnownBlock } from "@slack/types";
import { describe, expect, it } from "vitest";

import { NOTICE_TONES, type RegisteredNotice, type SlackNoticeMessage } from "../../notice.ts";
import {
  billingThresholdFailureNotice,
  blockedSignUpNotice,
  licensePurchaseNotice,
  newOrganizationNotice,
  newUserNotice,
  planLimitReachedNotice,
  resourceLimitReachedNotice,
  scimSyncSummaryNotice,
  selfHostedSignalNotice,
  signUpRefusalDigestNotice,
  signUpScreenedNotice,
  slackNotices,
  subscriptionActivatedNotice,
  subscriptionCancelledNotice,
  subscriptionProspectiveNotice,
} from "../index.ts";

const origin = { environment: "app.langwatch.ai", sentAt: 1_790_000_000_000 };
const TONE_EMOJI = Object.values(NOTICE_TONES);

const headerOf = (message: SlackNoticeMessage): string => {
  const header = message.blocks[0];
  if (header?.type === "card" && header.title) return header.title.text;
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
      expect(TONE_EMOJI.filter((emoji) => header.startsWith(`${emoji} `))).toHaveLength(1);
      expect(TONE_EMOJI.filter((emoji) => header.includes(emoji))).toHaveLength(1);
    });

    it("carries a plain-text fallback led by its header", () => {
      expect(message.text.startsWith(headerOf(message))).toBe(true);
    });

    it("ends with where and when it was sent", () => {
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

describe("the new-organisation notice", () => {
  const [campaign, bare] = newOrganizationNotice.fixtures;

  /** @scenario "A new organisation's card names who created it and where" */
  it("names the organisation, the person, their campaign and phone", () => {
    const card = cardOf(render({ notice: newOrganizationNotice, props: campaign?.props }));
    expect(card.title?.text).toBe("🏢 Acme Robotics · new organisation");
    expect(card.subtitle?.text).toBe("Morgan Ellis · morgan.ellis@acme.example");
    expect(card.body?.text).toBe("Campaign launch-week · +31 20 555 0100");
  });

  it("leaves the body out where the sign-up gave neither campaign nor phone", () => {
    const card = cardOf(render({ notice: newOrganizationNotice, props: bare?.props }));
    expect(card.body).toBeUndefined();
  });

  /** @scenario "A card's buttons open the user and the organisation in ops" */
  it("opens the user and the organisation in ops, the organisation as primary", () => {
    const card = cardOf(render({ notice: newOrganizationNotice, props: campaign?.props }));
    expect(card.actions?.map((button) => [button.text.text, button.url, button.style])).toEqual([
      ["User in ops", "https://app.langwatch.ai/ops/users?q=user_morgan", undefined],
      [
        "Organisation in ops",
        "https://app.langwatch.ai/ops/organizations?q=organization_acme",
        "primary",
      ],
    ]);
  });
});

describe("the new-user notice", () => {
  const [invitation, sso, scim] = newUserNotice.fixtures;

  /** @scenario "A join card names the person, the organisation and the route they came by" */
  it.each([
    [invitation, "👋 Riley Chen joined Acme Robotics", "riley.chen@acme.example · via invitation"],
    [sso, "👋 Riley Chen joined Acme Robotics", "riley.chen@acme.example · via SSO (Okta)"],
    [scim, "👋 Somebody joined an organisation", "via SCIM"],
  ])("names the route in %#", (fixture, title, subtitle) => {
    const card = cardOf(render({ notice: newUserNotice, props: fixture?.props }));
    expect(card.title?.text).toBe(title);
    expect(card.subtitle?.text).toBe(subtitle);
  });

  it("opens the user and the organisation in ops", () => {
    const message = render({ notice: newUserNotice, props: invitation?.props });
    expect(buttonUrlsOf(message)).toEqual([
      "https://app.langwatch.ai/ops/users?q=user_riley",
      "https://app.langwatch.ai/ops/organizations?q=organization_acme",
    ]);
  });
});

describe("the sign-up screened notice", () => {
  const [allowed, unsure, refused, noAccount] = signUpScreenedNotice.fixtures;

  /** @scenario "Each screened sign-up is posted once, coloured by its verdict" */
  it.each([
    [allowed, "#2EB67D", "👋 New sign-up allowed"],
    [unsure, "#ECB22E", "⚠️ New sign-up under review"],
    [refused, "#E01E5A", "🚨 New sign-up would be refused"],
    [noAccount, "#E01E5A", "🚨 Sign-up refused"],
  ])("colours and titles the verdict in %#", (fixture, colour, header) => {
    const message = render({ notice: signUpScreenedNotice, props: fixture?.props });
    expect(message.colour).toBe(colour);
    expect(headerOf(message)).toBe(header);
  });

  /** @scenario "The card says why in signal words and shows no more than today's post" */
  it("says why in the signals' words beside the door and the screening id", () => {
    const message = render({ notice: signUpScreenedNotice, props: refused?.props });
    expect(fieldLabelsOf(message)).toEqual(["Why", "Door", "Screening"]);
    expect(message.text).toContain("Why: Random-looking address · Numbered suffix");
    expect(message.text).toContain("Screening: signupscreening_3");
  });

  /** @scenario "Unsure and refused cards carry Accept and Switch off" */
  it("gives an unsure or refused account Accept and Switch off, opening the Ops pages that act", () => {
    for (const [fixture, userId] of [
      [unsure, "user_xkqzvbtw"],
      [refused, "user_xkqzvbt4471"],
    ] as const) {
      const message = render({ notice: signUpScreenedNotice, props: fixture?.props });
      expect(buttonUrlsOf(message)).toEqual([
        `https://app.langwatch.ai/ops/users?q=${userId}&review=accept`,
        `https://app.langwatch.ai/ops/suspensions?suspend=${userId}`,
      ]);
    }
  });

  /** @scenario "An existing account the screening holds is posted as under review" */
  it("titles an existing account held at its first gated door as under review", () => {
    const props = { ...(refused?.props as object), door: "existing", mode: "enforce" };
    const message = render({ notice: signUpScreenedNotice, props });
    expect(headerOf(message)).toBe("🚨 Existing account under review");
    expect(message.text).toContain("Door: Existing account, at its first gated door");
    expect(buttonUrlsOf(message)).toHaveLength(2);
  });

  /** @scenario "In enforce, a flagged company holds its founder's account and posts to #new-signups" */
  it("titles a held company and names it with its look-alikes, with Accept and Switch off", () => {
    const company = signUpScreenedNotice.fixtures.find(
      (fixture) => fixture.name === "company under review",
    );
    const message = render({ notice: signUpScreenedNotice, props: company?.props });
    expect(headerOf(message)).toBe("⚠️ Company under review");
    expect(fieldLabelsOf(message)).toEqual(["Why", "Door", "Company", "Look-alikes", "Screening"]);
    expect(message.text).toContain("Look-alikes: acme1002 · acme1001");
    expect(buttonUrlsOf(message)).toHaveLength(2);
  });

  it("titles a company refused in enforce without claiming the account is already switched off", () => {
    const company = signUpScreenedNotice.fixtures.find(
      (fixture) => fixture.name === "company under review",
    );
    const props = { ...(company?.props as object), decision: "refuse", mode: "enforce" };
    const message = render({ notice: signUpScreenedNotice, props });
    expect(headerOf(message)).toBe("🚨 Company refused");
  });

  it("gives an allowed account only its user in ops, and an account never written no buttons", () => {
    expect(buttonUrlsOf(render({ notice: signUpScreenedNotice, props: allowed?.props }))).toEqual([
      "https://app.langwatch.ai/ops/users?q=user_riley",
    ]);
    const message = render({ notice: signUpScreenedNotice, props: noAccount?.props });
    expect(buttonUrlsOf(message)).toEqual([]);
    expect(JSON.stringify(message.blocks)).toContain("No account was written.");
  });
});

describe("the sign-up refusal digest notice", () => {
  const [flood] = signUpRefusalDigestNotice.fixtures;

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("counts the held-back refusals in red and tallies their signals, with no address", () => {
    const message = render({ notice: signUpRefusalDigestNotice, props: flood?.props });
    expect(message.colour).toBe("#E01E5A");
    expect(headerOf(message)).toBe("🚨 37 more sign-ups would be refused");
    expect(fieldLabelsOf(message)).toEqual([
      "Random-looking address",
      "Numbered suffix",
      "Throwaway domain",
    ]);
    expect(message.text).not.toContain("@");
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

describe("the blocked sign-up notice", () => {
  const [throwaway, unknownCountry, flood] = blockedSignUpNotice.fixtures;

  /** @scenario "A blocked sign-up card names the full address, the reason and the country" */
  it("names the full address, the reason and the country", () => {
    const card = cardOf(render({ notice: blockedSignUpNotice, props: throwaway?.props }));
    expect(card.title?.text).toBe("⚠️ Blocked sign up: riley@temp-mail.cc");
    expect(card.subtitle?.text).toBe("Throwaway email domain · NL");
    expect(card.body).toBeUndefined();
  });

  it("leaves the country out where it is not known", () => {
    const card = cardOf(render({ notice: blockedSignUpNotice, props: unknownCountry?.props }));
    expect(card.subtitle?.text).toBe("Too many sign-ups from one network");
  });

  /** @scenario "A blocked sign-up summary counts the refusals and lists the addresses that fit" */
  it("counts a minute's refusals and lists the full addresses that fit, then the rest", () => {
    const card = cardOf(render({ notice: blockedSignUpNotice, props: flood?.props }));
    expect(card.title?.text).toBe("⚠️ 41 more sign ups blocked in the same minute");
    expect(card.subtitle?.text).toBe("Throwaway email domain · Failed the human check · NL · Tor");
    expect(card.body?.text).toBe(
      "riley@temp-mail.cc, morgan@temp-mail.io, sam.okafor@acme.example, noa.bar@acme.example, alex.long-name-for-testing@acme.example, jamie.another-long-address@acme.example +35 more",
    );
    expect(card.body?.text.length).toBeLessThanOrEqual(200);
  });

  it("lists every address when they all fit", () => {
    const card = cardOf(
      render({
        notice: blockedSignUpNotice,
        props: {
          blocked: [
            { email: "a@temp-mail.cc", reason: "Throwaway email domain" },
            { email: "b@temp-mail.cc", reason: "Throwaway email domain" },
          ],
          total: 2,
        },
      }),
    );
    expect(card.body?.text).toBe("a@temp-mail.cc, b@temp-mail.cc");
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
