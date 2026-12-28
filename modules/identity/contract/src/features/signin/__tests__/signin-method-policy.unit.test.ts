/**
 * The instance's method-set policy, over the four facts a deployment answers. semantics survive
 * being expressed as method policy — it proves the same way,
 * The suite moved with the policy. What it proved before — that ADR-027's
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  LOCAL_METHOD_SET,
  PASSKEY_METHOD,
  PASSWORD_METHOD,
  SignInMethodPolicyService,
  type SignInMethodPolicyInputs,
} from "../signin-method-policy.ts";
import { routeSignIn, routingIdentifierOf } from "../signin-routing.ts";

const federationLicensed = vi.fn<() => Promise<boolean>>();
const resolveAuthProvider = vi.fn<() => Promise<string>>();

let selfHosted = true;
let offersPasskeys = false;
let issuesOwnPasswords = false;
let mountedSocial: string[] = [];
let heldBackSocial: string[] = [];

const inputs: SignInMethodPolicyInputs = {
  resolveAuthProvider: () => resolveAuthProvider(),
  federationLicensed: () => federationLicensed(),
  offersPasskeys: () => offersPasskeys,
  issuesOwnPasswords: () => issuesOwnPasswords,
  selfHosted: () => selfHosted,
  offeredSocialMethodIds: async () => mountedSocial,
  heldBackSocialMethodIds: async () => heldBackSocial,
};

/**
 * The gate as ADR-027 leaves it: a denied licence is reported by
 * `resolveAuthProvider` as email mode, which is the coercion the policy trusts
 * rather than repeating.
 */
function licensedStore(licensed: boolean) {
  federationLicensed.mockResolvedValue(licensed);
  resolveAuthProvider.mockResolvedValue(licensed ? "auth0" : "email");
}

