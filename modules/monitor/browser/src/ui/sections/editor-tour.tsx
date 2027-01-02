/**
 * The tour of a new evaluation's editor, one section at a time.
 * @see modules/monitor/specs/online-evaluation-editor-tour.feature
 */
import { SpotlightTour } from "@langwatch/design-system/spotlight-tour";

import { useEditorTour } from "../../behavior/use-editor-tour.ts";

const STEPS = [
  { target: "what-to-evaluate", text: "Pick what to evaluate: which traces, and what in them." },
  {
    target: "how-to-judge",
    text: "Say how to judge it: ask a model, check it with code, or use an evaluator you have.",
  },
  {
    target: "when-it-runs",
    text: "Choose how often it runs and what happens next, like an alert or a new dataset row.",
  },
  { target: "test-it", text: "Try it here on your own traces before you turn it on." },
];

export function EditorTour(props: { isNew: boolean; isLangyDriving: boolean }) {
  const tour = useEditorTour(props);
  if (!tour.isOpen) return null;
  return (
    <SpotlightTour label="How an online evaluation works" steps={STEPS} onClose={tour.close} />
  );
}
