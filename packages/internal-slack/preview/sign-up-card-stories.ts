import { Temporal } from "@langwatch/time";

import { toWebhookBody } from "../src/notice.ts";
import { renderSignUpCardLine, signUpCardNotice } from "../src/templates/index.ts";

/** ADR-228's seven mock stories: each card's last state and its thread, as Slack gets them. */
const at = (hhmm: string): number =>
  Temporal.PlainDateTime.from({
    year: 2026,
    month: 12,
    day: 8,
    hour: Number(hhmm.split(":")[0]) + 8,
    minute: Number(hhmm.split(":")[1]),
  }).toZonedDateTime("UTC").epochMilliseconds;
const origin = { environment: "app.langwatch.ai", sentAt: at("9:15") };
const threads: Record<string, [string, string][]> = {
  "google, all fine, then a company": [
    ["9:15", "Allowed"],
    ["9:16", "Company Haddad Labs"],
  ],
  "allowed, then held for a company series": [
    ["9:15", "Allowed"],
    ["9:15", "Company acme52116"],
    ["9:15", "Held"],
  ],
  "old account, the AI judge says no": [["9:15", "Held"]],
  "banned domain, at two doors": [
    ["9:15", "Refused · Email"],
    ["9:16", "Refused · Google"],
  ],
  "trash email": [["9:15", "Refused"]],
  "the AI judge says no": [["9:15", "Refused"]],
  "gmail alias tries": [
    ["9:15", "Allowed"],
    ["9:22", "Same inbox: riley.chen+lw1@mailbox.example"],
    ["9:24", "Same inbox: riley.chen+lw2@mailbox.example"],
  ],
};
const stories = signUpCardNotice.fixtures.map((fixture) => ({
  name: fixture.name,
  card: toWebhookBody(signUpCardNotice.renderUnknown({ props: fixture.props, origin })),
  thread: (threads[fixture.name] ?? []).map(([time, words]) =>
    renderSignUpCardLine({ at: at(time), postedAt: at(time), words }),
  ),
}));
process.stdout.write(JSON.stringify(stories, null, 2));
