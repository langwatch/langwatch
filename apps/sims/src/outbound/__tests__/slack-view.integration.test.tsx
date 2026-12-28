// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SlackView } from "../slack-view.tsx";
import { fakeSim, json } from "./fake-sim.ts";

const channels = {
  app: "LangWatch",
  channels: [
    { id: "C0SIGNUPS", name: "new-signups", kind: "channel", archived: false, messages: 1 },
    { id: "B0SIGNUPS", name: "new-signups", kind: "webhook", archived: false, messages: 1 },
  ],
};

const card = {
  ts: "1760004000.000001",
  text: "",
  editedTs: "1760004060.000003",
  attachments: [
    {
      color: "#E01E5A",
      fallback: "Held",
      blocks: [
        {
          type: "section",
          text: { type: "mrkdwn", text: "⚠️ *Held* · <mailto:jo@acme.example|jo@acme.example>" },
        },
        { type: "context", elements: [{ type: "mrkdwn", text: "Email · _AI 93% fake_ · `acme`" }] },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              text: { type: "plain_text", text: "Accept" },
              url: "https://app.test/a",
              style: "primary",
            },
            {
              type: "button",
              text: { type: "plain_text", text: "Switch off" },
              url: "https://app.test/b",
            },
          ],
        },
        { type: "divider" },
        { type: "rich_text", elements: [] },
      ],
    },
  ],
  replies: [
    {
      ts: "1760004060.000002",
      text: "<!date^1760004060^{time}|10:01> Held &amp; reviewed",
      threadTs: "1760004000.000001",
    },
  ],
};

const conversation = {
  app: "LangWatch",
  channel: channels.channels[0],
  messages: [card],
};

const hookConversation = {
  app: "LangWatch",
  channel: channels.channels[1],
  messages: [{ ts: "1760004100.000004", text: "New sign-up: *demo@example.com*" }],
};

const routes = {
  "GET /_sim/api/slack/channels": () => json({ body: channels }),
  "GET /_sim/api/slack/channels/C0SIGNUPS": () => json({ body: conversation }),
  "GET /_sim/api/slack/channels/B0SIGNUPS": () => json({ body: hookConversation }),
  "DELETE /_sim/api/slack/channels": () => new Response(null, { status: 204 }),
};

describe("SlackView", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  /** @scenario The console reads each channel and webhook path as Slack would draw it */
  it("draws a card with its colour bar, blocks, buttons and edited mark", async () => {
    fakeSim({ routes });
    render(<SlackView channel="" thread="" onOpen={() => undefined} />);

    await waitFor(() => expect(screen.getAllByTestId("slack-message")).toHaveLength(1));
    expect(screen.getByTestId("slack-attachment").dataset.colour).toBe("#E01E5A");
    expect(screen.getByText("Held").tagName).toBe("STRONG");
    expect(screen.getByText("AI 93% fake").tagName).toBe("EM");
    expect(screen.getByText("acme").tagName).toBe("CODE");
    expect(screen.getByRole("link", { name: "jo@acme.example" }).getAttribute("href")).toBe(
      "mailto:jo@acme.example",
    );
    const buttons = screen.getAllByTestId("slack-button");
    expect(buttons.map((button) => button.className)).toEqual([
      "slack-button slack-button-primary",
      "slack-button",
    ]);
    expect(screen.getByText("(edited)")).toBeTruthy();
    expect(screen.getByText(/rich_text not drawn/u)).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 reply" })).toBeTruthy();
  });

  it("opens the thread from its reply count and shows the replies", async () => {
    fakeSim({ routes });
    const onOpen = vi.fn();
    const { rerender } = render(<SlackView channel="C0SIGNUPS" thread="" onOpen={onOpen} />);
    await waitFor(() => expect(screen.getAllByTestId("slack-message")).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "1 reply" }));
    expect(onOpen).toHaveBeenCalledWith({ channel: "C0SIGNUPS", thread: card.ts });

    rerender(<SlackView channel="C0SIGNUPS" thread={card.ts} onOpen={onOpen} />);
    await waitFor(() =>
      expect(screen.getByTestId("slack-thread").textContent).toContain("Held & reviewed"),
    );
  });

  it("draws a webhook path as its own channel", async () => {
    fakeSim({ routes });
    render(<SlackView channel="B0SIGNUPS" thread="" onOpen={() => undefined} />);

    await waitFor(() => expect(screen.getByText("demo@example.com").tagName).toBe("STRONG"));
    expect(screen.getAllByText("new-signups (webhook)").length).toBeGreaterThan(0);
  });

  it("shows the sim's refusal when the channels cannot be read", async () => {
    fakeSim({
      routes: {
        "GET /_sim/api/slack/channels": () =>
          json({ body: { error: "outboundsim is down" }, status: 500 }),
      },
    });
    render(<SlackView channel="" thread="" onOpen={() => undefined} />);

    await waitFor(() =>
      expect(screen.getAllByText(/outboundsim is down/u).length).toBeGreaterThan(0),
    );
  });
});
