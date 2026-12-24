/**
 * What a new sign-up tells Customer.io.
 * @see specs/features/customer-io-nurturing-integration.feature
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fireOrganizationCreated,
  firstNameTraitOf,
  fireSignup,
  websiteVisitAlias,
} from "../nurturing-signup-identification-service.rules.ts";

const SIGNUP = {
  userId: "user-1",
  email: "jane@example.com",
  name: "Jane Doe",
  organizationId: "org-1",
  organizationName: "Acme Corp",
  traces: { hasTraces: false, lastTraceAt: null },
};

afterEach(() => vi.useRealTimers());

describe("fireSignup", () => {
  describe("given a sign-up whose name is an email address", () => {
    describe("when the sign-up is identified", () => {
      /** @scenario "A sign-up with an email-like or one-letter name sends no first name" */
      it("sends no first_name", () => {
        const calls = fireSignup({ ...SIGNUP, name: "jane@acme.com", signUpData: {} });

        const { traits } = calls[0] as { traits: Record<string, unknown> };
        expect(traits).not.toHaveProperty("first_name");
      });
    });
  });

  describe("given a sign-up at a moment with milliseconds", () => {
    describe("when the sign-up is identified", () => {
      /** @scenario "Customer.io date attributes are sent as Unix seconds" */
      it("decides to send createdAt as whole Unix seconds", () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_792_664_000_123);

        const calls = fireSignup({ ...SIGNUP, signUpData: {} });

        expect(calls[0]).toMatchObject({ traits: { createdAt: 1_792_664_000 } });
      });
    });
  });

  describe("given a person completing onboarding with their role and company size", () => {
    describe("when the onboarding flow completes", () => {
      /** @scenario "New signup identifies user with traits in Customer.io" */
      /** @scenario "A sign-up is identified with the first name when the name looks like one" */
      it("decides to identify them with email, name, role and company size", () => {
        const calls = fireSignup({
          ...SIGNUP,
          signUpData: { yourRole: "engineer", companySize: "11-50" },
        });

        expect(calls[0]).toMatchObject({
          type: "identify",
          userId: "user-1",
          traits: {
            email: "jane@example.com",
            name: "Jane Doe",
            first_name: "Jane",
            role: "engineer",
            company_size: "11-50",
            has_traces: false,
            has_evaluations: false,
          },
        });
      });

      /** @scenario "A founder who signs up is identified with seat admin" */
      it("decides to identify the founder with seat admin", () => {
        const calls = fireSignup(SIGNUP);

        expect(calls[0]).toMatchObject({ type: "identify", traits: { seat: "admin" } });
      });

      /**
       * @scenario "New signup associates user with organization via group call"
       * @scenario "The sign-up path keeps its calls"
       */
      it("decides to associate them with their organization by name", () => {
        const calls = fireSignup({ ...SIGNUP, signUpData: { companySize: "11-50" } });

        expect(calls[1]).toMatchObject({
          type: "group",
          userId: "user-1",
          groupId: "org-1",
          traits: { name: "Acme Corp", company_size: "11-50", plan: "free" },
        });
      });

      /** @scenario "A founder who signs up is linked to their organization as admin" */
      it("decides to link the founder to their organization as admin", () => {
        const calls = fireSignup(SIGNUP);

        expect(calls[1]).toMatchObject({
          type: "group",
          groupId: "org-1",
          traits: { name: "Acme Corp", relationshipAttributes: { seat: "admin" } },
        });
      });

      /** @scenario "New signup tracks signed_up event" */
      it("decides to track a signed_up event carrying the sign-up answers", () => {
        const calls = fireSignup({
          ...SIGNUP,
          signUpData: { yourRole: "engineer", companySize: "11-50" },
        });

        expect(calls[2]).toMatchObject({
          type: "track",
          userId: "user-1",
          event: "signed_up",
          properties: { yourRole: "engineer", companySize: "11-50" },
        });
      });

      /** @scenario "Signup defaults include has_prompts and has_simulations as false" */
      it("decides to send every milestone trait as not yet reached", () => {
        const calls = fireSignup(SIGNUP);

        expect(calls[0]).toMatchObject({
          traits: {
            has_prompts: false,
            has_simulations: false,
            has_traces: false,
            has_evaluations: false,
          },
        });
      });
    });
  });

  describe("given a sign-up carrying optional marketing answers", () => {
    describe("when the onboarding flow completes", () => {
      /** @scenario "Signup identification includes optional marketing fields when present" */
      it("includes the campaign and how they heard about us", () => {
        const calls = fireSignup({
          ...SIGNUP,
          signUpData: { utmCampaign: "launch-week", howDidYouHearAboutUs: "twitter" },
        });

        expect(calls[0]).toMatchObject({
          traits: { utm_campaign: "launch-week", how_heard: "twitter" },
        });
      });
    });
  });

  describe("given a sign-up carrying a first-touch lead source", () => {
    describe("when the onboarding flow completes", () => {
      /** @scenario "Signup with ref in URL sends lead_source trait and event property to Customer.io" */
      it("sends lead_source as a trait and leadSource as an event property", () => {
        const calls = fireSignup({ ...SIGNUP, signUpData: { leadSource: "website" } });

        expect(calls[0]).toMatchObject({ traits: { lead_source: "website" } });
        expect(calls[2]).toMatchObject({
          event: "signed_up",
          properties: { leadSource: "website" },
        });
      });

      /** @scenario "Signup forwards utm tuple to Customer.io" */
      it("forwards the whole utm tuple", () => {
        const calls = fireSignup({
          ...SIGNUP,
          signUpData: {
            utmSource: "google",
            utmMedium: "cpc",
            utmCampaign: "launch-week",
            utmTerm: "llm observability",
            utmContent: "variant-a",
          },
        });

        expect(calls[0]).toMatchObject({
          traits: {
            utm_source: "google",
            utm_medium: "cpc",
            utm_campaign: "launch-week",
            utm_term: "llm observability",
            utm_content: "variant-a",
          },
        });
      });
    });
  });

  describe("given a sign-up with no attribution at all", () => {
    describe("when the onboarding flow completes", () => {
      /** @scenario "Signup without attribution omits those fields from Customer.io traits" */
      it("omits the attribution keys rather than sending them empty", () => {
        const calls = fireSignup(SIGNUP);

        const { traits } = calls[0] as { traits: Record<string, unknown> };
        for (const key of [
          "lead_source",
          "utm_source",
          "utm_medium",
          "utm_campaign",
          "utm_term",
          "utm_content",
          "referrer",
        ]) {
          expect(traits).not.toHaveProperty(key);
        }
      });
    });
  });
});

