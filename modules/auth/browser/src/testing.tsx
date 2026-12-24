/** Test harness for auth screens; encapsulates host composition. Not published. */

import type {
  AuthFailureNotice,
  AuthPublicEnvironment,
  AuthRouteReading,
} from "@langwatch/auth-contract";
import type { ReactElement, ReactNode } from "react";

import { AuthHostApi, AuthHostProvider } from "./model/auth-host.ts";

/** The deployment a test runs against unless it says otherwise. */
export const TEST_PUBLIC_ENVIRONMENT: AuthPublicEnvironment = {
  BASE_HOST: "http://localhost:5560",
  DEMO_PROJECT_SLUG: undefined,
  NODE_ENV: "test",
  PASSKEYS_ENABLED: false,
  HAS_EMAIL_PROVIDER_KEY: true,
  IS_SAAS: false,
  GATEWAY_BASE_URL: "http://localhost:5563",
  POSTHOG_KEY: undefined,
  POSTHOG_HOST: undefined,
  RUM_ENABLED: false,
  RUM_SAMPLE_RATIO: 0,
  HAS_LANGWATCH_NLP_SERVICE: false,
  HAS_LANGEVALS_ENDPOINT: false,
  STRIPE_LICENSE_PAYMENT_LINK_URL: undefined,
  NEXTAUTH_PROVIDER: undefined,
  SIGN_UP_MODE: "open",
  EMAIL_PASSWORD_ENABLED: true,
  TURNSTILE_SITE_KEY: undefined,
};

export type TestAuthHostOptions = {
  publicEnvironment?: Partial<AuthPublicEnvironment>;
  route?: Partial<AuthRouteReading>;
  /** Records the refusals a screen reported, for a suite that asserts on them. */
  failed?: (failure: AuthFailureNotice) => void;
};

/** A host that answers from values a test wrote, and nothing else. */
export class TestAuthHost extends AuthHostApi {
  static create(options: TestAuthHostOptions = {}): TestAuthHost {
    return new TestAuthHost(
      { ...TEST_PUBLIC_ENVIRONMENT, ...options.publicEnvironment },
      { pathname: "/auth/signin", params: {}, query: {}, ...options.route },
      options.failed,
    );
  }

  private constructor(
    private readonly environment: AuthPublicEnvironment,
    private readonly reading: AuthRouteReading,
    private readonly onFailed: ((failure: AuthFailureNotice) => void) | undefined,
  ) {
    super();
  }

  publicEnvironment(): AuthPublicEnvironment {
    return this.environment;
  }

  route(): AuthRouteReading {
    return this.reading;
  }

  failed(failure: AuthFailureNotice): void {
    this.onFailed?.(failure);
  }
}

/** Mounts a fragment inside a host built from the address a test names. */
export function WithTestAuthHost({
  children,
  ...options
}: TestAuthHostOptions & { children: ReactNode }): ReactElement {
  return <AuthHostProvider value={TestAuthHost.create(options)}>{children}</AuthHostProvider>;
}
