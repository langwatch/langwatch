/**
 * @vitest-environment node
 *
 * @see specs/langy/langy-session-key.feature
 *
 * Tests verify the DEFAULT disposition (fail-closed) and three owner-drawn boundaries.
 */
import { assert, describe, expect, it } from "vitest";

import {
  classifyForLangy,
  LANGY_AUTH_SCOPE_FAMILY_NAMES,
  LANGY_TEAM_KEY_PERMISSIONS,
  langyCandidatePermissions,
  langyUnattendedPermissions,
  splitPermission,
} from "../langy-permission-policy.ts";

// The cross-products live at module scope rather than as loops inside the
// `it`. Nested `describe`s already put a test body four levels deep, so a
// loop-in-a-loop there reads as tangled to any complexity measure — and a
// table plus `it.each` names the failing grain in the test report instead of
// burying it in one opaque assertion.

// The auth scope: every write grain on every family whose writes change who
// can do what, or change a credential. `view` is deliberately absent from the
// action list — the read half of the rule is asserted separately below.
// Drawn from the policy's own exported inventory rather than hand-copied —
// a family added to AUTH_SCOPE_FAMILIES is asserted here automatically.
const AUTH_SCOPE_WRITES = ["create", "update", "delete", "manage"].flatMap((action) =>
  LANGY_AUTH_SCOPE_FAMILY_NAMES.map((family) => `${family}:${action}`),
);

// The actions no family may carry, because the user-permission ceiling does
// not bound them: public disclosure, credential rotation, cross-principal
// credential audit.
const CEILING_ESCAPING_GRAINS = [
  "traces:share",
  "virtualKeys:rotate",
  "virtualKeys:viewOtherPersonal",
  // Not a ceiling-escaping ACTION, but the grain that would make the rotate
  // exclusion fiction: the hierarchy folds `:rotate` into `:manage`,
  // so `virtualKeys:manage` is withheld as a single grain.
  "virtualKeys:manage",
  // The self-invocation gate: `langy:create` is the ceiling permission on
  // `POST /api/langy`, so a key holding it can start Langy turns recursively.
  "langy:create",
  "langy:manage",
  // LangWatch-staff platform surgery, not tenant data.
  "ops:manage",
  "ops:view",
];

// The widened surface this policy now exists to express: full CRUD on
// ordinary tenant data, including the grains the old allowlist refused.
const DELEGABLE_GRAINS = [
  "experiments:view",
  "prompts:view",
  "prompts:create",
  "prompts:manage",
  "evaluations:create",
  "traces:view",
  "project:view",
  "datasets:delete",
  "scenarios:manage",
  "triggers:create",
  "workflows:delete",
  // The auth scope READS — "auth scope read is okay" is half of the owner's
  // rule, and a boundary test that only asserts the refusals would let a
  // tightening quietly take the reads with it. (`organization:view` is NOT
  // here: the policy would allow it, but it is org-exclusive and therefore
  // `unreachable` on the project-scoped key — asserted separately below.)
  "team:view",
  "auditLog:view",
  // virtualKeys carries writes (owner decision, 2026-08-21): people drive the
  // AI Gateway through Langy, and minting keys is bounded by the caller's own
  // grant. `:rotate` stays excluded, and so does `:manage`, because the
  // hierarchy folds `:rotate` into it — asserted below.
  "virtualKeys:view",
  "virtualKeys:create",
  "virtualKeys:delete",
];

