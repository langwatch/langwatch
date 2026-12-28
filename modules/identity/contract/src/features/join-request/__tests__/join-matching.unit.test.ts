import { describe, expect, it } from "vitest";

import {
  coarseColleagueCount,
  isPublicEmailDomain,
  type JoinCandidateOrganization,
  type JoinLookupDecision,
  type JoinOffer,
  extractJoinDomain,
  organizationAdmitsDomain,
  organizationAdmitsDomainAutomatically,
  PUBLIC_EMAIL_DOMAINS,
  readJoinerRole,
  seatForJoiner,
  resolveJoinLookup,
} from "../join-matching.ts";

/**
 * The offers behind an `ask`, or a failure naming the outcome that arrived.
 * Narrowing, not casting: a decision that stopped being `ask` fails here
 * rather than reading `organizations` off a variant without them.
 */
function asked(decision: JoinLookupDecision): readonly JoinOffer[] {
  if (decision.outcome !== "ask") {
    throw new Error(`expected an "ask" decision, got "${decision.outcome}"`);
  }
  return decision.organizations;
}

/**
 * Tests reveal discipline: hidden organizations answer the same as non-existent ones.
 * Spec: specs/identity/join-matching-and-privacy.feature
 */

const acme: JoinCandidateOrganization = {
  organizationId: "org_acme",
  name: "Acme",
  domainJoin: "request",
  connectionAdmitsDomain: false,
  verifiedMembersOnDomain: 3,
  memberCount: 117,
  autoJoinDomains: [],
  domainProved: false,
};

const lookup = (
  organizations: JoinCandidateOrganization[],
  overrides: { email?: string; verified?: boolean; licensed?: boolean } = {},
) =>
  resolveJoinLookup({
    email: overrides.email ?? "sam@acme.com",
    verified: overrides.verified ?? true,
    organizations,
    autoJoinLicensed: overrides.licensed ?? true,
  });

describe("given a verified work address", () => {
  describe("when organizations hold verified addresses on the domain", () => {
    /** @scenario A verified work address finds the organization its colleagues are in */
    it("offers the organization by name and a colleague count, nothing more", () => {
      const decision = lookup([acme]);

      expect(decision).toEqual({
        outcome: "ask",
        organizations: [{ organizationId: "org_acme", name: "Acme", colleagueCount: 100 }],
      });
      // Nothing about who those colleagues are: the offer's whole shape is
      // three fields, and none of them names a person.
      expect(Object.keys(asked(decision)[0]!)).toEqual([
        "organizationId",
        "name",
        "colleagueCount",
      ]);
    });

    /** @scenario One verified colleague on the domain is enough to ask */
    it("offers an organization with a single verified colleague", () => {
      const decision = lookup([{ ...acme, verifiedMembersOnDomain: 1 }]);

      expect(decision.outcome).toBe("ask");
    });

    /** @scenario Two organizations on one domain are both offered to ask */
    it("offers both organizations rather than guessing between them", () => {
      const decision = lookup([
        acme,
        { ...acme, organizationId: "org_acme_labs", name: "Acme Labs" },
      ]);

      expect(decision.outcome).toBe("ask");
      expect(asked(decision).map((organization) => organization.organizationId)).toEqual([
        "org_acme",
        "org_acme_labs",
      ]);
    });

    /** @scenario The team with the most colleagues leads the list */
    it("offers the largest organization first, and equal sizes in the order they came", () => {
      const solo = (n: number): JoinCandidateOrganization => ({
        ...acme,
        organizationId: `org_solo_${n}`,
        name: `Solo ${n}`,
        verifiedMembersOnDomain: 1,
        memberCount: 1,
      });
      const team = { ...acme, organizationId: "org_team", memberCount: 4 };

      const decision = lookup([solo(1), solo(2), solo(3), solo(4), solo(5), team, solo(6)]);

      expect(asked(decision).map((organization) => organization.organizationId)).toEqual([
        "org_team",
        "org_solo_1",
        "org_solo_2",
        "org_solo_3",
        "org_solo_4",
        "org_solo_5",
        "org_solo_6",
      ]);
    });

    /** @scenario The colleague count is coarse and never a list */
    it("rounds the member count rather than reporting it exactly", () => {
      const decision = lookup([{ ...acme, memberCount: 117 }]);

      const offered = asked(decision)[0]!;
      expect(offered.colleagueCount).not.toBe(117);
      expect(offered.colleagueCount).toBe(100);
    });
  });

  describe("when only unverified addresses hold the domain", () => {
    /** @scenario Only verified addresses count as evidence */
    it("offers nothing, because an unverified address is not evidence", () => {
      expect(lookup([{ ...acme, verifiedMembersOnDomain: 0 }])).toEqual({
        outcome: "none",
      });
    });
  });

  describe("when the address is written differently from the one on file", () => {
    /** @scenario The address is compared the way it is compared everywhere else */
    it("matches through the attach-time fold and refuses a subdomain", () => {
      // Uppercase, a plus tag and surrounding space all fold to the same
      // domain the identifier was attached with.
      expect(lookup([acme], { email: "  SAM+news@Acme.COM " }).outcome).toBe("ask");

      // A subdomain is a DIFFERENT domain, and that is settled before any
      // organization is consulted: the candidate list is built for whatever
      // this answers, so `mail.acme.com` never reads the `acme.com` list.
      expect(extractJoinDomain("  SAM+news@Acme.COM ")).toBe("acme.com");
      expect(extractJoinDomain("sam@mail.acme.com")).toBe("mail.acme.com");

      // And with the list the repository would actually return for that
      // domain — nobody holds a verified `mail.acme.com` address — nothing is
      // offered, which is what keeps a lookalike from matching a company.
      expect(
        lookup([{ ...acme, verifiedMembersOnDomain: 0 }], {
          email: "sam@mail.acme.com",
        }),
      ).toEqual({ outcome: "none" });
    });
  });
});

