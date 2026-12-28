/**
 * @vitest-environment jsdom
 * Two people changing the guardrails of one virtual key at the same moment.
 * @see modules/gateway/specs/gateway-virtual-key-concurrent-edits.feature
 */
import type { GuardrailAttachment } from "@langwatch/gateway-contract";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeGatewayHost, renderWithGatewayHost } from "../../../testing.tsx";

type Row = { id: string; name: string; direction: "PRE" | "POST"; failureMode: "FAIL_OPEN" };

const state = vi.hoisted(() => ({
  /** The key as the server holds it, and the guardrails the server lists. */
  key: { revision: 1, attachments: [] as unknown[], projectId: "proj-1" },
  guardrails: [] as unknown[],
  /** What this page read when it loaded. */
  listed: [] as unknown[],
  /** Runs before each save reaches the server: a colleague's own save. */
  beforeSave: (): void => {},
  sent: [] as unknown[],
}));

vi.mock("../../../behavior/gateway-api.ts", () => {
  const changed = () =>
    Object.assign(new Error("changed"), {
      data: { error: { code: "virtual_key_changed", httpStatus: 409, meta: {}, reasons: [] } },
    });
  const key = () => ({
    revision: String(state.key.revision),
    config: { guardrailAttachments: state.key.attachments },
    scopes: [{ scopeType: "PROJECT", scopeId: state.key.projectId }],
  });
  const reads: Record<string, { shown: () => unknown; again: () => unknown }> = {
    "gatewayGuardrails.list": { shown: () => state.listed, again: () => state.guardrails },
    "virtualKeys.get": { shown: key, again: key },
    "gatewayGuardrails.evaluators": {
      shown: () => [
        {
          id: "ev-tone",
          name: "Tone",
          slug: "tone",
          engineKind: "decision",
          isExactCheck: false,
          refusal: null,
          labels: [],
          fields: [{ name: "input", isOptional: true }],
        },
      ],
      again: () => [],
    },
  };
  const writes: Record<string, (input: never) => unknown> = {
    "gatewayGuardrails.create": (input: object) => ({ id: "gr-mine", ...input }),
    "virtualKeys.update": (input: {
      seenRevision: string;
      config: { guardrailAttachments: unknown[] };
    }) => {
      state.beforeSave();
      state.sent.push(input);
      if (input.seenRevision !== String(state.key.revision)) throw changed();
      state.key = {
        ...state.key,
        revision: state.key.revision + 1,
        attachments: input.config.guardrailAttachments,
      };
      return key();
    },
  };
  const node = (path: string[]): unknown =>
    new Proxy(
      {},
      {
        get(_target, property) {
          if (typeof property !== "string") return undefined;
          const name = path.join(".");
          if (property === "useQuery") {
            return () => ({
              data: reads[name]?.shown(),
              isLoading: false,
              isError: false,
              error: null,
              refetch: async () => ({ data: reads[name]?.again(), error: null }),
            });
          }
          if (property === "useMutation") {
            return () => ({
              mutateAsync: async (input: never) => writes[name]?.(input),
              isPending: false,
            });
          }
          if (property === "invalidate") return async () => {};
          if (property === "useUtils") return () => node([]);
          return node([...path, property]);
        },
      },
    );

  return { api: node([]) };
});

import { GuardrailDrawer } from "../../../ui/sections/gateway/gateway-guardrails.screen.tsx";
import { GuardrailAttachmentsSection } from "../ui/sections/guardrail-attachments-section.tsx";

const row = (id: string, direction: Row["direction"] = "PRE"): Row => ({
  id,
  name: id,
  direction,
  failureMode: "FAIL_OPEN",
});

const host = () =>
  fakeGatewayHost({
    permissions: ["gatewayGuardrails:manage", "gatewayGuardrails:attach"],
    guardrailsNameEvaluators: true,
  });

