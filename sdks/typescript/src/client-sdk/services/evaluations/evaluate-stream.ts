/**
 * Asked for `text/event-stream`, the evaluate route sends a comment every 25 seconds, so a slow
 * judge outlives an edge proxy's idle cutoff, then one `result` event whose data is
 * `{"status": <HTTP status>, "body": <the JSON answer>}`. An older server answers plain JSON.
 */

/** Prefer the event stream, accept plain JSON from an older server. */
export const EVALUATE_ACCEPT = "text/event-stream, application/json;q=0.9";

const STREAM_ENDED_EARLY = {
  error: "The evaluation stream ended before its result arrived.",
  retryable: true,
};

type ResultEvent = { status: number; body: unknown };

/** One event block's name and joined data lines. */
function eventOf(block: string): { event: string | null; data: string } {
  const lines = block.split(/\r?\n/);
  const event = lines.find((line) => line.startsWith("event:"));
  const data = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trimStart());

  return { event: event ? event.slice("event:".length).trim() : null, data: data.join("\n") };
}

function resultEventOf(text: string): ResultEvent | null {
  const result = text
    .split(/\r?\n\r?\n/)
    .map(eventOf)
    .find(({ event, data }) => event === "result" && data !== "");
  if (!result) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.data);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  if (!("status" in parsed) || typeof parsed.status !== "number") return null;

  return { status: parsed.status, body: "body" in parsed ? parsed.body : null };
}

/**
 * The answer as a plain JSON response carrying its own status, streamed or not. A stream that
 * closes without a result reads as a retryable 502.
 */
export async function settledEvaluateResponse(response: Response): Promise<Response> {
  const contentType = response.headers?.get("content-type") ?? "";
  if (!contentType.startsWith("text/event-stream")) return response;

  const result = resultEventOf(await response.text());
  const status = result?.status ?? 502;
  const body = result ? result.body : STREAM_ENDED_EARLY;

  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