describe("given an address a public email provider issued", () => {
  describe("when organizations hold verified addresses on that domain", () => {
    /** @scenario A public email domain matches nothing, in any mode */
    it("matches nothing whatever the organizations have set", () => {
      const consumer = { ...acme, autoJoinDomains: ["gmail.com"] };

      for (const domainJoin of ["request", "auto"] as const) {
        expect(lookup([{ ...consumer, domainJoin }], { email: "sam@gmail.com" })).toEqual({
          outcome: "none",
        });
      }
    });

    it("treats every listed provider as public and a company subdomain as not", () => {
      for (const domain of PUBLIC_EMAIL_DOMAINS) {
        expect(isPublicEmailDomain(domain)).toBe(true);
      }
      expect(isPublicEmailDomain("acme.com")).toBe(false);
      // `mail.acme.com` is a company subdomain, not consumer mail. Waving one
      // through would be the same mistake as matching one.
      expect(isPublicEmailDomain("mail.gmail.com")).toBe(false);
    });

    it("covers the country variants of every provider it lists", () => {
      // A HAND-TYPED LIST DRIFTS, and each gap is a directory of who works
      // where: an address on a missed variant reads as a work address, so a
      // stranger who verifies one is told an organization's name and size.
      // Pinned by brand, so adding a provider means adding its variants.
      const variantsOf: Record<string, string[]> = {
        hotmail: ["com", "co.uk", "fr", "de", "it", "es", "nl", "be"],
        live: ["com", "co.uk", "de", "fr", "it", "nl", "be"],
        outlook: ["com", "de", "fr", "es", "it"],
        yahoo: ["com", "co.uk", "co.jp", "de", "fr", "it", "es", "ca", "com.au", "com.br"],
        gmx: ["com", "de", "net", "at", "ch"],
      };

      const missing: string[] = [];
      for (const [brand, suffixes] of Object.entries(variantsOf)) {
        for (const suffix of suffixes) {
          const domain = `${brand}.${suffix}`;
          if (!isPublicEmailDomain(domain)) missing.push(domain);
        }
      }
      expect(missing).toEqual([]);
    });

    it("lists no domain twice and no domain that cannot be one", () => {
      // `prontonmail.com` sat three lines above `protonmail.com` and matched
      // nothing at all — the tell that the list was typed rather than
      // checked.
      expect(new Set(PUBLIC_EMAIL_DOMAINS).size).toBe(PUBLIC_EMAIL_DOMAINS.length);
      for (const domain of PUBLIC_EMAIL_DOMAINS) {
        expect(domain).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
      }
    });
  });
});

