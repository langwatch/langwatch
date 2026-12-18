import { Controls } from "@xyflow/react";

/** React Flow's zoom, fit and lock controls, in one row beside the canvas toolbar. */
export function WorkflowCanvasControls({ marginLeft }: { marginLeft: string | number }) {
  return (
    <Controls
      position="bottom-left"
      orientation="horizontal"
      style={{ marginLeft, marginBottom: "15px" }}
    />
  );
}
