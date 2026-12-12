/**
 * @vitest-environment jsdom
 * @see specs/features/agents/connected-agents-ui.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectedAgentBrowser } from "../../../model/agent-client.ts";

const turns: unknown[] = [];

vi.mock("@langwatch/scenario-client", async () => {
  const { useState } = await import("react");
  return {
    scenarioClient: {
      scenarios: {
        testAgentTurn: {
          useMutation: () => {
            const [data, setData] = useState<unknown>(undefined);
            return {
              mutate: (input: unknown) => {
                turns.push(input);
                setData({
                  output: "Hello from the agent",
                  durationMs: 42,
                  instance: { hostname: "worker-7", label: "blue" },
                });
              },
              data,
              error: null,
              isPending: false,
            };
          },
        },
      },
    },
  };
});

vi.mock("../../../behavior/lent-parameter-line-field.tsx", () => ({
  ParameterLineField: () => null,
}));

// This package runs without isolation: start from fresh modules, and leave none behind.
vi.resetModules();
afterAll(() => {
  vi.resetModules();
});
const { ConnectedAgentDrawer } = await import("../connected-agent-drawer.tsx");
const { OFFLINE_AGENT_TEST_COPY } = await import("../../blocks/connected-agents-section.tsx");

function connectedAgent(overrides: Partial<ConnectedAgentBrowser> = {}): ConnectedAgentBrowser {
  return {
    id: "agent_1",
    name: "support-agent",
    environment: "production",
    hostLabel: null,
    lastSeenAt: null,
    status: "online",
    instances: [
      {
        instanceId: "instance_1",
        hostname: "worker-7",
        username: "service",
        label: "blue",
        pid: 4242,
        sdk: { name: "langwatch", version: "1.0.0", language: "python" },
        inflight: 0,
        maxConcurrency: 4,
        connectedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
    ],
    owner: null,
    selectable: true,
    notSelectableReason: null,
    parameters: [
      {
        name: "model",
        type: "string",
        options: ["small", "large"],
        defaultValue: "small",
        description: "Which model answers",
      },
    ],
    inputSchema: {
      type: "object",
      properties: {
        model: {
          type: "string",
          enum: ["small", "large"],
          default: "small",
          description: "Which model answers",
        },
      },
    },
    config: {},
    ...overrides,
  };
}

function renderDrawer(agent: ConnectedAgentBrowser) {
  return renderWithDesignSystem(
    <ConnectedAgentDrawer
      agent={agent}
      isLoading={false}
      projectId="project_1"
      onClose={vi.fn()}
    />,
  );
}

/** One parameter's row in the drawer's Parameters section. */
function parameterRow({ name }: { name: string }) {
  return within(
    within(screen.getByTestId("connected-agent-parameters")).getByTestId(
      `input-schema-row-${name}`,
    ),
  );
}

afterEach(() => {
  cleanup();
  turns.length = 0;
});

