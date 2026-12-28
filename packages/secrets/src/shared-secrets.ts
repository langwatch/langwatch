/**
 * Secrets more than one owner holds: one handle each, claimed by instance, so a
 * double claim passes only for this very handle (ARCHITECTURE.md §6, layer 3).
 */
import { Secret, type Into } from "./secret.ts";

/** The browser-session key: auth builds sessions from it, automation signs unsubscribe links. */
export const sessionSecret = Secret.load("NEXTAUTH_SECRET", { optional: true });

/** The stored-credential key: stores seal with it, scim peppers directory token digests with it. */
export const credentialsSecret = Secret.load("CREDENTIALS_SECRET", { optional: true });

/**
 * The dedicated key pepper, ahead of CREDENTIALS_SECRET: api-key hashes keys with it, analytics
 * derives its query-hash key from it.
 */
export const apiKeyPepper = Secret.load("API_KEY_PEPPER", { optional: true });

/**
 * Builds from the key pepper: the first of API_KEY_PEPPER, CREDENTIALS_SECRET and NEXTAUTH_SECRET
 * that is set and not empty, or undefined when none is. api-key hashes keys under it and analytics
 * derives its query-hash key from it; each owner says itself what none means for it.
 */
export function intoKeyPepper<Out>(
  // Only `into`, so this file stays clear of the resolver: ADR-130's type-seam ceiling counts it.
  secrets: { into: Into },
  build: (pepper: string | undefined, fromApiKeyPepper: boolean) => Out | Promise<Out>,
): Promise<Out> {
  return secrets.into(apiKeyPepper, (primary) =>
    secrets.into(credentialsSecret, (credentials) =>
      secrets.into(sessionSecret, (session) =>
        build(
          [primary, credentials, session].find((value) => value !== void 0 && value !== ""),
          primary !== void 0 && primary !== "",
        ),
      ),
    ),
  );
}

/**
 * The value CREDENTIALS_SECRET held before a rotation. It only reads: stores open old values
 * with it, api-key, scim and slack match old hashes with it, and nothing is written under it.
 */
export const credentialsSecretPrevious = Secret.load("CREDENTIALS_SECRET_PREVIOUS", {
  optional: true,
});

/** Signs calls to the gateway's internal surface: gateway checks, governance's OTTL signs. */
export const gatewayInternalSecret = Secret.load("LW_GATEWAY_INTERNAL_SECRET", { optional: true });

/** The hash pepper: gateway peppers virtual keys with it, governance its ingestion secrets. */
export const virtualKeyPepper = Secret.load("LW_VIRTUAL_KEY_PEPPER", { optional: true });

/** The engine hop's shared credential: the process and every module calling the engine. */
export const nlpInternalSecret = Secret.load("LANGWATCH_NLP_INTERNAL_SECRET", { optional: true });

/**
 * The telemetry exporter's collector headers: the process's exporter sends with
 * them, rum falls back to them while `OTEL_EXPORTER_OTLP_*` is deprecated for it.
 */
export const telemetryExporterHeaders = Secret.load("OTEL_EXPORTER_OTLP_HEADERS", {
  optional: true,
});

/**
 * The platform's own OpenAI key: model-provider dispatches on it, evaluation
 * reads it, sample-agents' demo bot spends it, the judge router falls back to it.
 */
export const openAiApiKey = Secret.load("OPENAI_API_KEY", { optional: true });

/** The platform's Anthropic key: model-provider dispatches on it, the judge router falls back. */
export const anthropicApiKey = Secret.load("ANTHROPIC_API_KEY", { optional: true });

/** The platform's Gemini key: model-provider dispatches on it, the judge router falls back. */
export const geminiApiKey = Secret.load("GEMINI_API_KEY", { optional: true });

/**
 * LangWatch's own sign-ups Slack webhook, never a customer's: organization,
 * auth and identity announce there; billing falls back to it.
 */
export const internalSlackSignupsWebhook = Secret.load("SLACK_CHANNEL_SIGNUPS", { optional: true });

/**
 * LangWatch's own internal Slack bot token, never a customer's: the one bot
 * that posts and edits internal notices, ops' bug-report alert among them.
 */
export const internalSlackBotToken = Secret.load("SLACK_BUG_REPORTS_BOT_TOKEN", { optional: true });

/** Each sign-in provider's client secret: auth mounts them, sso reports whether one mounted. */
export const signInProviderSecrets = {
  googleClientSecret: Secret.load("GOOGLE_CLIENT_SECRET", { optional: true }),
  githubClientSecret: Secret.load("GITHUB_CLIENT_SECRET", { optional: true }),
  gitlabClientSecret: Secret.load("GITLAB_CLIENT_SECRET", { optional: true }),
  azureAdClientSecret: Secret.load("AZURE_AD_CLIENT_SECRET", { optional: true }),
  claudeClientSecret: Secret.load("CLAUDE_CLIENT_SECRET", { optional: true }),
  auth0ClientSecret: Secret.load("AUTH0_CLIENT_SECRET", { optional: true }),
  oktaClientSecret: Secret.load("OKTA_CLIENT_SECRET", { optional: true }),
  cognitoClientSecret: Secret.load("COGNITO_CLIENT_SECRET", { optional: true }),
  oneLoginClientSecret: Secret.load("ONELOGIN_CLIENT_SECRET", { optional: true }),
  oidcClientSecret: Secret.load("OIDC_CLIENT_SECRET", { optional: true }),
} as const;
