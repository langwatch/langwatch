/**
 * @vitest-environment jsdom
 * @see modules/trace/specs/trace-explorer-states.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { RESERVED_INPUT_MEDIA_REFS } from "@langwatch/trace-contract";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TraceListRow } from "../trace-list-row.tsx";

const { query, refetch, openDrawer } = vi.hoisted(() => {
  const refetch = vi.fn(async () => undefined);
  return {
    refetch,
    openDrawer: vi.fn(),
    query: { data: undefined as unknown, isLoading: false, isError: false, refetch },
  };
});

const HEADER = {
  traceId: "trace_9",
  timestamp: Date.UTC(2026, 11, 20),
  name: "support agent",
  traceName: "support agent",
  status: "ok",
  durationMs: 1200,
  totalCost: 0.0123,
  input: '[{"role":"user","content":"What is in this picture?"}]',
  output: "A receipt.",
  attributes: {
    [RESERVED_INPUT_MEDIA_REFS]: JSON.stringify([
      { kind: "image", url: "/api/files/p1/receipt.png" },
    ]),
  },
};

vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => ({ openDrawer }),
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useOrganizationTeamProject: () => ({ project: { id: "p1" } }),
}));

vi.mock("../../../../behavior/stored-object/use-stored-object-url.ts", () => ({
  useStoredObjectUrl: ({ reference }: { reference: string }) => ({
    status: "ready",
    url: reference,
  }),
}));

vi.mock("../../../../behavior/trace-api.ts", () => ({
  traceApi: { traces: { header: { useQuery: () => query } } },
}));

afterEach(() => {
  cleanup();
  query.isError = false;
  query.data = undefined;
  openDrawer.mockClear();
});

describe("TraceListRow", () => {
  /** @scenario "A lent trace row whose trace cannot be read says so and offers Retry" */
  it("names the trace whose read failed and reads it again on Retry", async () => {
    query.isError = true;
    renderWithDesignSystem(<TraceListRow traceId="trace_9" trailing={<span>pass</span>} />);

    const row = screen.getByTestId("trace-row-trace_9");
    expect(row).toHaveTextContent("Trace trace_9");
    expect(row).toHaveTextContent("Couldn't read this trace.");
    expect(row).toHaveTextContent("pass");
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A lent trace row reads as the trace table does" */
  it("shows the labelled input and output with the image, and opens the trace", async () => {
    query.data = { ...HEADER, timestamp: Date.now() - 3 * 60 * 60 * 1000 };
    renderWithDesignSystem(<TraceListRow traceId="trace_9" />);

    const row = screen.getByTestId("trace-row-trace_9");
    expect(row).toHaveTextContent(/3h\s*support agent\s*1\.2s · \$0\.01/);
    expect(row).toHaveTextContent("Input");
    expect(row).toHaveTextContent("What is in this picture?");
    expect(row).not.toHaveTextContent('"role"');
    expect(row).toHaveTextContent("Output");
    expect(row).toHaveTextContent("A receipt.");
    expect(row.querySelector("img")).not.toBeNull();
    await userEvent.setup().click(screen.getByTestId("trace-row-open"));
    expect(openDrawer).toHaveBeenCalledWith(
      "traceV2Details",
      expect.objectContaining({ traceId: "trace_9" }),
    );
    expect(openDrawer.mock.calls[0]?.[1]).not.toHaveProperty("mode");
  });

  /** @scenario "A lent trace row reads as the trace table does" */
  it("opens the conversation where the screen asks for it", async () => {
    query.data = HEADER;
    renderWithDesignSystem(<TraceListRow traceId="trace_9" note="3 turns" opens="conversation" />);

    expect(screen.getByTestId("trace-row-trace_9")).toHaveTextContent("3 turns");
    await userEvent.setup().click(screen.getByTestId("trace-row-open"));
    expect(openDrawer).toHaveBeenCalledWith(
      "traceV2Details",
      expect.objectContaining({ mode: "conversation" }),
    );
  });

  /** @scenario "A lent trace row shows what the screen matched instead of the input and output" */
  it("shows the matched part instead of the input and output", () => {
    query.data = HEADER;
    renderWithDesignSystem(
      <TraceListRow traceId="trace_9" match={{ label: "User", text: "a refund please" }} />,
    );
    expect(screen.getByTestId("trace-row-match")).toHaveTextContent("Usera refund please");
    expect(screen.getByTestId("trace-row-trace_9")).not.toHaveTextContent("A receipt.");
  });

  /** @scenario "A lent trace row shows what the screen puts at its end once its text is there" */
  it("stays a placeholder with nothing at its end while the trace is being read", () => {
    const row = <TraceListRow traceId="trace_9" trailing={<span>pass</span>} />;
    const { rerender } = renderWithDesignSystem(row);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByTestId("trace-row-trace_9")).not.toHaveTextContent("trace_9");
    expect(screen.queryByText("pass")).toBeNull();

    query.data = HEADER;
    rerender(<TraceListRow traceId="trace_9" trailing={<span>pass</span>} key="read" />);
    expect(screen.getByTestId("trace-row-trace_9")).toHaveTextContent("A receipt.");
    expect(screen.getByText("pass")).toBeInTheDocument();
  });
});
