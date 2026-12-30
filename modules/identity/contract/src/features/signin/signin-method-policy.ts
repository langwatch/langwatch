import { namedProviderServesOnlyLegacySso } from "../../auth0-bridge.ts";
import type { SignInMethod, SignInMethodPolicy } from "./signin-routing.ts";

/**
 * The instance's method-set policy (ADR-117 §4) — the module ADR-027's
 * routing gate moved into. `NEXTAUTH_PROVIDER` becomes the self-hosted
 * default method set; a second element can be added later without ending it.
 */

/** Instance-level method policy, including ADR-027's frozen license gate. */
export interface SignInMethodPolicyResolver {
  resolvePolicy(): Promise<SignInMethodPolicy>;
}

/**
 * What the deployment answers so the policy can be resolved.
 * `resolveAuthProvider` is ADR-027's single source of truth and MUST be the
 * one that already coerces a denied or unmounted provider to `"email"`.
 */
export interface SignInMethodPolicyInputs {
  /** `"email"`, or the federated provider id this deployment mounted. */
  resolveAuthProvider: () => Promise<string>;
  /** Whether the licence carries federation. Memoized per process by its owner. */
  federationLicensed(): Promise<boolean>;
  /** Whether the passkey plugin was registered at boot. */
  offersPasskeys(): boolean;
  /** Whether a federating deployment also issues its own passwords (D09). */
  issuesOwnPasswords(): boolean;
  /** Whether this is a self-hosted deployment, which auto-redirects on its sole connection. */
  selfHosted(): boolean;
  /** The social providers offered now (mounted, out of any release flag), by rail id, in order. */
  offeredSocialMethodIds(): Promise<readonly string[]>;
  /** The mounted social providers a release flag holds back: off the rail, even when named. */
  heldBackSocialMethodIds(): Promise<readonly string[]>;
}

/** The credential form. Local by definition: this deployment authenticates. */
export const PASSWORD_METHOD: SignInMethod = {
  id: "password",
  kind: "password",
  connectionId: null,
};

/**
 * A passkey.
 */
export const PASSKEY_METHOD: SignInMethod = {
  id: "passkey",
  kind: "passkey",
  connectionId: null,
};

const federatedMethod = (id: string): SignInMethod => ({
  id,
  kind: "federated",
  connectionId: null,
});

/** The first method under each id, in order: two sources can name the same provider. */
function dedupeById(methods: readonly SignInMethod[]): SignInMethod[] {
  return methods.filter(
    (method, index) => methods.findIndex(({ id }) => id === method.id) === index,
  );
}

/** The instance's local method set — the break-glass and fallback door. */
export const LOCAL_METHOD_SET: readonly SignInMethod[] = [PASSWORD_METHOD];

/**
 * The instance's method-set policy, over one deployment's four answers. `resolvePolicy` is the port
 * the router routes on and the hook enforces from: one resolution per request, and both gate reads
 * inside it hit the same per-process memo.
 */
export class SignInMethodPolicyService implements SignInMethodPolicyResolver {
  static create(inputs: SignInMethodPolicyInputs): SignInMethodPolicyService {
    return new SignInMethodPolicyService(inputs);
  }

  private constructor(private readonly inputs: SignInMethodPolicyInputs) {}

  /**
   * Whether this deployment mounted the passkey plugin at boot. The server
   * half is registered off the same value, so the set can never name a method
   * the endpoint behind it does not have.
   */
  static deploymentOffersPasskeys(passkeysEnabled: string | undefined): boolean {
    return passkeysEnabled !== "off";
  }

  /**
   * Whether this deployment names a federated method AT ALL — a pure env read, synchronous on
   * purpose.
   * ADR-027's `isGateDependentPath` exists to avoid.
   */
  static deploymentIsFederationCapable(authProvider: string | undefined): boolean {
    return authProvider !== "email";
  }

  /**
   * The named provider a sign-in may be sent on to: none in email mode, and none while a
   * release flag holds it back, so no lookup dials a method the server refuses.
   */
  async findDialableMethods(): Promise<SignInMethod[]> {
    const federated = await this.findFederatedMethods();
    if (federated.length === 0) return [];
    const heldBack = await this.inputs.heldBackSocialMethodIds();

    return federated.filter(({ id }) => !heldBack.includes(id));
  }

  /** The federated methods this deployment names: none in email mode, else its one provider. */
  private async findFederatedMethods(): Promise<SignInMethod[]> {
    const provider = await this.inputs.resolveAuthProvider();

    return provider === "email" ? [] : [federatedMethod(provider)];
  }

  async resolvePolicy(): Promise<SignInMethodPolicy> {
    // Resolved ONCE; every branch below reads this answer. The gate evicts
    // its memo on rejection (ADR-027 Decision 6), so re-asking on the
    // failure path would hold slow database reads open exactly when the
    // database is already struggling.
    const federationLicensed = await this.inputs.federationLicensed();
    // DENY is email mode by definition (ADR-027 Decision 2), which is also what
    // `resolveAuthProvider` would conclude — skipping it here spends no second
    // gate read to reach the same answer. When the gate allows, the memo is
    // warm and the call costs nothing.
    const federated = federationLicensed ? await this.findFederatedMethods() : [];
    // Every mounted social provider follows the named one, but only once the named one resolved:
    // a provider typo lands in email mode and must not lock credential users out (ADR-027).
    const [offered, heldBack] =
      federated.length === 0
        ? [[], []]
        : await Promise.all([
            this.inputs.offeredSocialMethodIds(),
            this.inputs.heldBackSocialMethodIds(),
          ]);
    const social = offered.map(federatedMethod);
    // Cloud's Auth0 is reached only by a legacy SSO organization's domain, never from the rail.
    const brokerOnly = namedProviderServesOnlyLegacySso({
      authProvider: federated[0]?.id,
      selfHosted: this.inputs.selfHosted(),
    });
    // A named provider still held back stays off the rail; the deployment keeps federating.
    const named = brokerOnly ? [] : federated.filter(({ id }) => !heldBack.includes(id));
    const federatedMethods = dedupeById([...named, ...social]);
    // Offered alongside whatever else answers, never instead of it: somebody
    // without a passkey on THIS device must still find the way they used last
    // time. It is appended, so the order the screen renders does not move.
    const passkeys = this.inputs.offersPasskeys() ? [PASSKEY_METHOD] : [];

    // Email mode (a typo or an unmountable provider lands there too) always offers the password;
    // a federating deployment offers it behind its methods only when it issues its own (D09).
    const local =
      federated.length === 0 || this.inputs.issuesOwnPasswords() ? LOCAL_METHOD_SET : [];

    return {
      defaultMethods: [...federatedMethods, ...local, ...passkeys],
      // NOT the passkeys. Break-glass works from any machine, which a
      // credential bound to one device does not — this line has to agree
      // with `PASSKEY_METHOD`'s own definition.
      localMethods: LOCAL_METHOD_SET,
      federationLicensed,
      // Only a self-hosted deployment auto-redirects on its sole connection.
      selfHosted: this.inputs.selfHosted(),
    };
  }
}
