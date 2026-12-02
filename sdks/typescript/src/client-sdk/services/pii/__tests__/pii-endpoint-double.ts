/**
 * A transport double for POST /api/v1/pii/redact. The SDK's real
 * `PiiApiService` builds the request and parses the answer; only the HTTP
 * call is answered here, following the platform's contract: the mapping
 * passed in keeps its numbers, the same value gets the same placeholder,
 * typed placeholder text comes back with `_LITERAL`, and a call without a
 * `mappingId` gets a new one.
 */
import { PiiApiService, type PiiRedactRequest } from "../pii-api.service";

const KNOWN_VALUES: Array<[string, string]> = [
  ["alice@acme.com", "EMAIL"],
  ["Alice Smith", "NAME"],
  ["Bob Jones", "NAME"],
  ["12 Main Street", "ADDRESS"],
  ["5551234", "PHONE"],
  ["1 Main St\nSpringfield", "ADDRESS"],
];

export class PiiEndpointDouble {
  readonly requests: PiiRedactRequest[] = [];
  /** When set, every answer carries this mapping id instead of the right one. */
  answerMappingId: string | undefined;
  /** When set, rewrites the answer body before it is sent. */
  rewrite: ((body: Record<string, unknown>) => Record<string, unknown>) | undefined;
  private issued = 0;

  /** The SDK's own service, sending through this double. */
  readonly service = new PiiApiService({
    apiKey: "sk-lw-test",
    endpoint: "https://app.langwatch.test",
    projectId: "project_test",
    fetch: (input, init) =>
      this.handle(input instanceof Request ? input.url : input.toString(), init),
  });

  private redactText(text: string, mapping: Record<string, string>): string {
    text = text.replace(/\[([A-Z][A-Z0-9_]*_[1-9][0-9]*(?:_LITERAL)*)\]/g, "[$1_LITERAL]");
    const byValue = new Map(Object.entries(mapping).map(([key, value]) => [value, key]));
    for (const [value, kind] of KNOWN_VALUES) {
      if (!text.includes(value)) continue;
      let placeholder = byValue.get(value);
      if (!placeholder) {
        const count = Object.keys(mapping).filter((key) => key.startsWith(`[${kind}_`)).length;
        placeholder = `[${kind}_${count + 1}]`;
        mapping[placeholder] = value;
        byValue.set(value, placeholder);
      }
      text = text.split(value).join(placeholder);
    }
    return text;
  }

  private async handle(url: string, init: RequestInit | undefined): Promise<Response> {
    if (url !== "https://app.langwatch.test/api/v1/pii/redact" || init?.method !== "POST") {
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    }
    const request = JSON.parse(typeof init.body === "string" ? init.body : "{}") as PiiRedactRequest;
    this.requests.push(request);
    // Answer on a later tick, so calls that are not queued would overlap.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const mapping = { ...(request.mapping ?? {}) };
    let body: Record<string, unknown> = {
      texts: request.texts?.map((text) => this.redactText(text, mapping)),
      messages: request.messages?.map((message) =>
        typeof message.content === "string"
          ? { ...message, content: this.redactText(message.content, mapping) }
          : message,
      ),
      mapping,
      mappingId:
        this.answerMappingId ?? request.mappingId ?? `pii_map_test${++this.issued}`,
      entities: [],
    };
    if (this.rewrite) body = this.rewrite(body);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
}
