import type { HumanCheckWidgetProps } from "@langwatch/auth-client";
import { TurnstileChallenge } from "@langwatch/design-system/turnstile-challenge";

/** The invisible Turnstile check a button takes its token from (ADR-211); nothing without a key. */
export function HumanCheckWidget({ widget }: { widget: HumanCheckWidgetProps | null }) {
  if (!widget) return null;
  return (
    <TurnstileChallenge
      key={widget.round}
      siteKey={widget.siteKey}
      appearance={widget.appearance}
      onToken={widget.onToken}
      onExpire={widget.onExpire}
    />
  );
}
