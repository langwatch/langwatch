import type { CaptureResult, PostHogConfig } from "posthog-js";

/**
 * Keeps page content out of product analytics: what a click, a page view, an error or a session
 * recording sends is the shape of the page, never the words on it.
 * @see packages/browser-host/specs/product-analytics-masking.feature
 */

const HIDDEN = "[hidden]";
const MASKED_SEGMENT = ":value";
const LONGEST_ID_SEGMENT = 64;
const DEEPEST_PROPERTY = 6;

const WEB_ADDRESS = /^https?:\/\//i;
const CAMPAIGN_PARAMETER =
  /^(utm_[a-z]+|gclid|gbraid|wbraid|gad_source|dclid|fbclid|msclkid|li_fat_id|ttclid|twclid|rdt_cid)$/;

/**
 * Attributes that say what an element is, with values the page's own code fixes. A control that
 * needs a readable name in PostHog gets a `data-attr`, which never holds a member's words.
 */
const FIXED_ATTRIBUTES = new Set([
  "data-attr",
  "class",
  "type",
  "role",
  "data-state",
  "data-part",
  "data-scope",
  "data-orientation",
  "data-placement",
  "data-side",
  "data-theme",
]);

/** Attributes that name one element. Some are built out of a name a member typed. */
const NAMING_ATTRIBUTES = new Set([
  "id",
  "name",
  "for",
  "list",
  "form",
  "data-testid",
  "aria-controls",
  "aria-owns",
  "aria-labelledby",
  "aria-describedby",
  "aria-details",
  "aria-activedescendant",
]);

/** What a recording keeps as well, because the page is drawn from it. */
const DRAWN_ATTRIBUTES = new Set([
  "_csstext",
  "width",
  "height",
  "rel",
  "media",
  "dir",
  "aria-current",
  "aria-haspopup",
  "aria-orientation",
  "aria-sort",
]);

/** The values of any attribute that styles read and that name nothing. */
const PLAIN_STATE = /^(|true|false|-?\d+(\.\d+)?(px|%)?)$/;

const ADDRESS_ATTRIBUTES = new Set(["href", "xlink:href", "action", "formaction", "cite"]);

/**
 * What a recording draws nothing of: media, embeds and anything rendered to pixels. The page's
 * styles are recorded, so a style element that quotes a member's data is marked to stay out.
 */
