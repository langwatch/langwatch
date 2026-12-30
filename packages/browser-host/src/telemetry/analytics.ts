/**
 * The one instrumentation host service — the browser twin of a channel
 * (ARCHITECTURE.md §10.1). A module emits named events through it and never
 * imports posthog, gtag or a tracing SDK; the shell composes the destinations.
 */

import { useOptionalUiHostServices } from "../capabilities.ts";

/**
 * One thing a reader did, as the emitting module knows it. The destination
 * name is `boundary.action.name` with the absent parts dropped, which is the
 * spelling every instrumentation destination already receives.
 */
export type UiAnalyticsEvent = {
  /**
   * What the event is about — the noun, in the module's own vocabulary.
   * Absent when the boundary is already the noun, as `viewed` and `exited`
   * are: the composed name then reads `boundary.action`.
   */
  name?: string;
  /** What happened to it: `clicked`, `submitted`, `opened`. */
  action?: string;
  /**
   * The surface the event happened on. Left absent by a module that has no
   * opinion, and filled by whatever boundary the shell mounted above it.
   */
  boundary?: string;
  /** The event's own facts. Never a secret, never a raw identifier. */
  attributes?: Readonly<Record<string, unknown>>;
};

/**
 * A person finished signing up: their first organization exists. Shared vocabulary between the
 * module that emits it and the destinations that report it as a conversion.
 * @see specs/analytics/linkedin-signup-conversion.feature
 */
export const UI_SIGN_UP_COMPLETED = { name: "sign_up", action: "completed" } as const;

/** Whether an event is the sign-up, whatever boundary the shell mounted above it. */
export function isSignUpCompleted(event: Pick<UiAnalyticsEvent, "name" | "action">): boolean {
  return event.name === UI_SIGN_UP_COMPLETED.name && event.action === UI_SIGN_UP_COMPLETED.action;
}

/**
 * A crash a screen caught and drew around. It should never happen, so it goes out as an
 * exception, not a product event; `properties` say where, never a secret or any SQL.
 */
export type UiExceptionReport = Readonly<{
  error: Error | string;
  properties?: Readonly<Record<string, unknown>>;
}>;

/** The reader every later event is attributed to, as the session knows them. */
export type UiAnalyticsReader = Readonly<{ id: string; email: string | null }>;

/** The organization every later event is grouped under. */
export type UiAnalyticsGroup = Readonly<{ id: string; name?: string }>;

/**
 * Where a module's named events go, and who they are about. Identity is the
 * shell's to set from the session; a module tracks and keeps its own
 * super-properties.
 */
export abstract class UiAnalytics {
  abstract track(event: UiAnalyticsEvent): void;
  /** Properties every later event carries, until {@link unregister}ed. */
  register(_properties: Readonly<Record<string, unknown>>): void {}
  unregister(_property: string): void {}
  /** Reports a caught crash to the destinations that track exceptions; the rest drop it. */
  captureException(_report: UiExceptionReport): void {}
  abstract identify(reader: UiAnalyticsReader): void;
  abstract group(organization: UiAnalyticsGroup): void;
  /** Forgets the reader: sign-out, or a different person signing in. */
  abstract reset(): void;
}

/**
 * Drops every event. An absent destination is not a composition fault the
 * way an absent session is: registering none has always dropped events
 * silently, and telemetry must never be what breaks a screen.
 */
class InertUiAnalytics extends UiAnalytics {
  track(): void {
    // Deliberately nothing.
  }
  identify(): void {}
  group(): void {}
  reset(): void {}
}

/** What a composition that installed no analytics destination reads as. */
export const INERT_UI_ANALYTICS: UiAnalytics = new InertUiAnalytics();

/**
 * The analytics host service above this screen. A screen mounted outside the
 * shell reads the inert one rather than crashing, the same way
 * {@link useUiDeployment} degrades.
 */
export function useUiAnalytics(): UiAnalytics {
  return useOptionalUiHostServices()?.analytics ?? INERT_UI_ANALYTICS;
}
