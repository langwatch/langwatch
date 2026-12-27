/**
 * @vitest-environment jsdom
 * Runs the real posthog-js, so a release that moves words to another property fails here.
 * @see packages/browser-host/specs/product-analytics-masking.feature
 */
import { type CaptureResult, PostHog, type PostHogConfig } from "posthog-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** posthog-js takes `fetch` when it is imported, so the stand-in is there before it. */
const { requests } = vi.hoisted(() => {
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    requests.push(input instanceof Request ? input.url : String(input));
    return new Response("{}", { status: 200 });
  };
  return { requests };
});
import "posthog-js/dist/logs";
import "posthog-js/dist/posthog-recorder";
import {
  codeOfName,
  maskAddress,
  maskedCapture,
  maskElementsChain,
  maskEvent,
  maskRecordedAttribute,
} from "../telemetry/posthog-masking.ts";

const SECRET = "refund for Ada";

let sent: CaptureResult[] = [];
let instance = 0;

function startPostHog(overrides: Partial<PostHogConfig> = {}): PostHog {
  instance += 1;
  return new PostHog().init(
    "phc_test",
    {
      ...maskedCapture,
      api_host: "https://posthog.example.com",
      autocapture: true,
      capture_pageview: false,
      persistence: "memory",
      advanced_disable_flags: true,
      disable_external_dependency_loading: true,
      disable_session_recording: true,
      before_send: [
        maskedCapture.before_send,
        (event) => {
          if (event) sent.push(event);
          return event;
        },
      ],
      ...overrides,
    },
    `masking-${instance}`,
  );
}

function eventNamed(name: string): CaptureResult {
  const event = sent.find((candidate) => candidate.event === name);
  if (!event) throw new Error(`no ${name} among ${sent.map((e) => e.event).join(", ")}`);
  return event;
}

/** What the recorder sent, read before it is compressed. */
function recorded(): string {
  return JSON.stringify(sent.filter(({ event }) => event === "$snapshot"));
}

