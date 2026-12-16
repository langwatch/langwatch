import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Mrkdwn } from "../slack-mrkdwn.tsx";

describe("Mrkdwn dates", () => {
  it("prints the fallback for a date outside the Instant range", () => {
    const html = renderToStaticMarkup(<Mrkdwn text="<!date^1e100^{time}|long ago>" />);
    expect(html).toContain("long ago");
  });
});
