/**
 * Cloudflare's Turnstile widget: the page hands it a site key and takes back each token it
 * issues. Cloudflare's script loads once per page, on the first challenge that renders.
 */
import { Box } from "@chakra-ui/react";
import { useEffect, useEffectEvent, useRef } from "react";

import { useColorMode } from "../../color-mode/index.tsx";

/** Cloudflare asks that the script is loaded from exactly this address, never a copy. */
const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** The options this component hands Cloudflare's `turnstile.render`. */
export interface TurnstileRenderOptions {
  sitekey: string;
  callback: (token: string) => void;
  "expired-callback": () => void;
  "error-callback": () => void;
  theme: "auto" | "light" | "dark";
  /** Unset is Cloudflare's own default, `always`. */
  appearance?: TurnstileAppearance;
}

/** `interaction-only` stays hidden unless Cloudflare needs the person to interact. */
export type TurnstileAppearance = "always" | "interaction-only";

/** The slice of Cloudflare's `window.turnstile` this component drives. */
export interface TurnstileApi {
  render(container: HTMLElement, options: TurnstileRenderOptions): string | null | undefined;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_URL;
    script.async = true;
    script.addEventListener("load", () => {
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error("Cloudflare's Turnstile script loaded without its API"));
    });
    script.addEventListener("error", () => {
      // Forgotten, so the next challenge that renders asks for the script again.
      loading = null;
      script.remove();
      reject(new Error("Cloudflare's Turnstile script did not load"));
    });
    document.head.append(script);
  });
  return loading;
}

export interface TurnstileChallengeProps {
  /** The deployment's public Turnstile site key. */
  siteKey: string;
  /** Each token the challenge issues; a token is good for one request. */
  onToken: (token: string) => void;
  /** The token lapsed or the challenge failed: whatever token was held is no longer good. */
  onExpire: () => void;
  /** Whether the widget always shows, or only when Cloudflare asks for an interaction. */
  appearance?: TurnstileAppearance;
}

/**
 * One Turnstile widget. To start a fresh challenge after a token was spent, remount it with a
 * new `key`: a token is single use, and the widget never issues a second one for the same solve.
 */
export function TurnstileChallenge({
  siteKey,
  onToken,
  onExpire,
  appearance,
}: TurnstileChallengeProps) {
  const container = useRef<HTMLDivElement>(null);
  const { colorMode } = useColorMode();
  const issued = useEffectEvent((token: string) => onToken(token));
  const lapsed = useEffectEvent(() => onExpire());
  const theme = useEffectEvent((): TurnstileRenderOptions["theme"] => colorMode);

  useEffect(() => {
    let widgetId: string | null = null;
    let unmounted = false;
    loadTurnstile()
      .then((turnstile) => {
        if (unmounted || !container.current) return;
        widgetId =
          turnstile.render(container.current, {
            sitekey: siteKey,
            callback: (token) => issued(token),
            "expired-callback": () => lapsed(),
            "error-callback": () => lapsed(),
            theme: theme(),
            ...(appearance ? { appearance } : {}),
          }) ?? null;
      })
      .catch(() => lapsed());
    return () => {
      unmounted = true;
      if (widgetId !== null) window.turnstile?.remove(widgetId);
    };
  }, [siteKey, appearance]);

  // Turnstile's normal widget is 65px tall; reserving it keeps the form from jumping. A widget
  // that mostly stays hidden reserves nothing, so it leaves no gap on the card.
  const reserved = appearance === "interaction-only" ? undefined : "65px";
  return <Box ref={container} minHeight={reserved} data-testid="turnstile-challenge" />;
}
