import { useNodesInitialized, useReactFlow } from "@xyflow/react";
import { useEffect, useRef } from "react";

/**
 * Fits the whole graph once every node has been measured. React Flow's own `fitView`
 * prop fits on the first measured batch, which can hold only the entry node.
 */
export function WorkflowCanvasInitialFit({ maxZoom }: { maxZoom: number }) {
  const nodesInitialized = useNodesInitialized();
  const { fitView, getNodes } = useReactFlow();
  const fitted = useRef(false);

  useEffect(() => {
    if (fitted.current || !nodesInitialized || getNodes().length === 0) return;
    fitted.current = true;
    void fitView({ maxZoom });
  }, [nodesInitialized, fitView, getNodes, maxZoom]);

  return null;
}