function click(selector: string): void {
  const element = document.querySelector(selector);
  element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

describe("maskedCapture", () => {
  beforeEach(() => {
    sent = [];
    document.title = "LangWatch";
    window.history.replaceState({}, "", "/demo/traces");
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  describe("when a control is clicked", () => {
    /** @scenario "A click names its control without its words" */
    it("sends what identifies it and none of its words", () => {
      startPostHog();
      document.body.innerHTML = `
        <section title="${SECRET}" data-value="${SECRET}">
          <button id="open-trace" data-attr="open-trace-control" data-testid="trace-row" type="button" class="row"
            aria-label="${SECRET}" title="${SECRET}" alt="${SECRET}" placeholder="${SECRET}">
            <span>${SECRET}</span>
          </button>
        </section>`;

      click("#open-trace");

      const { properties } = eventNamed("$autocapture");
      expect(properties.$elements_chain).toContain(`attr__id="${codeOfName("open-trace")}"`);
      expect(properties.$elements_chain).toContain(
        `attr__data-testid="${codeOfName("trace-row")}"`,
      );
      expect(properties.$elements_chain).toContain('attr__data-attr="open-trace-control"');
      expect(properties.$elements_chain).toMatch(/^button\.row:/);
      expect(JSON.stringify(sent)).not.toContain(SECRET);
    });

    /** @scenario "A name in an id leaves the browser as a code" */
    it("sends a code for an id that is built out of a name", () => {
      startPostHog();
      document.body.innerHTML = `
        <button id="folder-merger" data-testid="dataset-card-merger" data-value="merger">x</button>`;

      click("button");

      const chain = eventNamed("$autocapture").properties.$elements_chain;
      expect(chain).toContain(`attr__data-testid="${codeOfName("dataset-card-merger")}"`);
      expect(JSON.stringify(sent)).not.toContain("merger");
      const button = document.querySelector("button") ?? undefined;
      for (const name of ["id", "data-testid", "data-value", "aria-controls", "name"]) {
        expect(maskRecordedAttribute(name, "dataset-card-merger", button)).not.toContain("merger");
      }
    });

    /** @scenario "A clicked link keeps its path and drops the search words" */
    it("sends a link's path, and only the site of a link that leaves", () => {
      startPostHog();
      document.body.innerHTML = `
        <a id="inside" href="/demo/traces?q=ada-refund#ada-refund">Open</a>
        <a id="outside" href="https://acme.example/orders/ada-refund?x=ada-refund">Open</a>`;

      click("#inside");
      click("#outside");

      const clickOn = (id: string) =>
        sent.find(({ properties }) =>
          properties.$elements_chain?.includes(`attr__id="${codeOfName(id)}"`),
        );
      const inside = clickOn("inside");
      const outside = clickOn("outside");
      expect(inside?.properties.$elements_chain).toContain('href="/demo/traces"');
      expect(outside?.properties.$elements_chain).toContain('href="https://acme.example"');
      expect(outside?.properties.$external_click_url).toBe("https://acme.example");
      expect(JSON.stringify(sent)).not.toContain("ada-refund");
    });
  });

  describe("when a page view is sent", () => {
    /** @scenario "A page view drops the title and the search words of its address" */
    it("drops the title and the search, and keeps the campaign", () => {
      document.title = SECRET;
      window.history.replaceState(
        {},
        "",
        "/demo/traces?q=ada-refund&utm_source=newsletter#ada-refund",
      );

      startPostHog().capture("$pageview", { title: document.title });

      const { properties } = eventNamed("$pageview");
      expect(properties.$pathname).toBe("/demo/traces");
      expect(properties.$current_url).toBe(
        `${window.location.origin}/demo/traces?utm_source=newsletter`,
      );
      expect(JSON.stringify(sent)).not.toContain("ada-refund");
      expect(JSON.stringify(sent)).not.toContain(SECRET);
    });
  });

  describe("when the page throws", () => {
    /** @scenario "An error is sent without its message" */
    it("sends the type and the stack without the message", () => {
      startPostHog().captureException(new TypeError(`cannot read ${SECRET}`));

      const [exception] = eventNamed("$exception").properties.$exception_list;
      expect(exception.type).toBe("TypeError");
      expect(exception.value).toBe("[hidden]");
      expect(exception.stacktrace.frames.length).toBeGreaterThan(0);
      expect(JSON.stringify(sent)).not.toContain(SECRET);
    });
  });

  describe("when a module reports an error with its raw stack", () => {
    /** @scenario "A raw stack is sent without the message above it" */
    it.each([
      ["one line", `cannot save ${SECRET}`],
      ["several lines", `cannot save\n    at ${SECRET}:1:2\n${SECRET}@acme:3:4\n${SECRET}`],
    ])("keeps the frames and drops a message of %s", (_name, message) => {
      const error = new Error(message);

      startPostHog().capture("$exception", {
        $exception_type: "Error",
        $exception_message: error.message,
        $exception_stack_trace_raw: error.stack,
      });

      const { properties } = eventNamed("$exception");
      expect(properties.$exception_message).toBe("[hidden]");
      expect(properties.$exception_stack_trace_raw).toMatch(/^\s+at .+:\d+:\d+/);
      expect(JSON.stringify(sent)).not.toContain(SECRET);
    });
  });

  describe("when a session is recorded", () => {
    /** @scenario "A recording draws the page without its content" */
    it("masks text, inputs, attributes, console and requests", () => {
      expect(maskedCapture.enable_recording_console_log).toBe(false);
      expect(maskedCapture.session_recording).toMatchObject({
        maskAllInputs: true,
        maskTextSelector: "*",
      });
      expect(maskedCapture.session_recording.blockSelector).toContain("img");

      const paragraph = document.createElement("p");
      expect(maskRecordedAttribute("aria-label", SECRET, paragraph)).toBe("[hidden]");
      expect(maskRecordedAttribute("data-value", SECRET, paragraph)).toBe("[hidden]");
      expect(maskRecordedAttribute("href", "/demo/traces?q=ada", paragraph)).toBe("/demo/traces");
      expect(maskRecordedAttribute("class", "row open", paragraph)).toBe("row open");
      expect(maskRecordedAttribute("data-state", "open", paragraph)).toBe("open");
      expect(maskRecordedAttribute("data-selected", "true", paragraph)).toBe("true");
      expect(maskRecordedAttribute("datetime", SECRET, paragraph)).toBe("[hidden]");
      expect(maskRecordedAttribute("rr_width", "120.5px", paragraph)).toBe("120.5px");
      expect(
        maskRecordedAttribute("style", "background: url(https://x.example/a.png?q=ada)", paragraph),
      ).toBe("background: url(https://x.example/a.png)");
      const sheet = "/assets/app.css?v=2";
      expect(maskRecordedAttribute("href", sheet, document.createElement("link"))).toBe(sheet);

      const request = maskedCapture.session_recording.maskCapturedNetworkRequestFn({
        name: "https://app.example.com/api/traces?q=ada",
        requestBody: SECRET,
        responseBody: SECRET,
      } as never);
      expect(request).toMatchObject({ name: "https://app.example.com/api/traces" });
      expect(JSON.stringify(request)).not.toContain(SECRET);
    });
  });
});

describe("given a PostHog project that switches console capture and flags on", () => {
  const { console: realConsole } = globalThis;

  beforeEach(() => {
    sent = [];
    requests.length = 0;
    vi.stubGlobal("console", { ...realConsole });
    // The scripts PostHog loads from its own host, from the installed package instead.
    Object.assign(Reflect.get(window, "__PosthogExtensions__"), {
      loadExternalDependency: (_client: unknown, _kind: string, done: () => void) => done(),
    });
    Reflect.set(window, "_POSTHOG_REMOTE_CONFIG", {
      phc_test: {
        config: {
          hasFeatureFlags: true,
          logs: { captureConsoleLogs: true },
          sessionRecording: { endpoint: "/s/", consoleLogRecordingEnabled: true },
          supportedCompression: [],
        },
      },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(window, "_POSTHOG_REMOTE_CONFIG");
    document.head.querySelectorAll("style").forEach((style) => style.remove());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  function startRecording(): PostHog {
    const client = startPostHog({
      advanced_disable_flags: false,
      disable_external_dependency_loading: false,
      session_recording: { ...maskedCapture.session_recording, compress_events: false },
    });
    client.startSessionRecording();
    return client;
  }

  /** @scenario "A recording keeps the design of the page and none of its words" */
  it("records the styles, and not a style that quotes content", async () => {
    document.title = SECRET;
    window.history.replaceState({}, "", "/demo/traces?q=ada-refund#ada-refund");
    document.head.innerHTML = `<title>${SECRET}</title>
      <style>.row { color: rebeccapurple }</style>
      <style data-quotes-content>[data-facet-value="${SECRET}"] { color: red }</style>`;
    document.body.innerHTML = `
      <main class="row" title="${SECRET}" datetime="${SECRET}" data-value="${SECRET}">
        <p>${SECRET}</p><input value="${SECRET}" placeholder="${SECRET}">
      </main>`;

    const client = startRecording();

    // The recorder waits for a first interaction, then sends what it holds every two seconds.
    click("main");
    await vi.waitFor(() => expect(recorded()).toContain("rebeccapurple"), { timeout: 4_000 });
    window.history.pushState({}, "", "/demo/datasets?q=ada-refund");
    client.capture("$pageview", { title: SECRET });
    client.stopSessionRecording();

    expect(recorded()).toContain('"class":"row"');
    expect(recorded()).toContain("/demo/traces");
    expect(recorded()).not.toContain("ada-refund");
    expect(recorded()).not.toContain(SECRET);
  });

  /** @scenario "A switch in the PostHog project cannot send console lines or addresses" */
  it("sends no console line and no flag request", async () => {
    const client = startRecording();

    globalThis.console.error(`cannot save ${SECRET}`);
    client.identify("user_1");
    client.logs?.flushLogs();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests.filter((url) => /\/logs|\/flags/.test(url))).toEqual([]);
    expect(recorded()).not.toContain(SECRET);
    client.stopSessionRecording();
  });
});

describe("maskAddress", () => {
  /** @scenario "An address drops what is not a route" */
  it("keeps the route and its ids", () => {
    expect(maskAddress("https://user:pass@app.example.com/demo/traces/abc123?q=x&gclid=1#y")).toBe(
      "https://app.example.com/demo/traces/abc123?gclid=1",
    );
    expect(maskAddress("/demo/search/refund%20for%20Ada")).toBe("/demo/search/:value");
    expect(maskAddress("/demo/%E0%A4%A")).toBe("/demo/:value");
    expect(maskAddress(`/demo/${"a".repeat(65)}`)).toBe("/demo/:value");
  });
});

describe("maskElementsChain", () => {
  /** @scenario "A click whose elements cannot be read is sent without them" */
  it("drops a chain whose quoting is broken", () => {
    expect(maskElementsChain('a:attr__title="C:\\"attr__aria-label="secret"nth-child="1"')).toBe(
      undefined,
    );
  });

  it("keeps an escaped quote inside the attribute it belongs to", () => {
    expect(maskElementsChain('a:attr__title="say \\"hi\\" now"nth-child="1"')).toBe(
      'a:nth-child="1"',
    );
  });

  it("drops a chain that names an attribute it does not know", () => {
    expect(maskElementsChain('a:words="secret"nth-child="1"')).toBe(undefined);
  });
});

describe("maskEvent", () => {
  it("masks an address that keys a heatmap and one kept on the person", () => {
    const event = maskEvent({
      uuid: "1",
      event: "$$heatmap",
      properties: { $heatmap_data: { "https://app.example.com/demo?q=ada": [{ x: 1 }] } },
      $set: { $current_url: "https://app.example.com/demo?q=ada" },
      $set_once: { $initial_referrer: "https://app.example.com/demo?q=ada" },
    });

    expect(event?.properties.$heatmap_data).toEqual({ "https://app.example.com/demo": [{ x: 1 }] });
    expect(JSON.stringify(event)).not.toContain("q=ada");
  });
});
describe("codeOfName", () => {
  it("gives one name one code, and another name another", () => {
    expect(codeOfName("trace-row")).toBe(codeOfName("trace-row"));
    expect(codeOfName("trace-row")).not.toBe(codeOfName("trace-rows"));
    expect(codeOfName("trace-row")).toMatch(/^n[0-9a-f]{8}$/);
  });
});
