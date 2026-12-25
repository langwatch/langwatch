/**
 * Whether the person being screened signs in with Google, for the decision model's question
 * (ADR-223 v24): from the sign-up itself, or an existing account's linked sign-in methods.
 * Spec: specs/auth/sign-up-screening.feature
 */
import type {
  SignUpDecisionSubject,
  SignUpProviderFacts,
  SignUpScreeningRequest,
} from "@langwatch/organization-contract";

import type { OrganizationSignals } from "./organization-signals.service.ts";

/** How long the linked sign-in methods are waited on: the model's own limit starts after them. */
export const SIGN_UP_LINKED_ACCOUNTS_TIMEOUT_MS = 500;

/** How a screened person came in: through a provider now, or with an account they already have. */
export type SignUpSignIn = Readonly<{
  provider: SignUpScreeningRequest["provider"];
  providerFacts: SignUpProviderFacts | undefined;
  userId: string | null;
}>;

/** Where an existing account's sign-in methods are read. */
export type SignUpLinkedAccounts = Readonly<{
  listLinkedAccounts(input: { userId: string }): Promise<readonly LinkedAccount[]>;
}>;

type LinkedAccount = Readonly<{ provider: string; providerAccountId: string }>;

/** Google through Auth0 is stored as `auth0`, and only its account id says so. */
const isGoogleAccount = ({ provider, providerAccountId }: LinkedAccount): boolean =>
  provider === "google" || (provider === "auth0" && providerAccountId.startsWith("google-oauth2|"));

export class SignUpGoogleSignInService {
  static create(dependencies: {
    users: SignUpLinkedAccounts;
    signals: Pick<OrganizationSignals, "reportError">;
  }): SignUpGoogleSignInService {
    return new SignUpGoogleSignInService(dependencies);
  }

  private constructor(
    private readonly dependencies: Parameters<typeof SignUpGoogleSignInService.create>[0],
  ) {}

  /**
   * An existing account's Workspace domain is not kept, so none is named. A failed or slow read
   * is reported and reads as no Google account: it only says less in the person's favour.
   */
  async read({
    provider,
    providerFacts,
    userId,
  }: SignUpSignIn): Promise<Pick<SignUpDecisionSubject, "googleAccount">> {
    if (provider === "google") {
      return { googleAccount: { hostedDomain: providerFacts?.googleHostedDomain ?? null } };
    }
    if (!userId) return { googleAccount: null };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the linked sign-in methods took too long to read")),
        SIGN_UP_LINKED_ACCOUNTS_TIMEOUT_MS,
      );
    });
    try {
      const read = this.dependencies.users.listLinkedAccounts({ userId });
      const linked = await Promise.race([read, limit]);
      const google = linked.some(isGoogleAccount);
      return { googleAccount: google ? { hostedDomain: null } : null };
    } catch (failure) {
      this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-screening" } });
      return { googleAccount: null };
    } finally {
      clearTimeout(timer);
    }
  }
}