describe("classifyForLangy", () => {
  describe("given a resource family the policy has never heard of", () => {
    // Deliberately invented. If a real family is ever named any of these, the
    // point still holds — the test is about the DEFAULT, not these strings.
    const unknownFamilies = [
      "billing:create",
      "piiExport:create",
      "impersonation:update",
      "somethingNobodyHasWrittenYet:view",
    ];

    describe("when it is classified", () => {
      it("refuses it, so a family invented next quarter is not delegable before anyone assesses it", () => {
        for (const permission of unknownFamilies) {
          expect(
            classifyForLangy(permission).disposition,
            `${permission} must not be delegable by default`,
          ).toBe("excluded");
        }
      });

      it("says how to decide, so the refusal is a prompt rather than a dead end", () => {
        const verdict = classifyForLangy("billing:create");
        expect(verdict).toMatchObject({ disposition: "excluded" });
        if (verdict.disposition !== "excluded") throw new Error("unreachable");
        expect(verdict.reason).toContain("FULL_ACCESS_FAMILIES");
        expect(verdict.reason).toContain("AUTH_SCOPE_FAMILIES");
        expect(verdict.reason).toContain("FULLY_EXCLUDED_FAMILIES");
      });
    });
  });

  describe("given an action the policy has never heard of", () => {
    describe("when it is classified", () => {
      it("refuses it, even on a family Langy is otherwise fully trusted with", () => {
        // `prompts` carries full CRUD.
        expect(classifyForLangy("prompts:purge").disposition).toBe("excluded");
        expect(classifyForLangy("prompts:exfiltrate").disposition).toBe("excluded");
      });
    });
  });

  describe("given the secrets family", () => {
    describe("when any grain of it is classified", () => {
      /** @scenario Langy cannot read my project's secrets, even though I can */
      it.each(["secrets:view", "secrets:create", "secrets:manage"])(
        "refuses %s — there is no safe read of a stored credential",
        (permission) => {
          expect(classifyForLangy(permission).disposition).toBe("excluded");
        },
      );
    });
  });

  describe("given a write on the auth scope", () => {
    describe("when it is classified", () => {
      /** @scenario Langy cannot change who can do what, even though I can */
      it.each(AUTH_SCOPE_WRITES)("refuses %s, with the reason stated", (permission) => {
        const verdict = classifyForLangy(permission);

        expect(
          verdict.disposition,
          `${permission} writes the auth scope and must never be delegable`,
        ).toBe("excluded");
        // Narrows for the assertion below without a branch — a branch here
        // would silently pass on the `granted` verdict this test exists to
        // catch.
        assert(verdict.disposition === "excluded");
        expect(verdict.reason.length).toBeGreaterThan(0);
      });
    });
  });

  describe("given an action the user-permission ceiling does not bound", () => {
    describe("when it is classified", () => {
      it.each(CEILING_ESCAPING_GRAINS)(
        "refuses %s on every family, trusted or not",
        (permission) => {
          expect(classifyForLangy(permission).disposition).toBe("excluded");
        },
      );
    });
  });

  describe("given the grains Langy is meant to have", () => {
    describe("when they are classified", () => {
      it.each(DELEGABLE_GRAINS)(
        "grants %s, so the policy is not vacuously strict",
        (permission) => {
          expect(
            classifyForLangy(permission).disposition,
            `${permission} should be delegable`,
          ).toBe("granted");
        },
      );
    });
  });

  describe("given a grain the policy allows on a family only an org-tier binding can grant", () => {
    describe("when it is classified", () => {
      it.each(["organization:view", "governance:manage", "activityMonitor:view", "aiTools:manage"])(
        "calls %s unreachable, not granted and not excluded",
        (permission) => {
          const verdict = classifyForLangy(permission);
          expect(verdict.disposition).toBe("unreachable");
          assert(verdict.disposition === "unreachable");
          // The reason names the actual wall, because "widen your own role" is
          // useless advice for a scope refusal.
          expect(verdict.reason).toContain("project-scoped");
        },
      );
    });
  });

  describe("given a string that is not a resource:action permission", () => {
    describe("when it is classified", () => {
      it("refuses it rather than guessing", () => {
        expect(classifyForLangy("nonsense").disposition).toBe("excluded");
        expect(classifyForLangy("").disposition).toBe("excluded");
      });
    });
  });
});

