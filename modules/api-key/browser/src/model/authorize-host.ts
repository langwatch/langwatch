// Handoff screen port (/authorize + /mcp/authorize). Switcher is consent control; key asked via
// port; MCP exchange is app's REST call; redirect-scheme check stays on screen.

import type {
  DocsSessionKeyAccess,
  DocsSessionKeyLifetimeMinutes,
  DocsSessionKeyMinted,
  DocsSessionMessage,
} from "@langwatch/api-key-contract";
import type { Instant } from "@langwatch/time";
import { createContext, useContext, type ReactNode } from "react";

/** The project a grant is about. */
export type AuthorizeScope = {
  readonly projectId: string | undefined;
  readonly projectName: string | undefined;
};

export type AuthorizeSessionStatus = "loading" | "authenticated" | "unauthenticated";

export type AuthorizeRouteReading = {
  readonly pathname: string;
  readonly query: Readonly<Record<string, string | undefined>>;
};

/** What our own authorize endpoint answered, in RFC 6749 §4.1.2.1 terms. */
export type McpAuthorizeAnswer = {
  readonly ok: boolean;
  /** Where to send the reader. Verified against the client registry server-side. */
  readonly redirect?: string;
  readonly error?: string;
  readonly error_description?: string;
  /** The body of a refusal that carries one of our own codes, for the registry to word. */
  readonly refusal?: unknown;
};

export type McpAuthorizeRequest = {
  readonly projectId: string;
  readonly redirect_uri: string;
  readonly state: string;
  readonly code_challenge: string;
  readonly code_challenge_method: string;
  readonly client_id: string;
};

export type AuthorizeFailureNotice = {
  /**
   * The failure itself, which the presentation registry turns into the
   * sentence a customer reads. Required, not optional: a notice with no
   * error degrades to the generic line for a failure we could have named.
   */
  readonly error: unknown;
  /** What the reader was doing, for a code the registry does not list. */
  readonly fallbackTitle: string;
  /** A sentence for a refusal the SCREEN made rather than the server. */
  readonly description?: string;
};

export type AuthorizeSuccessNotice = {
  readonly title: string;
  readonly description?: string;
};

/**
 * The window that opened the consent popup: the docs session frame on this app's own origin
 * (ADR-185, amendment of 2026-10-28). It hears only at the origin named.
 */
export type DocsOpener = {
  readonly post: (input: { message: DocsSessionMessage; targetOrigin: string }) => void;
};

/** The organization's docs playground switch, as the consent page reads it. */
export type DocsSessionAvailabilityReading = "loading" | "enabled" | "disabled";

export abstract class AuthorizeHostApi {
  abstract scope(): AuthorizeScope;

  abstract sessionStatus(): AuthorizeSessionStatus;

  abstract route(): AuthorizeRouteReading;

  /** A client transition inside this application. */
  abstract navigate(to: string): void;

  abstract replace(to: string): void;

  /**
   * Leaves for an address this application does not own — separate from
   * `navigate` because the MCP flow ends at the client's own callback. The
   * screen checks the scheme; the host navigates so features stay off `window.location`.
   */
  abstract handOffTo(url: string): void;

  /**
   * Mints a personal access token for the active project and answers it once, or
   * `undefined` when there is no active project. Called on a click, never on mount;
   * `expiresAt` is the reader's choice, `undefined` meaning no expiry.
   */
  abstract mintProjectToken(input: { expiresAt: Instant | undefined }): Promise<string | undefined>;

  /**
   * The control that chooses what is being authorized. `null` only if a
   * composition has no workspace graph to switch within — for these two
   * addresses that is a composition fault, not a state.
   */
  abstract projectSwitcher(): ReactNode;

  /** Exchanges the OAuth parameters for a redirect, or for a stated failure. */
  abstract authorizeMcpClient(request: McpAuthorizeRequest): Promise<McpAuthorizeAnswer>;

  abstract succeeded(notice: AuthorizeSuccessNotice): void;

  abstract failed(failure: AuthorizeFailureNotice): void;

  /** The documentation sites this deployment lets connect (ADR-185), as the page's config says. */
  abstract docsOrigins(): readonly string[];

  /** Whether an operator is acting as this member: no docs key is handed on then. */
  abstract actingAsAnother(): boolean;

  /** The window that opened this one, or null when the page was not opened as a popup. */
  abstract docsOpener(): DocsOpener | null;

  /** This app's own origin, the only one the consent answer is posted to. */
  abstract appOrigin(): string;

  /** Mints the docs session key for the chosen project, access and lifetime; on Allow only. */
  abstract mintDocsSessionKey(input: {
    projectId: string;
    docsOrigin: string;
    access: DocsSessionKeyAccess;
    lifetimeMinutes: DocsSessionKeyLifetimeMinutes;
  }): Promise<DocsSessionKeyMinted>;

  /** Whether the chosen project's organization lets the docs connect, while it is being read. */
  abstract docsSessionAvailability(): DocsSessionAvailabilityReading;

  /** Closes the consent popup once its answer is posted. */
  abstract closeWindow(): void;

  /** Writes to the clipboard and says the right thing either way. */
  abstract copyToClipboard(input: {
    text: string;
    succeeded: AuthorizeSuccessNotice;
  }): Promise<boolean>;
}

const AuthorizeHostContext = createContext<AuthorizeHostApi | undefined>(void 0);

/** Publishes the host to the two handoff screens. */
export const AuthorizeHostProvider = AuthorizeHostContext.Provider;

/**
 * The host these screens are mounted in. Missing means a screen rendered
 * outside the frontend feature that owns it — a composition fault;
 * degrading around it would mean granting access without naming what is granted.
 */
export function useAuthorizeHost(): AuthorizeHostApi {
  const host = useContext(AuthorizeHostContext);
  if (!host) {
    throw new Error(
      "No authorize host is mounted above this screen; render it inside the authorize frontend feature.",
    );
  }
  return host;
}
