/**
 * The instrumentation destinations this application composes, behind the one
 * `UiAnalytics` host service (ARCHITECTURE.md §10.1). Every destination name and
 * payload below is what react-contextual-analytics sent before it was evicted.
 */

import { isSpanContextValid, trace } from "@opentelemetry/api";
import type { PostHog } from "posthog-js";

import {
  isSignUpCompleted,
  UiAnalytics,
  type UiAnalyticsEvent,
  type UiAnalyticsGroup,
  type UiAnalyticsReader,
  type UiExceptionReport,
} from "./analytics.ts";
import { redactCrashError } from "./crash-redaction.ts";
import { reportLinkedInSignUp, resumeLinkedInSignUp } from "./linkedin-insight.ts";

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

/** The envelope version every destination has received since 2025-05-29. */
const EVENT_VERSION = "2025-05-29";

type InstrumentedEvent = {
  version: typeof EVENT_VERSION;
  action?: string;
  name?: string;
  boundary?: string;
  attributes: Record<string, unknown>;
  context: {
    href: string;
    windowWidth: number;
    windowHeight: number;
    userAgent: string;
  };
};

type AnalyticsDestination = {
  id: string;
  send: (event: InstrumentedEvent) => void;
  /** Only a destination that keeps people apart implements these. */
  identify?: (reader: UiAnalyticsReader) => void;
  group?: (organization: UiAnalyticsGroup) => void;
  reset?: () => void;
  register?: (properties: Readonly<Record<string, unknown>>) => void;
  unregister?: (property: string) => void;
  captureException?: (report: UiExceptionReport) => void;
};

const CONSOLE_DESTINATION: AnalyticsDestination = {
  id: "console",
  send: (event) => console.dir(event, { depth: null }),
};

const GOOGLE_DESTINATION: AnalyticsDestination = {
  id: "google",
  send: (event) => {
    const name = [event.boundary, event.name, event.action].filter(Boolean).join(" ");
    // The shape the previous vendor tested for, kept byte-for-byte: GTM's
    // `gtag` is a function, so this warns rather than sending, and repairing
    // it would start a Google Analytics event stream that never existed.
    const gtag: unknown = window.gtag;
    if (typeof gtag === "object" && gtag !== null && "event" in gtag) {
      const send = gtag.event;
      if (typeof send === "function") {
        send(name, event);
        return;
      }
    }
    console.warn("gtag is not available");
  },
};

/** LinkedIn hears one thing, the sign-up, as an ad conversion; every other event stays here. */
const LINKEDIN_DESTINATION: AnalyticsDestination = {
  id: "linkedin",
  send: (event) => {
    if (isSignUpCompleted(event)) reportLinkedInSignUp();
  },
};

function postHogDestination(client: PostHog): AnalyticsDestination {
  return {
    id: "posthog",
    send: (event) => {
      if (typeof window === "undefined" || !client.capture) return;

      const name = [event.boundary, event.action, event.name].filter(Boolean).join(".");

      client.capture(name, {
        ...event.attributes,
        boundary: event.boundary,
        context: event.context,
      });
    },
    identify: (reader) => client.identify(reader.id, { email: reader.email ?? undefined }),
    group: (organization) =>
      client.group(
        "organization",
        organization.id,
        organization.name ? { name: organization.name } : {},
      ),
    reset: () => client.reset(),
    register: (properties) => client.register({ ...properties }),
    unregister: (property) => client.unregister(property),
    captureException: ({ error, properties }) => {
      // Trace ids last, so a colliding property cannot rewrite where the crash happened.
      client.captureException(redactCrashError(error), { ...properties, ...activeTraceContext() });
    },
  };
}

/**
 * The span active where the crash was caught, so a PostHog exception can be followed back to
 * its trace, and from there into Tempo.
 */
function activeTraceContext(): { trace_id: string; span_id: string } | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (!spanContext || !isSpanContextValid(spanContext)) return void 0;
  return { trace_id: spanContext.traceId, span_id: spanContext.spanId };
}

class BrowserUiAnalytics extends UiAnalytics {
  private constructor(private readonly destinations: readonly AnalyticsDestination[]) {
    super();
  }

  static create(destinations: readonly AnalyticsDestination[]): UiAnalytics {
    return new BrowserUiAnalytics(destinations);
  }

  track(event: UiAnalyticsEvent): void {
    if (typeof window === "undefined") return;

    const instrumented: InstrumentedEvent = {
      version: EVENT_VERSION,
      boundary: event.boundary,
      action: event.action,
      name: event.name,
      attributes: { ...event.attributes },
      context: {
        href: window.location.href,
        windowWidth: window.innerWidth,
        windowHeight: window.innerHeight,
        userAgent: window.navigator.userAgent,
      },
    };

    for (const destination of this.destinations) {
      try {
        destination.send(instrumented);
      } catch {
        console.error(`analytic provider ${destination.id} failed`, instrumented);
      }
    }
  }

  identify(reader: UiAnalyticsReader): void {
    this.#each("identify", (destination) => destination.identify?.(reader));
  }

  group(organization: UiAnalyticsGroup): void {
    this.#each("group", (destination) => destination.group?.(organization));
  }

  reset(): void {
    this.#each("reset", (destination) => destination.reset?.());
  }

  override register(properties: Readonly<Record<string, unknown>>): void {
    this.#each("register", (destination) => destination.register?.(properties));
  }

  override unregister(property: string): void {
    this.#each("unregister", (destination) => destination.unregister?.(property));
  }

  override captureException(report: UiExceptionReport): void {
    this.#each("captureException", (destination) => destination.captureException?.(report));
  }

  #each(what: string, call: (destination: AnalyticsDestination) => void): void {
    if (typeof window === "undefined") return;
    for (const destination of this.destinations) {
      try {
        call(destination);
      } catch {
        console.error(`analytic provider ${destination.id} failed to ${what}`);
      }
    }
  }
}

type CreateBrowserUiAnalyticsParams = {
  isSaaS: boolean;
  posthogClient: PostHog | undefined;
  isGtagReady: boolean;
  /**
   * Whether this build is a development build — supplied by the composing
   * application, since browser UI never reads the process environment.
   */
  isDevelopment: boolean;
};

export function createBrowserUiAnalytics({
  isSaaS,
  posthogClient,
  isGtagReady,
  isDevelopment,
}: CreateBrowserUiAnalyticsParams): UiAnalytics {
  const destinations: AnalyticsDestination[] = [];

  if (isDevelopment) destinations.push(CONSOLE_DESTINATION);

  if (isSaaS) {
    if (isGtagReady) destinations.push(GOOGLE_DESTINATION);
    if (posthogClient) destinations.push(postHogDestination(posthogClient));
    if (!isDevelopment) {
      destinations.push(LINKEDIN_DESTINATION);
      try {
        resumeLinkedInSignUp();
      } catch {
        console.error("analytic provider linkedin failed to resume a sign-up");
      }
    }
  }

  return BrowserUiAnalytics.create(destinations);
}
