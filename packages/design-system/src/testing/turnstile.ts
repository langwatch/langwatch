import type {
  TurnstileApi,
  TurnstileAppearance,
  TurnstileRenderOptions,
} from "../components/forms/turnstile-challenge.tsx";

/** One widget a page asked the fake for; `appearance` only where the page asked for one. */
export type FakeTurnstileWidget = {
  siteKey: string;
  removed: boolean;
  appearance?: TurnstileAppearance;
};

export type FakeTurnstile = {
  /** Every widget the page rendered, in order. */
  readonly widgets: FakeTurnstileWidget[];
  /** With `issue: "on-demand"`, has every widget still waiting issue its token now. */
  issuePending(): void;
  /** Takes the fake off the window again. */
  uninstall(): void;
};

/**
 * Stands in for Cloudflare's script on `window.turnstile`, so a test never loads it: widget
 * number n issues the token `dummy-token-n` as soon as it renders, or, with `issue: "on-demand"`,
 * when the test calls `issuePending`.
 */
export function installFakeTurnstile({
  issue = "at-once",
}: { issue?: "at-once" | "on-demand" } = {}): FakeTurnstile {
  const widgets: FakeTurnstileWidget[] = [];
  const pending: (() => void)[] = [];
  const api: TurnstileApi = {
    render: (_container, options: TurnstileRenderOptions) => {
      widgets.push({
        siteKey: options.sitekey,
        removed: false,
        ...(options.appearance ? { appearance: options.appearance } : {}),
      });
      const id = String(widgets.length);
      const issueToken = () => {
        if (!widgets[Number(id) - 1]?.removed) options.callback(`dummy-token-${id}`);
      };
      if (issue === "at-once") issueToken();
      else pending.push(issueToken);
      return id;
    },
    remove: (widgetId) => {
      const widget = widgets[Number(widgetId) - 1];
      if (widget) widget.removed = true;
    },
  };
  window.turnstile = api;
  return {
    widgets,
    issuePending: () => {
      for (const issueToken of pending.splice(0)) issueToken();
    },
    uninstall: () => {
      delete window.turnstile;
    },
  };
}