describe("given organizations that are not open to the domain", () => {
  describe("when each is looked up", () => {
    /** @scenario An organization whose identity provider already admits people is not offered */
    it("names an organization whose connection already admits the domain, never as an ask", () => {
      expect(lookup([{ ...acme, connectionAdmitsDomain: true }])).toEqual({
        outcome: "sso",
        organization: { organizationId: "org_acme", name: "Acme" },
      });
    });

    /** @scenario An organization that turned joining off is invisible, not refused */
    it("answers nothing at all rather than refusing", () => {
      expect(lookup([{ ...acme, domainJoin: "off" }])).toEqual({
        outcome: "none",
      });
    });

    /** @scenario Refusing to offer never says why */
    it("answers every closed door identically", () => {
      const closed = [
        lookup([{ ...acme, domainJoin: "off" }]),
        lookup([{ ...acme, verifiedMembersOnDomain: 0 }]),
        lookup([], { email: "sam@gmail.com" }),
        lookup([]),
      ];

      for (const decision of closed) {
        expect(decision).toEqual(closed[0]);
      }
    });
  });
});

describe("given a domain whose identity provider one organization owns", () => {
  const owner: JoinCandidateOrganization = {
    ...acme,
    connectionAdmitsDomain: true,
    verifiedMembersOnDomain: 0,
  };
  const stray = (organizationId: string, name: string): JoinCandidateOrganization => ({
    ...acme,
    organizationId,
    name,
    memberCount: 1,
    verifiedMembersOnDomain: 1,
  });

  describe("when colleagues also made workspaces of their own on the domain", () => {
    /** @scenario A domain an identity provider owns names that organization and offers no other */
    it("names the owner without a count and offers neither workspace", () => {
      const decision = lookup([stray("org_labs", "Acme Labs"), owner, stray("org_two", "Acme")]);

      expect(decision).toEqual({
        outcome: "sso",
        organization: { organizationId: "org_acme", name: "Acme" },
      });
    });

    /** @scenario A domain an identity provider owns names that organization and offers no other */
    it("does not walk anybody into a workspace with an automatic door", () => {
      const automatic: JoinCandidateOrganization = {
        ...stray("org_labs", "Acme Labs"),
        domainJoin: "auto",
        autoJoinDomains: ["acme.com"],
        domainProved: true,
      };

      expect(lookup([automatic, owner]).outcome).toBe("sso");
    });
  });

  describe("when two organizations' identity providers claim the domain", () => {
    /** @scenario A domain two identity providers claim names neither */
    it("names neither and offers nothing", () => {
      const other = { ...owner, organizationId: "org_other", name: "Other" };

      expect(lookup([owner, other, stray("org_labs", "Acme Labs")])).toEqual({ outcome: "none" });
    });
  });

  describe("when the owner turned joining off", () => {
    /** @scenario An identity-provider organization that turned joining off is not named */
    it("names nothing and still offers no workspace", () => {
      expect(lookup([{ ...owner, domainJoin: "off" }, stray("org_labs", "Acme Labs")])).toEqual({
        outcome: "none",
      });
    });
  });
});

