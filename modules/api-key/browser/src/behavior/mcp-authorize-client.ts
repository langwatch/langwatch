/**
 * `POST /api/mcp/authorize` — the hosted-mcp module's own door. The request
 * shape already matches the posted fields one for one, so this is the wire
 * verbatim rather than a translation.
 */

import { readHandledError } from "@langwatch/handled-error/read-handled-error";

import type { McpAuthorizeAnswer, McpAuthorizeRequest } from "../model/authorize-host.ts";

type ApprovedBody = { redirect: string };
/** The RFC 6749 fields, or the root error body with one of our own codes. */
type RefusedBody = { error: string; error_description?: string; code?: string };

export async function authorizeMcpClient(
  request: McpAuthorizeRequest,
): Promise<McpAuthorizeAnswer> {
  let response: Response;
  try {
    response = await fetch("/api/mcp/authorize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(request),
    });
  } catch (error) {
    return {
      ok: false,
      error: "network_error",
      error_description: error instanceof Error ? error.message : "network error",
    };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as Partial<RefusedBody>;
    return {
      ok: false,
      error: body.error ?? "request_failed",
      error_description: body.error_description,
      // An OAuth body names its reason in `error`, whatever code comes with it.
      ...(body.code && readHandledError(body)?.code === body.code ? { refusal: body } : {}),
    };
  }
  const body = (await response.json()) as ApprovedBody;
  return { ok: true, redirect: body.redirect };
}
