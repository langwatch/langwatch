import { useCallback, useEffect, useState } from "react";

export const viewIds = ["records", "deliveries", "faults", "slack", "setup"] as const;
export type ViewId = (typeof viewIds)[number];

/** The open view; on Slack also the channel (or webhook path) and an open thread's ts. */
export type OutboundRoute = Readonly<{ view: ViewId; channel: string; thread: string }>;

const isViewId = (value: string): value is ViewId => viewIds.some((id) => id === value);

/** Reads `#/records`, `#/slack/C0SIGNUPS` or `#/slack/C0SIGNUPS/<thread ts>`. */
export const routeFromHash = ({ hash }: { hash: string }): OutboundRoute => {
  const [view = "", channel = "", thread = ""] = hash
    .replace(/^#\/?/u, "")
    .split("/")
    .map((part) => decodeURIComponent(part));
  if (!isViewId(view)) return { view: "records", channel: "", thread: "" };
  return view === "slack" ? { view, channel, thread } : { view, channel: "", thread: "" };
};

export const hashOf = ({ view, channel, thread }: OutboundRoute) =>
  `#/${[view, channel, thread]
    .filter((part) => part !== "")
    .map((part) => encodeURIComponent(part))
    .join("/")}`;

/** The route, kept in location.hash so a channel or thread can be linked to and screenshot. */
export const useRoute = () => {
  const [route, setRoute] = useState(() => routeFromHash({ hash: window.location.hash }));
  useEffect(() => {
    const onChange = () => setRoute(routeFromHash({ hash: window.location.hash }));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  const go = useCallback((next: OutboundRoute) => {
    window.location.hash = hashOf(next);
    setRoute(next);
  }, []);
  return { route, go };
};