describe("firstNameTraitOf", () => {
  describe("given a name", () => {
    describe("when its first word is read", () => {
      /** @scenario "A sign-up with an email-like or one-letter name sends no first name" */
      it.each([
        ["Jane Doe", { first_name: "Jane" }],
        ["Cher", { first_name: "Cher" }],
        ["  Ana  Maria Lopez ", { first_name: "Ana" }],
        ["jane doe", { first_name: "jane" }],
        ["jane@acme.com", {}],
        ["", {}],
        ["   ", {}],
        [null, {}],
        ["J", {}],
        ["J Doe", {}],
        ["jdoe42", {}],
        ["j_doe", {}],
        ["jane.doe", {}],
      ])("decides %j yields %j", (name, expected) => {
        expect(firstNameTraitOf(name)).toEqual(expected);
      });
    });
  });
});

describe("websiteVisitAlias", () => {
  const VISITOR = "019a7c2e-1b2c-7d3e-8f40-123456789abc";

  describe("given a sign-up that carries the website visitor's PostHog id", () => {
    /** @scenario A sign-up from langwatch.ai joins the visitor's website journey in PostHog */
    it("aliases the visitor id to the user id", () => {
      expect(
        websiteVisitAlias({ userId: "user-1", signUpData: { websiteDistinctId: VISITOR } }),
      ).toEqual([{ userId: "user-1", alias: VISITOR }]);
    });
  });

  describe("given a sign-up with no usable website id", () => {
    /** @scenario A sign-up without a website PostHog id sends no alias */
    it.each([
      ["no sign-up data", null],
      ["no website id", { utmSource: "linkedin" }],
      ["the cookieless placeholder", { websiteDistinctId: "$posthog_cookieless" }],
      ["the user id itself", { websiteDistinctId: "user-1" }],
    ])("sends none for %s", (_case, signUpData) => {
      expect(websiteVisitAlias({ userId: "user-1", signUpData })).toEqual([]);
    });
  });
});

describe("fireOrganizationCreated", () => {
  describe("given a sign-up that arrived from a campaign", () => {
    /** @scenario Organization creation tracks sign-up attribution in PostHog */
    it("decides an organization_created that sets the attribution once on the person", () => {
      const event = fireOrganizationCreated({
        userId: "user-1",
        organizationId: "org-1",
        signUpData: {
          leadSource: "website",
          utmSource: "newsletter",
          utmMedium: "email",
          utmCampaign: "weekly-42",
          utmTerm: null,
          utmContent: "",
          referrer: "https://example.com/",
        },
      });

      expect(event).toEqual({
        userId: "user-1",
        event: "organization_created",
        properties: {
          lead_source: "website",
          utm_source: "newsletter",
          utm_medium: "email",
          utm_campaign: "weekly-42",
          referrer: "https://example.com/",
          organization_id: "org-1",
          $groups: { organization: "org-1" },
          $set_once: {
            signup_lead_source: "website",
            signup_utm_source: "newsletter",
            signup_utm_medium: "email",
            signup_utm_campaign: "weekly-42",
            signup_referrer: "https://example.com/",
          },
        },
      });
    });

    it("leaves every other sign-up answer out of the event", () => {
      const { properties } = fireOrganizationCreated({
        userId: "user-1",
        organizationId: "org-1",
        signUpData: { utmSource: "newsletter", yourRole: "engineer", companySize: "1-10" },
      });

      expect(Object.keys(properties ?? {}).toSorted()).toEqual([
        "$groups",
        "$set_once",
        "organization_id",
        "utm_source",
      ]);
    });
  });

  describe("given a sign-up with no attribution at all", () => {
    /** @scenario Organization creation without attribution tracks no attribution properties */
    it("decides an organization_created with only the organization id and no person property", () => {
      for (const signUpData of [undefined, null]) {
        expect(
          fireOrganizationCreated({ userId: "user-1", organizationId: "org-1", signUpData }),
        ).toEqual({
          userId: "user-1",
          event: "organization_created",
          properties: {
            organization_id: "org-1",
            $groups: { organization: "org-1" },
            $set_once: {},
          },
        });
      }
    });
  });
});
