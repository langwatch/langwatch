/**
 * @vitest-environment jsdom
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkflowCanvasInitialFit } from "../workflow-canvas-initial-fit.tsx";

const THREE_NODES = [{ id: "entry" }, { id: "llm" }, { id: "end" }];

const flow = vi.hoisted(() => ({
  nodesInitialized: false,
  nodes: [] as { id: string }[],
  fitView: vi.fn(),
}));

vi.mock("@xyflow/react", () => ({
  useNodesInitialized: () => flow.nodesInitialized,
  useReactFlow: () => ({ fitView: flow.fitView, getNodes: () => flow.nodes }),
}));

describe("WorkflowCanvasInitialFit", () => {
  beforeEach(() => {
    flow.nodesInitialized = false;
    flow.nodes = THREE_NODES;
    flow.fitView.mockReset();
  });
  afterEach(() => {
    cleanup();
  });

  describe("given a workflow with several nodes", () => {
    /** @scenario The Studio canvas fits every node once all of them are measured */
    it("fits the whole graph once every node is measured, capped at maxZoom, and never again", () => {
      const view = render(<WorkflowCanvasInitialFit maxZoom={1.2} />);
      expect(flow.fitView).not.toHaveBeenCalled();

      flow.nodesInitialized = true;
      view.rerender(<WorkflowCanvasInitialFit maxZoom={1.2} />);
      expect(flow.fitView).toHaveBeenCalledTimes(1);
      expect(flow.fitView).toHaveBeenCalledWith({ maxZoom: 1.2 });

      view.rerender(<WorkflowCanvasInitialFit maxZoom={1.5} />);
      expect(flow.fitView).toHaveBeenCalledTimes(1);
    });
  });

  describe("given a graph with no nodes yet", () => {
    it("does not fit the view", () => {
      flow.nodesInitialized = true;
      flow.nodes = [];
      render(<WorkflowCanvasInitialFit maxZoom={1.2} />);
      expect(flow.fitView).not.toHaveBeenCalled();
    });
  });
});
