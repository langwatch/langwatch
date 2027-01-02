/**
 * Grant an MCP client access to a project. Redirect allowlist is unchanged
 * (security-critical second lock); wire and frame changed per port architecture.
 */

import { BrandedCard, BrandedCardPage } from "@langwatch/design-system/branded-card";
import { Badge, Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";

import {
  useAuthorizeHost,
  type AuthorizeRouteReading,
  type McpAuthorizeAnswer,
} from "../../model/authorize-host.ts";
import { isAllowedRedirectScheme } from "../../model/redirect-schemes.ts";

type OAuthParams = {
  response_type: string;
  client_id: string;
  redirect_uri: string;
  state: string;
  code_challenge: string;
  code_challenge_method: string;
  scope: string;
};

/** What each scope lets the application do, in words a customer reads. */
const SCOPE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "mcp:tools": "Use your project's tools and data",
};

type AllowOutcome =
  | { kind: "handOff"; url: string }
  | { kind: "refuse"; message: string }
  | { kind: "refused"; refusal: unknown };

function oauthParamsFrom(query: AuthorizeRouteReading["query"]): OAuthParams {
  return {
    response_type: query.response_type ?? "",
    client_id: query.client_id ?? "",
    redirect_uri: query.redirect_uri ?? "",
    state: query.state ?? "",
    code_challenge: query.code_challenge ?? "",
    code_challenge_method: query.code_challenge_method ?? "",
    scope: query.scope ?? "",
  };
}

function signInPathFor(oauthParams: OAuthParams): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(oauthParams)) {
    if (value) params.set(key, value);
  }
  const callbackUrl = `/mcp/authorize?${params.toString()}`;
  return `/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`;
}

/** A redirect is the server's answer; the scheme check is the second lock (see file header). */
function allowOutcomeOf(answer: McpAuthorizeAnswer): AllowOutcome {
  if (answer.redirect) {
    return isAllowedRedirectScheme(answer.redirect)
      ? { kind: "handOff", url: answer.redirect }
      : { kind: "refuse", message: "The application asked to return to an unusable address" };
  }
  if (answer.refusal !== undefined) return { kind: "refused", refusal: answer.refusal };
  // RFC 6749 §4.1.2.1 fields: customer copy written where produced, no code to look up.
  if (!answer.ok) {
    return { kind: "refuse", message: answer.error_description ?? answer.error ?? "Unknown error" };
  }
  return { kind: "refuse", message: "No redirect URL received from server" };
}

function denialRedirectFor(oauthParams: OAuthParams): string | undefined {
  const target = oauthParams.redirect_uri;
  if (!target || !isAllowedRedirectScheme(target)) return undefined;
  const url = new URL(target);
  url.searchParams.set("error", "access_denied");
  if (oauthParams.state) url.searchParams.set("state", oauthParams.state);
  return url.toString();
}

export default function McpAuthorize() {
  const host = useAuthorizeHost();
  const status = host.sessionStatus();
  const reading = host.route();
  const { projectId } = host.scope();
  const [isSubmitting, setIsSubmitting] = useState(false);

  // The OAuth parameters ride the query string; the platform page read them the
  // same way after `getServerSideProps` went away.
  const oauthParams = oauthParamsFrom(reading.query);

  // Sign in first, carrying the whole consent request through, so the reader
  // lands back on the grant they were asked for rather than on a home page.
  useEffect(() => {
    if (status !== "unauthenticated") return;
    host.replace(signInPathFor(oauthParams));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  if (status !== "authenticated") return null;

  /**
   * The `error` is `undefined` here: RFC 6749 §4.1.2.1 fields and this screen's own refusals
   * have no code to look up, so `description` is the whole message. A refusal with one of our
   * codes goes through `showRefusal`.
   */
  const showError = (message: string) => {
    host.failed({
      error: void 0,
      fallbackTitle: "Authorization failed",
      description: message,
    });
    setIsSubmitting(false);
  };

  const showRefusal = (refusal: unknown) => {
    host.failed({ error: refusal, fallbackTitle: "Authorization failed" });
    setIsSubmitting(false);
  };

  const handleAllow = async () => {
    if (!projectId) return;
    setIsSubmitting(true);

    try {
      const answer = await host.authorizeMcpClient({
        projectId,
        redirect_uri: oauthParams.redirect_uri,
        state: oauthParams.state,
        code_challenge: oauthParams.code_challenge,
        code_challenge_method: oauthParams.code_challenge_method,
        client_id: oauthParams.client_id,
      });

      // A failure the server could attribute to this client comes back with a
      // redirect that carries the OAuth error, so the waiting application is
      // told what went wrong instead of hanging on a popup. Failures it could
      // not attribute have no safe destination and are shown here.
      const outcome = allowOutcomeOf(answer);
      if (outcome.kind === "handOff") host.handOffTo(outcome.url);
      else if (outcome.kind === "refused") showRefusal(outcome.refusal);
      else showError(outcome.message);
    } catch (err) {
      showError(err instanceof Error ? err.message : "Network error");
    }
  };

  const handleDeny = () => {
    const url = denialRedirectFor(oauthParams);
    if (url) host.handOffTo(url);
    else host.navigate("/");
  };

  const scopes = (oauthParams.scope || "mcp:tools").split(/\s+/).filter(Boolean);
  const appName = reading.query.client_name?.trim() || "This application";

  return (
    <BrandedCardPage>
      <BrandedCard
        title="Authorize MCP Connection"
        intro={`${appName} is asking to use your LangWatch project. Allow it?`}
      >
        <HStack width="full" justify="space-between">
          <Text textStyle="body" color="fg.muted">
            Project
          </Text>
          {host.projectSwitcher()}
        </HStack>
        <VStack align="stretch" gap={2} data-testid="mcp-authorize-scopes">
          <Text fontSize="xs" fontWeight="semibold" color="fg.muted" textTransform="uppercase">
            Access requested
          </Text>
          {scopes.map((scope) => (
            <HStack key={scope} gap={2} align="start">
              <Check size={14} aria-hidden="true" />
              <Text fontSize="sm">{SCOPE_DESCRIPTIONS[scope] ?? scope}</Text>
              <Badge size="sm" variant="subtle">
                {scope}
              </Badge>
            </HStack>
          ))}
        </VStack>
        <Button onClick={handleAllow} disabled={!projectId || isSubmitting} loading={isSubmitting}>
          Allow
        </Button>
        <Button variant="outline" onClick={handleDeny}>
          Deny
        </Button>
      </BrandedCard>
    </BrandedCardPage>
  );
}
