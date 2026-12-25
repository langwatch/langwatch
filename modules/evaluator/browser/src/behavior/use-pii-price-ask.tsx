/**
 * Asks monitor's PII price question before the drawer saves PII detection switched on.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { useLent } from "@langwatch/browser-host/lent";
import { PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";
import { PiiPriceQuestionToken } from "@langwatch/monitor-client";
import { useState } from "react";

/** The saved evaluation as the drawer read it; undefined for a new one. */
type SavedSwitch = { enabled: boolean; checkType: string; autoPausedAt?: unknown };

/** A save switches PII detection on when it is new, turned into it, or had paused itself. */
function switchesPiiOn({
  checkType,
  saved,
}: {
  checkType: string;
  saved: SavedSwitch | undefined;
}): boolean {
  if (checkType !== PII_DETECTION_EVALUATOR) return false;
  if (!saved) return true;
  return saved.enabled ? saved.checkType !== PII_DETECTION_EVALUATOR : Boolean(saved.autoPausedAt);
}

export function usePiiPriceAsk({
  projectId,
  saved,
}: {
  projectId: string | undefined;
  saved: SavedSwitch | undefined;
}) {
  const Question = useLent(PiiPriceQuestionToken);
  const [confirmed, setConfirmed] = useState<(() => void) | null>(null);
  return {
    /** Sends the save, once the price has a yes where it needs one. */
    ask: <Payload extends { checkType: string }>(
      payload: Payload,
      send: (payload: Payload & { confirmsPiiPrice?: true }) => void,
    ) => {
      if (!Question || !switchesPiiOn({ checkType: payload.checkType, saved }))
        return send(payload);
      setConfirmed(() => () => send({ ...payload, confirmsPiiPrice: true }));
    },
    question:
      Question && confirmed && projectId ? (
        <Question
          projectId={projectId}
          onConfirm={() => {
            setConfirmed(null);
            confirmed();
          }}
          onClose={() => setConfirmed(null)}
        />
      ) : null,
  };
}