const BLOCKED_ELEMENTS =
  "img, picture, svg, video, canvas, iframe, object, embed, style[data-quotes-content]";

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** The same short code for the same name, so a control can be counted without its name. */
export function codeOfName(name: string): string {
  let hash = FNV_OFFSET;
  for (const character of name) {
    hash = Math.imul(hash ^ (character.codePointAt(0) ?? 0), FNV_PRIME);
  }
  return `n${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function maskSegment(segment: string): string {
  let text = segment;
  try {
    text = decodeURIComponent(segment);
  } catch {
    return MASKED_SEGMENT;
  }
  return /\s/.test(text) || text.length > LONGEST_ID_SEGMENT ? MASKED_SEGMENT : segment;
}

/** The address without its hash and query, save the campaign parameters of an ad or a mail. */
export function maskAddress(address: string): string {
  const [, origin = "", path = "", query = ""] =
    /^(https?:\/\/[^/?#]*)?([^?#]*)(?:\?([^#]*))?/i.exec(address) ?? [];
  const kept = query
    .split("&")
    .filter((pair) => CAMPAIGN_PARAMETER.test(pair.split("=", 1)[0] ?? ""));
  const maskedPath = path.split("/").map(maskSegment).join("/");
  // Credentials written into an address sit before its host.
  const host = origin.replace(/\/\/[^/@]*@/, "//");
  return `${host}${maskedPath}${kept.length > 0 ? `?${kept.join("&")}` : ""}`;
}

/** Where a link goes: the path inside this application, only the site for one that leaves it. */
function maskLink(href: string): string {
  if (href.startsWith("/") && !href.startsWith("//")) return maskAddress(href);
  if (!WEB_ADDRESS.test(href)) return HIDDEN;
  const { origin } = window.location;
  if (href === origin || href.startsWith(`${origin}/`)) return maskAddress(href);
  return maskAddress(href.replace(/^(https?:\/\/[^/?#]*).*$/is, "$1"));
}

/**
 * The keys posthog-js writes. One it adds later leaves its quotes behind, which drops the chain.
 */
const CHAIN_ATTRIBUTE = /(text|href|nth-child|nth-of-type|attr_[^="\s;]*)="((?:\\.|[^"\\])*)"/gs;

function maskChainAttribute(match: string, key: string, value: string): string {
  if (key === "nth-child" || key === "nth-of-type") return match;
  if (key === "href" || key === "attr__href") return `${key}="${maskLink(value)}"`;
  const name = key.replace(/^attr_{1,2}/, "");
  if (name === key) return "";
  if (NAMING_ATTRIBUTES.has(name)) return `${key}="${codeOfName(value)}"`;
  return FIXED_ATTRIBUTES.has(name) ? match : "";
}

/**
 * PostHog's one-string form of a clicked element and its parents, down to what identifies each.
 * A value ending in a backslash breaks the quoting; such a chain is dropped whole.
 */
export function maskElementsChain(chain: string): string | undefined {
  const rest = chain.replace(CHAIN_ATTRIBUTE, "");
  if (rest.includes('"')) return undefined;
  return chain.replace(CHAIN_ATTRIBUTE, maskChainAttribute);
}

type Properties = Record<string, unknown>;

function maskValue({ value, key, depth }: { value: unknown; key: string; depth: number }): unknown {
  if (typeof value === "string") {
    if (WEB_ADDRESS.test(value) || key.endsWith("pathname")) return maskAddress(value);
    return value;
  }
  if (typeof value !== "object" || value === null || value instanceof Date) return value;
  if (depth >= DEEPEST_PROPERTY) return undefined;
  if (Array.isArray(value)) {
    return value.map((item: unknown) => maskValue({ value: item, key, depth: depth + 1 }));
  }
  return maskAddresses({ properties: value as Properties, depth: depth + 1 });
}

/** Every address among the properties, wherever it sits: a heatmap keys its clicks by address. */
function maskAddresses({
  properties,
  depth = 0,
}: {
  properties: Properties;
  depth?: number;
}): Properties {
  return Object.fromEntries(
    Object.entries(properties).map(([key, value]) => [
      WEB_ADDRESS.test(key) ? maskAddress(key) : key,
      // A recording masks itself while it is made, and is too large to walk here.
      key === "$snapshot_data" ? value : maskValue({ value, key, depth }),
    ]),
  );
}

const STACK_FRAME = /^\s*(at\s.+:\d+:\d+\)?|\S*@\S+:\d+:\d+)$/;

/** The frames of a stack. A browser writes the error's message above them. */
function maskStack({ stack, message }: { stack: unknown; message: unknown }): string {
  if (typeof stack !== "string") return HIDDEN;
  const end = typeof message === "string" && message ? stack.indexOf(message) : -1;
  const frames = end < 0 ? stack : stack.slice(end + String(message).length);
  return frames
    .split("\n")
    .filter((line) => STACK_FRAME.test(line))
    .join("\n");
}

function maskException(exception: unknown): unknown {
  if (typeof exception !== "object" || exception === null) return HIDDEN;
  return { ...exception, value: HIDDEN };
}

function maskProperties({ event, properties }: { event: string; properties: Properties }) {
  const masked = maskAddresses({ properties });
  if (event.startsWith("$")) delete masked.title;
  for (const key of ["$title", "$el_text", "$selected_content", "$elements"]) delete masked[key];

  if (typeof properties.$elements_chain === "string") {
    masked.$elements_chain = maskElementsChain(properties.$elements_chain);
  }
  if (typeof properties.$external_click_url === "string") {
    masked.$external_click_url = maskLink(properties.$external_click_url);
  }
  if (Array.isArray(masked.$exception_list)) {
    masked.$exception_list = masked.$exception_list.map(maskException);
  }
  if (Array.isArray(masked.$exception_values)) {
    masked.$exception_values = masked.$exception_values.map(() => HIDDEN);
  }
  if ("$exception_stack_trace_raw" in masked) {
    masked.$exception_stack_trace_raw = maskStack({
      stack: properties.$exception_stack_trace_raw,
      message: properties.$exception_message,
    });
  }
  if ("$exception_message" in masked) masked.$exception_message = HIDDEN;
  return masked;
}

/** The last step before an event leaves the browser. */
export function maskEvent(event: CaptureResult | null): CaptureResult | null {
  if (!event) return null;
  return {
    ...event,
    properties: maskProperties({ event: event.event, properties: event.properties }),
    ...(event.$set ? { $set: maskAddresses({ properties: event.$set }) } : {}),
    ...(event.$set_once ? { $set_once: maskAddresses({ properties: event.$set_once }) } : {}),
  };
}

/** One attribute of a recorded page: hidden, unless it is known to hold no words. */
export function maskRecordedAttribute(name: string, value: string, element?: Element): string {
  const attribute = name.toLowerCase();
  if (NAMING_ATTRIBUTES.has(attribute)) return codeOfName(value);
  if (ADDRESS_ATTRIBUTES.has(attribute)) {
    return element?.tagName.toLowerCase() === "link" ? value : maskLink(value);
  }
  if (attribute === "style") return value.replace(/https?:\/\/[^\s"')]+/gi, maskAddress);
  const isKept =
    FIXED_ATTRIBUTES.has(attribute) ||
    DRAWN_ATTRIBUTES.has(attribute) ||
    attribute.startsWith("rr_") ||
    PLAIN_STATE.test(value);
  return isKept ? value : HIDDEN;
}

/** Stated here rather than left to the PostHog project, where one switch would undo it. */
export const maskedCapture = {
  mask_all_text: true,
  enable_recording_console_log: false,
  // PostHog Logs reads its own project switch and sends console lines past `before_send`.
  logs: { captureConsoleLogs: false, beforeSend: () => null },
  // The flag request carries the first address unmasked. The app asks its own api for flags.
  advanced_disable_feature_flags: true,
  before_send: maskEvent,
  session_recording: {
    recordCrossOriginIframes: true,
    maskAllInputs: true,
    maskTextSelector: "*",
    blockSelector: BLOCKED_ELEMENTS,
    maskAttributeFn: maskRecordedAttribute,
    maskCapturedNetworkRequestFn: (request) => ({
      ...request,
      name: request.name ? maskAddress(request.name) : request.name,
      requestBody: undefined,
      responseBody: undefined,
      requestHeaders: undefined,
      responseHeaders: undefined,
    }),
  },
} satisfies Partial<PostHogConfig>;