/** A colleague attaches one more guardrail just before this page's save arrives. */
function colleagueAttaches({ times }: { times: number }) {
  let left = times;
  state.beforeSave = () => {
    if (left === 0) return;
    left -= 1;
    const theirs = `gr-theirs-${times - left}`;
    state.guardrails = [...state.guardrails, row(theirs, "POST")];
    state.key = {
      ...state.key,
      revision: state.key.revision + 1,
      attachments: [...state.key.attachments, { direction: "post", guardrailIds: [theirs] }],
    };
  };
}

async function createFromKey() {
  const onClose = vi.fn();
  const rendered = host();
  renderWithGatewayHost(
    <GuardrailDrawer virtualKeyId="vk-1" projectId="proj-1" onClose={onClose} />,
    { host: rendered },
  );
  const user = userEvent.setup();
  await user.type(await screen.findByTestId("gateway-guardrail-name"), "Mine");
  await user.selectOptions(await screen.findByTestId("gateway-guardrail-evaluator"), "ev-tone");
  await user.click(await screen.findByTestId("gateway-guardrail-submit"));
  return { onClose, recording: rendered.recording };
}

const shownKey = () => ({
  attachments: state.key.attachments as GuardrailAttachment[],
  revision: String(state.key.revision),
});

/** `readAgain` is the page's own query reading the key again. */
const page = { readAgain: async (): Promise<void> => {} };

function KeyPage({ onSaved }: { onSaved: () => void }) {
  const [key, setKey] = useState(shownKey);
  useEffect(() => {
    page.readAgain = async () => act(() => setKey(shownKey()));
  }, []);
  return (
    <GuardrailAttachmentsSection
      organizationId="org-1"
      vkId="vk-1"
      projectId="proj-1"
      projectSlug="web-app"
      attachments={key.attachments}
      revision={key.revision}
      canAttach
      onSaved={async () => {
        await page.readAgain();
        onSaved();
      }}
    />
  );
}

const tick = (name: string) => screen.getByRole("checkbox", { name: new RegExp(name) });
const saveButton = () => screen.getByTestId("gateway-guardrail-attach-save");

function openSection() {
  const onSaved = vi.fn();
  const rendered = host();
  renderWithGatewayHost(<KeyPage onSaved={onSaved} />, { host: rendered });
  return { user: userEvent.setup(), onSaved, recording: rendered.recording };
}

async function switchInSection(names: string[]) {
  const opened = openSection();
  for (const name of names) await opened.user.click(tick(name));
  await opened.user.click(saveButton());
  return opened;
}

