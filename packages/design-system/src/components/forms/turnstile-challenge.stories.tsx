import type { Meta, StoryObj } from "@storybook/react-vite";

import { TurnstileChallenge } from "./turnstile-challenge.tsx";

const meta = {
  title: "Inputs and forms/Turnstile challenge",
  parameters: {
    usage: {
      use: "On a signed-out form that must tell a person from a script, such as sign-up's address step. Render it only when the deployment has a site key.",
      avoid:
        "A signed-in form: the session already says who is there. An API a script is meant to call: use rate limits instead.",
    },
  },
  component: TurnstileChallenge,
  tags: ["autodocs"],
  // Cloudflare's public test key: it always passes and shows a "for testing only" widget.
  args: { siteKey: "1x00000000000000000000AA", onToken: () => {}, onExpire: () => {} },
} satisfies Meta<typeof TurnstileChallenge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Cloudflare's always-fail test key: the widget reports that the check did not pass. */
export const AlwaysFails: Story = { args: { siteKey: "2x00000000000000000000AB" } };
