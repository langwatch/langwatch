import { ProviderMark } from "@langwatch/design-system/provider-mark";
import type { SignInMethod } from "@langwatch/identity-contract";
import { Fingerprint, Mail } from "lucide-react";

/** Edge of a mark on a sign-in button, in px. */
export const BRAND_MARK_SIZE = 18;

/** The mark on a method's button: the provider's own, or the neutral key when we hold none. */
export function SignInMethodIcon({ method }: { method: SignInMethod }) {
  if (method.kind === "password") return <Mail size={BRAND_MARK_SIZE} />;
  if (method.kind === "passkey") return <Fingerprint size={BRAND_MARK_SIZE} />;

  return <ProviderMark provider={method.id} size={BRAND_MARK_SIZE} />;
}