describe("given a virtual key that a colleague saves at the same moment", () => {
  beforeEach(() => {
    state.guardrails = [row("gr-old"), row("gr-new")];
    state.listed = state.guardrails;
    state.key = {
      revision: 1,
      attachments: [{ direction: "pre", guardrailIds: ["gr-old"] }],
      projectId: "proj-1",
    };
    state.beforeSave = () => {};
    state.sent = [];
  });
  afterEach(cleanup);

  describe("when the drawer attaches the guardrail it created", () => {
    /** @scenario "A guardrail created for a key is attached beside a colleague's" */
    it("reads the key again and keeps both", async () => {
      colleagueAttaches({ times: 1 });

      const { onClose } = await createFromKey();

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(state.sent).toHaveLength(2);
      expect(state.key.attachments).toEqual([
        { direction: "post", guardrailIds: ["gr-theirs-1"] },
        { direction: "pre", guardrailIds: ["gr-old", "gr-mine"] },
      ]);
    });

    /** @scenario "A second refusal in the drawer is shown" */
    it("stays open and offers to turn it on after a second refusal", async () => {
      colleagueAttaches({ times: 2 });

      const { onClose, recording } = await createFromKey();

      expect(await screen.findByText("The guardrail was created")).toBeInTheDocument();
      expect(readHandledError(recording.failures[0]?.error)?.code).toBe("virtual_key_changed");
      expect(screen.getByRole("button", { name: "Turn on for this key" })).toBeEnabled();
      expect(onClose).not.toHaveBeenCalled();
      expect(state.sent).toHaveLength(2);
    });
  });

  describe("when the Guardrails section is saved", () => {
    /** @scenario "The Guardrails section applies only what was ticked to the key as it is now" */
    it("keeps the colleague's guardrail beside both changes", async () => {
      colleagueAttaches({ times: 1 });

      const { onSaved } = await switchInSection(["gr-old", "gr-new"]);

      await waitFor(() => expect(onSaved).toHaveBeenCalled());
      expect(state.sent).toHaveLength(2);
      expect(state.key.attachments).toEqual([
        { direction: "pre", guardrailIds: ["gr-new"] },
        { direction: "post", guardrailIds: ["gr-theirs-1"] },
      ]);
    });

    /** @scenario "A second refusal in the Guardrails section is shown" */
    it("says the key changed after a second refusal", async () => {
      colleagueAttaches({ times: 2 });

      const { onSaved, recording } = await switchInSection(["gr-new"]);

      await waitFor(() => expect(recording.failures).toHaveLength(1));
      expect(readHandledError(recording.failures[0]?.error)?.code).toBe("virtual_key_changed");
      expect(state.sent).toHaveLength(2);
      expect(onSaved).not.toHaveBeenCalled();
    });

    /** @scenario "What was ticked stays after a second refusal" */
    it("keeps the ticks when the page read the key again during the save", async () => {
      colleagueAttaches({ times: 2 });
      const colleagueSaves = state.beforeSave;
      state.beforeSave = () => {
        colleagueSaves();
        void page.readAgain();
      };

      const { user, onSaved, recording } = await switchInSection(["gr-old", "gr-new"]);

      await waitFor(() => expect(recording.failures).toHaveLength(1));
      expect(tick("gr-old")).not.toBeChecked();
      expect(tick("gr-new")).toBeChecked();
      await waitFor(() => expect(saveButton()).toBeEnabled());

      await user.click(saveButton());

      await waitFor(() => expect(onSaved).toHaveBeenCalled());
      expect(state.key.attachments).toEqual([
        { direction: "pre", guardrailIds: ["gr-new"] },
        { direction: "post", guardrailIds: ["gr-theirs-1", "gr-theirs-2"] },
      ]);
      await waitFor(() => expect(saveButton()).toBeDisabled());
      expect(tick("gr-new")).toBeChecked();
    });

    /** @scenario "What was ticked stays after the key was saved for another reason" */
    it("keeps the ticks when the key was only renamed, and saves them at once", async () => {
      const { user, onSaved } = openSection();
      await user.click(tick("gr-new"));

      state.key = { ...state.key, revision: 2 };
      await page.readAgain();

      expect(tick("gr-new")).toBeChecked();
      await user.click(saveButton());
      await waitFor(() => expect(onSaved).toHaveBeenCalled());
      expect(state.sent).toEqual([expect.objectContaining({ seenRevision: "2" })]);
      expect(state.key.attachments).toEqual([
        { direction: "pre", guardrailIds: ["gr-old", "gr-new"] },
      ]);
    });

    /** @scenario "A key that moved to another project is not saved again" */
    it("leaves the key alone when it moved to another project", async () => {
      const theirs = [{ direction: "pre", guardrailIds: ["gr-other-project"] }];
      state.beforeSave = () => {
        state.key = { revision: 2, attachments: theirs, projectId: "proj-2" };
      };

      const { onSaved, recording } = await switchInSection(["gr-new"]);

      await waitFor(() => expect(recording.failures).toHaveLength(1));
      expect(readHandledError(recording.failures[0]?.error)?.code).toBe("virtual_key_changed");
      expect(state.sent).toHaveLength(1);
      expect(state.key.attachments).toEqual(theirs);
      expect(onSaved).not.toHaveBeenCalled();
    });
  });
});