describe("the connected agent drawer", () => {
  describe("given a connected agent that declares a parameter", () => {
    /** @scenario "The drawer lists the parameters the agent declares" */
    it("names the parameter, its type and its default, and no options or description", () => {
      renderDrawer(connectedAgent());
      const row = parameterRow({ name: "model" });

      expect(row.getByTestId("input-schema-name-model")).toHaveTextContent("model");
      expect(row.getByText("Text")).toBeInTheDocument();
      expect(row.getByText("small")).toBeInTheDocument();
      expect(row.queryByRole("button", { name: /One of/ })).not.toBeInTheDocument();
      expect(
        within(screen.getByTestId("connected-agent-parameters")).queryByText("Which model answers"),
      ).not.toBeInTheDocument();
    });
  });

  describe("given a connected agent whose code registered a tier and a list of users", () => {
    const registered = connectedAgent({
      inputSchema: {
        type: "object",
        properties: {
          tier: { type: "string", enum: ["gold", "silver"], default: "silver" },
          users: { type: "array", items: { $ref: "#/$defs/User" } },
        },
        required: ["users"],
        $defs: {
          User: { type: "object", properties: { role: { type: "string", default: "MEMBER" } } },
        },
      },
    });

    /** @scenario "The connected agent drawer lists parameters from the registered input schema" */
    it("lists tier with its code default and no options, and users as a required list", () => {
      renderDrawer(registered);
      const tier = parameterRow({ name: "tier" });
      const users = parameterRow({ name: "users" });

      expect(tier.getByText("silver")).toBeInTheDocument();
      expect(tier.queryByRole("button", { name: /One of/ })).not.toBeInTheDocument();
      expect(users.getByText("List")).toBeInTheDocument();
      expect(users.getByText("required")).toBeInTheDocument();
      expect(users.getByText("no default")).toBeInTheDocument();
    });

    /** @scenario "The connected agent drawer lists parameters from the registered input schema" */
    it("lists the fields of users indented below it", () => {
      renderDrawer(registered);
      const role = within(
        within(screen.getByTestId("input-schema-fields-users")).getByTestId(
          "input-schema-row-role",
        ),
      );

      expect(role.getByTestId("input-schema-name-role")).toHaveTextContent("role");
      expect(role.getByText("MEMBER")).toBeInTheDocument();
    });

    /** @scenario "The connected agent drawer lists parameters from the registered input schema" */
    it("offers no field for a default and says defaults come from the code", () => {
      renderDrawer(registered);
      const section = within(screen.getByTestId("connected-agent-parameters"));

      expect(section.queryByRole("textbox")).not.toBeInTheDocument();
      expect(section.queryByRole("combobox")).not.toBeInTheDocument();
      expect(
        section.getByText("Defaults come from your code; override per scenario."),
      ).toBeInTheDocument();
    });
  });

  describe("given declared parameters with an object and a list default", () => {
    /** @scenario "A registered object or list default reaches the agent drawer" */
    it("types them object and list and shows each default as compact JSON in mono", () => {
      renderDrawer(
        connectedAgent({
          inputSchema: {
            type: "object",
            properties: {
              account: { default: { id: "a1", seats: 3 } },
              tags: { default: ["refund"] },
              payload: {},
            },
          },
        }),
      );
      const account = parameterRow({ name: "account" });

      expect(account.getByText("Object")).toBeInTheDocument();
      expect(parameterRow({ name: "tags" }).getByText("List")).toBeInTheDocument();
      expect(parameterRow({ name: "payload" }).getByText("any value")).toBeInTheDocument();
      const cell = account.getByText('{"id":"a1","seats":3}');
      expect(cell).toHaveStyle({ fontFamily: "var(--chakra-fonts-mono)" });
    });
  });

  describe("given a connected agent with one connected instance", () => {
    /** @scenario "The drawer lists the instances that hold the agent" */
    it("names the hostname, the label, the process id and when it connected", () => {
      renderDrawer(connectedAgent());
      const table = within(screen.getByTestId("connected-agent-instances"));

      expect(table.getByRole("row", { name: /worker-7/ })).toHaveTextContent(
        "worker-7blue42425 minutes ago",
      );
    });
  });

  describe("given any connected agent", () => {
    /** @scenario "The drawer edits nothing the process registered" */
    it("offers no field for its name, environment or parameters, and closes from the bottom right", () => {
      renderDrawer(connectedAgent());

      const values = screen
        .getAllByRole("textbox")
        .map((input) => (input as HTMLInputElement).value);
      expect(values).not.toContain("support-agent");
      expect(values).not.toContain("production");
      expect(values).not.toContain("model");
      const close = screen.getByTestId("connected-agent-close");
      expect(close.parentElement?.lastElementChild).toBe(close);
    });
  });

  describe("given an offline connected agent", () => {
    /** @scenario "An offline agent says on hover why it cannot be tested" */
    it("explains on hover that the process has to be started", async () => {
      renderDrawer(connectedAgent({ status: "offline", instances: [] }));

      await userEvent
        .setup()
        .hover(screen.getByTestId("agent-test-run").parentElement as HTMLElement);

      expect(await screen.findByText(OFFLINE_AGENT_TEST_COPY)).toBeInTheDocument();
      expect(screen.getByTestId("agent-test-run")).toBeDisabled();
    });
  });

  describe("given an online connected agent", () => {
    /** @scenario "The drawer sends one test turn to the agent" */
    /** @scenario "The connected agent drawer sends one test turn" */
    it("sends the typed message and shows the answer with the instance that served it", async () => {
      renderDrawer(connectedAgent());
      const user = userEvent.setup();

      await user.clear(screen.getByTestId("agent-test-message"));
      await user.type(screen.getByTestId("agent-test-message"), "Are you there?");
      await user.click(screen.getByTestId("agent-test-run"));

      expect(turns).toEqual([
        expect.objectContaining({
          id: "agent_1",
          projectId: "project_1",
          message: "Are you there?",
        }),
      ]);
      const result = screen.getByTestId("agent-test-result");
      expect(result).toHaveTextContent("worker-7 (blue) answered in 42 ms");
      expect(result).toHaveTextContent("Hello from the agent");
    });
  });
});
