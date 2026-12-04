import type { TurnstileApi } from "../components/forms/turnstile-challenge.tsx";

/** One widget a page asked the fake for. */
export type FakeTurnstileWidget = { siteKey: string; removed: boolean };

export type FakeTurnstile = {
  /** Every widget the page rendered, in order. */
  readonly widgets: FakeTurnstileWidget[];
  /** Takes the fake off the window again. */
  uninstall(): void;
};

/**
 * Stands in for Cloudflare's script on `window.turnstile`, so a test never loads it: widget
 * number n issues the token `dummy-token-n` as soon as it renders.
 */
export function installFakeTurnstile(): FakeTurnstile {
  const widgets: FakeTurnstileWidget[] = [];
  const api: TurnstileApi = {
    render: (_container, options) => {
      widgets.push({ siteKey: options.sitekey, removed: false });
      const id = String(widgets.length);
      options.callback(`dummy-token-${id}`);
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
    uninstall: () => {
      delete window.turnstile;
    },
  };
}