describe("given a work organization with a single member", () => {
  describe("when a verified colleague on the same domain looks it up", () => {
    /** @scenario A one-person organization is offered, because a person still decides */
    it("offers it, and an administrator still gates the outcome", () => {
      const solo: JoinCandidateOrganization = {
        ...acme,
        verifiedMembersOnDomain: 1,
        memberCount: 1,
      };

      // Offering this is the orphan-organization fix doing its job. The asker
      // learns only that somebody at a domain they have ALREADY PROVED they
      // hold uses LangWatch, and the one person there decides.
      expect(lookup([solo])).toEqual({
        outcome: "ask",
        organizations: [{ organizationId: "org_acme", name: "Acme", colleagueCount: 1 }],
      });
    });

    it("never lets an unproven organization admit anybody automatically", () => {
      const solo: JoinCandidateOrganization = {
        ...acme,
        domainJoin: "auto",
        autoJoinDomains: ["acme.com"],
        verifiedMembersOnDomain: 1,
        memberCount: 1,
      };

      // The proof requirement is what makes the automatic path safe without
      // a personal-organization predicate: however many accounts receive
      // mail on a domain, only whoever controls it can prove it.
      expect(lookup([solo]).outcome).toBe("ask");
      expect(
        organizationAdmitsDomainAutomatically({
          organization: solo,
          domain: "acme.com",
        }),
      ).toBe(false);
    });
  });
});

describe("given an address nobody has verified", () => {
  describe("when the lookup runs", () => {
    /** @scenario Nothing is revealed before the address is verified */
    it("answers nothing without consulting the organizations at all", () => {
      expect(lookup([acme], { verified: false })).toEqual({ outcome: "none" });
    });
  });
});

describe("given an organization that admits its domain automatically", () => {
  describe("when a verified colleague on that domain looks it up", () => {
    it("admits them without an administrator in the loop", () => {
      const decision = lookup([
        {
          ...acme,
          domainJoin: "auto",
          autoJoinDomains: ["acme.com"],
          domainProved: true,
        },
      ]);

      expect(decision).toEqual({
        outcome: "auto",
        organization: {
          organizationId: "org_acme",
          name: "Acme",
          colleagueCount: 100,
        },
      });
    });

    it("falls back to asking when the domain is not proved", () => {
      // Nobody gates the automatic path, so members' addresses are not
      // evidence here, however many there are: any two accounts on an
      // unlisted consumer mail host can receive mail on a domain. Proof of
      // control is what opens this door.
      expect(
        lookup([
          {
            ...acme,
            domainJoin: "auto",
            autoJoinDomains: ["acme.com"],
            verifiedMembersOnDomain: 4,
            domainProved: false,
          },
        ]).outcome,
      ).toBe("ask");
    });

    it("falls back to asking when the administrator never named the domain", () => {
      expect(
        lookup([{ ...acme, domainJoin: "auto", autoJoinDomains: [], verifiedMembersOnDomain: 4 }])
          .outcome,
      ).toBe("ask");
    });

    it("falls back to asking when two organizations both claim the domain", () => {
      const automatic = {
        ...acme,
        domainJoin: "auto" as const,
        autoJoinDomains: ["acme.com"],
        domainProved: true,
      };
      const decision = lookup([
        automatic,
        { ...automatic, organizationId: "org_acme_labs", name: "Acme Labs" },
      ]);

      // Guessing which company somebody works for is the one thing this must
      // never do, so neither is admitted and both are offered.
      expect(decision.outcome).toBe("ask");
    });

    /** @scenario Losing the license stops automatic joining without stranding members */
    it("falls back to asking on an unlicensed deployment", () => {
      const decision = lookup(
        [
          {
            ...acme,
            domainJoin: "auto",
            autoJoinDomains: ["acme.com"],
            domainProved: true,
          },
        ],
        { licensed: false },
      );

      // The gate holds `auto` and lets `request` through: nobody already in
      // is stranded, the next colleague simply waits for an approval.
      expect(decision.outcome).toBe("ask");
    });
  });
});