describe("langyUnattendedPermissions", () => {
  describe("when the ceiling of an unattended turn is read", () => {
    /** @scenario "The unattended allowlist is pinned to what a board read needs" */
    it("is exactly the list a board read needs, so no permission joins by accident", () => {
      expect(langyUnattendedPermissions()).toEqual([
        "analytics:view",
        "traces:view",
        "traces:create",
        "cost:view",
        "evaluations:view",
        "scenarios:view",
        "annotations:view",
        "experiments:view",
        "prompts:view",
        "gatewayUsage:view",
      ]);
    });

    /** @scenario "An unattended key may send its run's trace and write nothing else" */
    it("holds permissions Langy may hold in a chat, each a view but trace ingest", () => {
      const candidates = langyCandidatePermissions();
      const writes = langyUnattendedPermissions().filter(
        (permission) => splitPermission(permission).action !== "view",
      );

      expect(writes).toEqual(["traces:create"]);
      for (const permission of langyUnattendedPermissions()) {
        expect(candidates).toContain(permission);
      }
    });

    it.each([
      "traces:update",
      "traces:delete",
      "traces:share",
      "prompts:create",
      "datasets:create",
    ])("leaves the write %s out", (permission) => {
      expect(langyUnattendedPermissions()).not.toContain(permission);
    });

    it.each([
      "team:view",
      "organization:view",
      "project:view",
      "auditLog:view",
      "datasets:view",
      "workflows:view",
      "triggers:view",
      "playground:view",
      "virtualKeys:view",
      "gatewayProviders:view",
      "webhookEndpoints:view",
      "complianceExport:view",
      "secrets:view",
    ])("leaves %s out", (permission) => {
      expect(langyUnattendedPermissions()).not.toContain(permission);
    });

    it("is far shorter than every view permission Langy may hold", () => {
      const everyView = langyCandidatePermissions().filter(
        (permission) => splitPermission(permission).action === "view",
      );

      expect(everyView.length).toBeGreaterThan(langyUnattendedPermissions().length);
      expect(everyView).toContain("auditLog:view");
    });
  });
});

describe("A2A targets", () => {
  /** They hold sealed upstream credentials, so Langy reads them and never registers one. */
  it("grants gatewayA2aTargets:view and refuses gatewayA2aTargets:manage", () => {
    expect(classifyForLangy("gatewayA2aTargets:view").disposition).toBe("granted");
    expect(classifyForLangy("gatewayA2aTargets:manage").disposition).toBe("excluded");
    expect(langyCandidatePermissions()).not.toContain("gatewayA2aTargets:manage");
  });
});

describe("braiding", () => {
  /** ADR-201 §2: braiding is a person's decision, so an agent never braids. */
  it("refuses braids:manage and never mints it on Langy's key", () => {
    expect(classifyForLangy("braids:manage").disposition).toBe("excluded");
    expect(langyCandidatePermissions()).not.toContain("braids:manage");
    expect(langyUnattendedPermissions()).not.toContain("braids:manage");
  });
});

describe("looking inside other people's personal projects", () => {
  /** ADR-272: the right belongs to a person by name, so the assistant holds it for nobody. */
  it.each(["personalProjects:view", "personalProjects:manage"])(
    "refuses %s by a decision on record",
    (permission) => {
      const verdict = classifyForLangy(permission);

      assert(verdict.disposition === "excluded");
      expect(verdict.reason).toContain("ADR-272");
    },
  );

  it("never puts personalProjects:view on a chat, unattended or team key", () => {
    expect(langyCandidatePermissions()).not.toContain("personalProjects:view");
    expect(langyUnattendedPermissions()).not.toContain("personalProjects:view");
    expect(LANGY_TEAM_KEY_PERMISSIONS).not.toContain("personalProjects:view");
  });
});

describe("given the team key's permission set (ADR-232 decision 6)", () => {
  it("is never empty, since membership is holding every permission in it", () => {
    expect(LANGY_TEAM_KEY_PERMISSIONS.length).toBeGreaterThan(0);
    for (const permission of LANGY_TEAM_KEY_PERMISSIONS) {
      expect(langyCandidatePermissions()).toContain(permission);
    }
  });
});
