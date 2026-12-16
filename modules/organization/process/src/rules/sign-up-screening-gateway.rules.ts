/**
 * Where the sign-up screening reaches our own AI gateway, and which key a door is asked on
 * (ADR-223, the gateway revision). Spec: specs/auth/sign-up-screening.feature
 */
import { gatewayAddressOf } from "@langwatch/config";
import type { SignUpDoor } from "@langwatch/organization-contract";

/** The two things screened, each on a gateway key of its own. */
export type SignUpScreeningSubject = "sign_ups" | "companies";

export function signUpScreeningSubjectOf({ door }: { door: SignUpDoor }): SignUpScreeningSubject {
  return door === "company" ? "companies" : "sign_ups";
}

/** The control plane's own address for the gateway first, as model-provider and Langy pick it. */
export function signUpScreeningGatewayUrlOf({
  internalUrl,
  publicUrl,
  legacyUrl,
  isSaas,
}: {
  internalUrl?: string | undefined;
  publicUrl?: string | undefined;
  legacyUrl?: string | undefined;
  isSaas: boolean;
}): string {
  return internalUrl || gatewayAddressOf({ publicUrl, legacyUrl, isSaas });
}

/** A gateway origin joined to one of its /v1 routes, whether it was written with /v1 or not. */
export function signUpScreeningGatewayRouteOf({
  baseUrl,
  route,
}: {
  baseUrl: string;
  route: "/systemone" | "/models";
}): string {
  const origin = baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
  return `${origin}/v1${route}`;
}