describe("given the pure helpers the rules are built from", () => {
  describe("when a domain is read off an address", () => {
    it("folds the address the way attach does", () => {
      expect(extractJoinDomain("  SAM+news@Acme.COM ")).toBe("acme.com");
      expect(extractJoinDomain("not-an-address")).toBeNull();
      expect(extractJoinDomain("@acme.com")).toBeNull();
    });
  });

  describe("when a member count is coarsened", () => {
    it("stays exact below ten and buckets above it", () => {
      expect(coarseColleagueCount(0)).toBe(0);
      expect(coarseColleagueCount(3)).toBe(3);
      expect(coarseColleagueCount(9)).toBe(9);
      expect(coarseColleagueCount(12)).toBe(10);
      expect(coarseColleagueCount(99)).toBe(90);
      expect(coarseColleagueCount(117)).toBe(100);
      expect(coarseColleagueCount(980)).toBe(950);
      expect(coarseColleagueCount(4321)).toBe(4300);
    });
  });

  describe("when the automatic rule is asked about one organization", () => {
    it("requires the named domain, the proof and an open door", () => {
      const automatic: JoinCandidateOrganization = {
        ...acme,
        domainJoin: "auto",
        autoJoinDomains: ["acme.com"],
        domainProved: true,
      };

      expect(
        organizationAdmitsDomainAutomatically({
          organization: automatic,
          domain: "acme.com",
        }),
      ).toBe(true);
      expect(
        organizationAdmitsDomainAutomatically({
          organization: automatic,
          domain: "other.com",
        }),
      ).toBe(false);
      expect(
        organizationAdmitsDomainAutomatically({
          organization: { ...automatic, domainJoin: "request" },
          domain: "acme.com",
        }),
      ).toBe(false);
    });

    /** @scenario "A lapse stops new people and stops nobody who is already here" */
    it("refuses to admit automatically on a domain whose record stopped being published", () => {
      // A lapsed proof reaches this seam as no proof at all: the repository
      // reads a LAPSED domain as unproved, and the rule needs no second
      // field to treat it that way.
      const automatic: JoinCandidateOrganization = {
        ...acme,
        domainJoin: "auto",
        autoJoinDomains: ["acme.com"],
        verifiedMembersOnDomain: 2,
        domainProved: false,
      };

      expect(
        organizationAdmitsDomainAutomatically({
          organization: automatic,
          domain: "acme.com",
        }),
      ).toBe(false);
      // Asking is still open, and deliberately: a request reaches somebody at
      // the company, who is exactly the person able to tell a colleague from
      // whoever now owns a domain this company let go.
      expect(organizationAdmitsDomain({ organization: automatic, domain: "acme.com" })).toBe(true);
    });
  });
});

describe("readJoinerRole()", () => {
  describe("when the stored seat is one a joiner may land on", () => {
    it("returns it", () => {
      expect(readJoinerRole("DEVELOPER")).toBe("DEVELOPER");
      expect(readJoinerRole("MEMBER")).toBe("MEMBER");
    });
  });

  describe("when the stored seat is missing or not a joiner seat", () => {
    it("falls back to a Member seat", () => {
      expect(readJoinerRole(null)).toBe("MEMBER");
      expect(readJoinerRole(undefined)).toBe("MEMBER");
      expect(readJoinerRole("ADMIN")).toBe("MEMBER");
    });
  });
});

describe("seatForJoiner()", () => {
  describe("when the request was made from the terminal", () => {
    /** @scenario A request made from the terminal lands as a Developer when approved */
    it("lands a Developer whatever the joiner seat says", () => {
      expect(seatForJoiner({ origin: "cli", joinerRole: "MEMBER" })).toBe("DEVELOPER");
      expect(seatForJoiner({ origin: "cli", joinerRole: "DEVELOPER" })).toBe("DEVELOPER");
    });
  });

  describe("when the request was made on the web", () => {
    /** @scenario A request made on the web keeps the organisation's joiner seat */
    it("lands the organisation's joiner seat, unchanged", () => {
      expect(seatForJoiner({ origin: "web", joinerRole: "MEMBER" })).toBe("MEMBER");
      expect(seatForJoiner({ origin: "web", joinerRole: "DEVELOPER" })).toBe("DEVELOPER");
    });
  });
});
