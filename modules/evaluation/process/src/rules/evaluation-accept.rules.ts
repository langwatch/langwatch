const EVENT_STREAM = "text/event-stream";

/** Whether `Accept` lists the event stream at a quality above zero (RFC 9110 12.5.1). */
export function acceptsEventStream({ accept }: { accept: string | null }): boolean {
  return (accept ?? "").split(",").some((range) => {
    const [type, ...parameters] = range.split(";").map((part) => part.trim().toLowerCase());
    if (type !== EVENT_STREAM) return false;

    const quality = parameters.find((parameter) => parameter.startsWith("q="));

    return quality === undefined || Number(quality.slice(2)) > 0;
  });
}
