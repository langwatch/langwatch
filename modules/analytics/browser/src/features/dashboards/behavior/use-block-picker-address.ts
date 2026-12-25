/**
 * "Add a widget" is URL-routed: it is open while the address carries `addBlock=open`, so it
 * survives a reload and the back button closes it. The key keeps its name so saved links work.
 */

import { useAnalyticsHost } from "../../../model/analytics-host.ts";

export const WIDGET_PICKER_QUERY_KEY = "addBlock";
const OPEN = "open";

/** A board's address with "Add a widget" open on arrival. */
export function withBlockPickerOpen(path: string): string {
  return `${path}?${WIDGET_PICKER_QUERY_KEY}=${OPEN}`;
}

export function useBlockPickerAddress() {
  const host = useAnalyticsHost();
  const query = host.route().query;
  return {
    isOpen: query[WIDGET_PICKER_QUERY_KEY] === OPEN,
    open: () => host.setQuery({ ...host.addressNow().query, [WIDGET_PICKER_QUERY_KEY]: OPEN }),
    close: () => host.setQuery({ ...host.addressNow().query, [WIDGET_PICKER_QUERY_KEY]: void 0 }),
  };
}