describe("the instance sign-in method policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selfHosted = true;
    offersPasskeys = false;
    issuesOwnPasswords = false;
    mountedSocial = [];
    heldBackSocial = [];
  });
  describe("given a self-hosted installation configured with a single OAuth provider", () => {
    beforeEach(() => {
      licensedStore(true);
    });

    /** @scenario "The provider env becomes the default method set" */
    /** @scenario "A licensed self-hosted deployment reports federation as licensed" */
    it("makes the configured provider the offered method, exactly as before", async () => {
      const policy = await SignInMethodPolicyService.create(inputs).resolvePolicy();

      expect(policy.defaultMethods).toEqual([
        { id: "auth0", kind: "federated", connectionId: null },
      ]);
      expect(policy.federationLicensed).toBe(true);
      expect(policy.selfHosted).toBe(true);
    });

    /** @scenario "The provider env becomes the default method set" */
    it("ends nothing when a second method joins the set", async () => {
      const policy = await SignInMethodPolicyService.create(inputs).resolvePolicy();
      const withPasskey = {
        ...policy,
        defaultMethods: [
          ...policy.defaultMethods,
          { id: "passkey", kind: "passkey" as const, connectionId: null },
        ],
      };

      const decision = routeSignIn({
        identifier: null,
        breakGlass: false,
        policy: withPasskey,
        domainConnection: null,
        activeConnections: [],
      });

      // The first method is still there, and still offered: a method set is
      // additive, which is the entire difference from a global one-provider
      // invariant.
      expect(decision.methodSet).toEqual(withPasskey.defaultMethods);
      expect(decision.methodSet[0]).toEqual({
        id: "auth0",
        kind: "federated",
        connectionId: null,
      });
    });
  });

  describe("given a deployment that offers passkeys", () => {
    beforeEach(() => {
      licensedStore(true);
      offersPasskeys = true;
    });

    it("appends the passkey to the default method set", async () => {
      const policy = await SignInMethodPolicyService.create(inputs).resolvePolicy();

      expect(policy.defaultMethods[policy.defaultMethods.length - 1]).toEqual(PASSKEY_METHOD);
    });

    /**
     * Break-glass has to work from any machine. A passkey is bound to one
     * device, so naming it in the set would fail exactly the person who
     * needs break-glass — sitting at a different machine.
     */
    it("keeps the passkey out of the break-glass set", async () => {
      const policy = await SignInMethodPolicyService.create(inputs).resolvePolicy();

      expect(policy.localMethods).toEqual(LOCAL_METHOD_SET);
      expect(policy.localMethods).not.toContainEqual(PASSKEY_METHOD);
    });
  });

  describe("given a license gate that denies", () => {
    /**
     * The gate evicts its memo on rejection (ADR-027 Decision 6): a second
     * read would be a second licensing scan, holding slow database reads
     * open exactly when the database is already struggling.
     */
    it("does not ask the provider resolver a second question", async () => {
      licensedStore(false);

      await SignInMethodPolicyService.create(inputs).resolvePolicy();

      expect(resolveAuthProvider).not.toHaveBeenCalled();
    });
  });

  describe("given a self-hosted installation whose license gate denies", () => {
    beforeEach(() => {
      licensedStore(false);
    });

    /** @scenario "A never-licensed installation offers no federated method" */
    /** @scenario "A never-licensed installation offers no social provider either" */
    it("offers the email and password method set and no federated one", async () => {
      const policy = await SignInMethodPolicyService.create(inputs).resolvePolicy();

      expect(policy.federationLicensed).toBe(false);
      expect(policy.defaultMethods).toEqual([PASSWORD_METHOD]);
      expect(policy.localMethods).toEqual(LOCAL_METHOD_SET);
      expect(
        policy.defaultMethods.some((method: { kind: string }) => method.kind === "federated"),
      ).toBe(false);
    });

    /** @scenario "A never-licensed installation offers no federated method" */
    it("keeps every federated method out of the routing decision too", async () => {
      const policy = await SignInMethodPolicyService.create(inputs).resolvePolicy();

      const decision = routeSignIn({
        identifier: null,
        breakGlass: false,
        policy,
        domainConnection: null,
        activeConnections: [],
      });

      expect(decision.outcome).toBe("method_picker");
      expect(decision.methodSet).toEqual([PASSWORD_METHOD]);
    });
  });

  describe("when the deployment names no federated method at all", () => {
    it("answers the capability question without waiting on the licensing store", () => {
      // Synchronous by contract: the before-hook must be able to leave an
      // email-mode deployment alone without a store read in the way.
      expect(SignInMethodPolicyService.deploymentIsFederationCapable("email")).toBe(false);
      expect(federationLicensed).not.toHaveBeenCalled();
    });
  });
  describe("when the deployment issues its own passwords beside its provider", () => {
    beforeEach(() => {
      licensedStore(true);
      offersPasskeys = true;
      issuesOwnPasswords = true;
    });

    /** @scenario "A deployment that issues its own passwords offers one beside its provider" */
    it("offers the password behind the federated method, which still leads", async () => {
      const policy = await SignInMethodPolicyService.create(inputs).resolvePolicy();

      expect(policy.defaultMethods).toEqual([
        { id: "auth0", kind: "federated", connectionId: null },
        PASSWORD_METHOD,
        PASSKEY_METHOD,
      ]);
    });

    /** @scenario "A deployment that issues its own passwords offers one beside its provider" */
    it("offers no password beside it when the deployment does not issue its own", async () => {
      issuesOwnPasswords = false;

      const policy = await SignInMethodPolicyService.create(inputs).resolvePolicy();

      expect(policy.defaultMethods.map((method) => method.id)).toEqual(["auth0", "passkey"]);
    });

    /** @scenario "The credential routes answer on a deployment that offers a password" */
    it("ranks a password the account holds, which is what lets it be offered back", async () => {
      const policy = await SignInMethodPolicyService.create(inputs).resolvePolicy();

      const decision = routeSignIn({
        identifier: routingIdentifierOf("sam@home.net"),
        breakGlass: false,
        policy,
        domainConnection: null,
        activeConnections: [],
        account: { hasPassword: true, hasPasskey: false, providerIds: [], connectionIds: [] },
      });

      expect(decision.methodSet.map((method) => method.id)).toEqual(["password"]);
    });
  });

  describe("given social providers mounted on their credentials", () => {
    const offeredIds = async () =>
      (await SignInMethodPolicyService.create(inputs).resolvePolicy()).defaultMethods.map(
        ({ id }) => id,
      );

    beforeEach(() => {
      federationLicensed.mockResolvedValue(true);
      resolveAuthProvider.mockResolvedValue("google");
    });

    /** @scenario "Every social provider this deployment mounted is offered by name" */
    it("offers each mounted provider under its own name, once, however many ways it was named", async () => {
      mountedSocial = ["google"];

      expect(await offeredIds()).toEqual(["google"]);
    });

    /** @scenario "Social providers mount on their credentials, not on the provider env" */
    it("offers every mounted provider behind the named one, and lands a typo in email mode", async () => {
      mountedSocial = ["google", "github"];

      expect(await offeredIds()).toEqual(["google", "github"]);
      expect(await offeredIds()).not.toContain("gitlab");

      resolveAuthProvider.mockResolvedValue("email");

      expect(await offeredIds()).toEqual(["password"]);
    });

    /** @scenario "With the flag off, neither the sign-in nor the sign-up rail offers Claude" */
    it("leaves a named provider a release flag holds back off the rail, keeping the others", async () => {
      resolveAuthProvider.mockResolvedValue("claude");
      mountedSocial = ["google"];
      heldBackSocial = ["claude"];

      expect(await offeredIds()).toEqual(["google"]);

      issuesOwnPasswords = true;

      expect(await offeredIds()).toEqual(["google", "password"]);
    });
  });

  describe("given a deployment whose provider is the Auth0 broker", () => {
    const resolve = () => SignInMethodPolicyService.create(inputs).resolvePolicy();
    const offeredIds = async () => (await resolve()).defaultMethods.map(({ id }) => id);

    beforeEach(() => {
      licensedStore(true);
    });

    /** @scenario "Cloud never offers the Auth0 broker on the sign-in screen" */
    it("offers the native social methods and the password on cloud, and no Auth0 method", async () => {
      selfHosted = false;
      issuesOwnPasswords = true;
      mountedSocial = ["google", "github"];

      const offered = await offeredIds();

      expect(offered).toEqual(["google", "github", "password"]);
      expect(offered.filter((id) => id.startsWith("auth0"))).toEqual([]);

      mountedSocial = [];

      expect(await offeredIds()).toEqual(["password"]);
    });

    /** @scenario "An organization still on legacy Auth0 SSO is routed to the broker by its domain" */
    it("still redirects a legacy SSO organization's address to the broker on cloud", async () => {
      selfHosted = false;
      issuesOwnPasswords = true;
      mountedSocial = ["google"];
      const connectionId = "org:acme";

      const decision = routeSignIn({
        identifier: routingIdentifierOf("sam@acme.com"),
        breakGlass: false,
        policy: await resolve(),
        domainConnection: {
          connectionId,
          method: { id: "auth0", kind: "federated", connectionId },
          state: "ACTIVE",
          configured: true,
          allowsJit: true,
        },
        activeConnections: [],
      });

      expect(decision).toMatchObject({
        outcome: "redirect_to_connection",
        connectionId,
        methodSet: [{ id: "auth0", kind: "federated", connectionId }],
        reasonCode: "domain_routed",
      });
    });

    /** @scenario "A deployment whose door is its named provider keeps offering it" */
    it("keeps the broker on a self-hosted install, and never on cloud", async () => {
      selfHosted = true;
      issuesOwnPasswords = true;
      mountedSocial = ["google"];

      expect(await offeredIds()).toEqual(["auth0", "google", "password"]);

      selfHosted = false;
      issuesOwnPasswords = false;

      expect(await offeredIds()).toEqual(["google"]);
    });

    /** @scenario "A deployment whose door is its named provider keeps offering it" */
    it("offers no password on cloud when it issues none of its own and no social provider is set up", async () => {
      selfHosted = false;
      issuesOwnPasswords = false;
      mountedSocial = [];

      expect(await offeredIds()).toEqual([]);
    });
  });
});
