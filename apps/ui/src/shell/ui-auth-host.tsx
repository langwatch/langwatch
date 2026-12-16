/**
 * The shell's answer to auth's host port: the deployment's public shape, its
 * own address, and somewhere to report a failure, over auth's loaded host
 * service. Auth may reach none of these for itself.
 */

import type {
  AuthFailureNotice,
  AuthPublicEnvironment,
  AuthRouteReading,
} from "@langwatch/auth-contract";
import { useOptionalUiHostServices } from "@langwatch/browser-host/capabilities";
import { UiRouteOutlet } from "@langwatch/browser/route-objects";
import { useMemo, type ComponentType } from "react";
import { useLocation, useParams, useSearchParams } from "react-router";

import type { UiFeatureConfig } from "../ui-feature-config";
import type { UiRootHostServices } from "./ui-root-host-services";

/** Auth restates the public shape to break a cycle, so the projection lives here. */
function authPublicEnvironment(config: UiFeatureConfig): AuthPublicEnvironment {
  return {
    BASE_HOST: config.auth.publicUrl ?? config.process.appBaseUrl ?? window.location.origin,
    DEMO_PROJECT_SLUG: config.authz.demoProjectSlug,
    NODE_ENV: config.process.mode,
    PASSKEYS_ENABLED: config.auth.passkeysEnabled,
    HAS_EMAIL_PROVIDER_KEY: config.notification.hasEmailProvider,
    IS_SAAS: config.process.deployment === "saas",
    GATEWAY_BASE_URL: config.gateway.gatewayBaseUrl,
    POSTHOG_KEY: config.ops.posthog?.key,
    POSTHOG_HOST: config.ops.posthog?.host,
    RUM_ENABLED: config.ops.browserTracing,
    RUM_SAMPLE_RATIO: config.ops.sampleRatio,
    HAS_LANGWATCH_NLP_SERVICE: config.process.nlp,
    HAS_LANGEVALS_ENDPOINT: config.evaluator.hasLangevals,
    STRIPE_LICENSE_PAYMENT_LINK_URL: config.billing.licensePaymentUrl,
    NEXTAUTH_PROVIDER: config.auth.authProvider,
    SIGN_UP_MODE: config.auth.signUpMode,
    EMAIL_PASSWORD_ENABLED: config.auth.emailPasswordEnabled,
    TURNSTILE_SITE_KEY: config.auth.turnstileSiteKey,
  };
}

/** The auth layout: auth's host port answered from the shell's own readings. */
export function uiAuthHost({
  auth,
  config,
}: {
  auth: UiRootHostServices["authHost"];
  config: UiFeatureConfig;
}): ComponentType {
  class ShellAuthHost extends auth.AuthHostApi {
    constructor(
      private readonly config: UiFeatureConfig,
      private readonly reading: AuthRouteReading,
      private readonly report: (failure: AuthFailureNotice) => void,
    ) {
      super();
    }

    publicEnvironment(): AuthPublicEnvironment {
      return authPublicEnvironment(this.config);
    }

    route(): AuthRouteReading {
      return this.reading;
    }

    failed(failure: AuthFailureNotice): void {
      this.report(failure);
    }
  }

  return function UiAuthHost() {
    const hostServices = useOptionalUiHostServices();
    const location = useLocation();
    const params = useParams();
    const [search] = useSearchParams();

    const host = useMemo(() => {
      const reading: AuthRouteReading = {
        pathname: location.pathname,
        params,
        query: Object.fromEntries(search.entries()),
      };
      return new ShellAuthHost(config, reading, (failure) =>
        hostServices?.feedback?.failed(failure),
      );
    }, [location.pathname, params, search, hostServices]);

    return (
      <auth.AuthHostProvider value={host}>
        <UiRouteOutlet />
      </auth.AuthHostProvider>
    );
  };
}
