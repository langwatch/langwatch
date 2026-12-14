import type { ConnectorInputSchemaDerivation } from "@langwatch/agent-contract";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAgentManagementHost } from "../../../model/agent-management-host.ts";
import type { ConnectorForm } from "../model/connector-form.ts";
import {
  deriveInputOf,
  readingAfter,
  UNANSWERED_DERIVATION,
  type ConnectorDerivedReading,
} from "../model/connector-parameters.ts";

type ConnectorBlocks = Pick<ConnectorForm, "callCode" | "setupCode" | "teardownCode">;

type SessionReading = { session: string; reading: ConnectorDerivedReading; isDeriving: boolean };

const NOTHING_READ: ConnectorDerivedReading = {};

/**
 * Asks the server what the unsaved blocks' typed code declares. Only the latest ask's answer lands,
 * and a reading belongs to one drawer session, so another connector never shows this one's.
 */
export function useConnectorInputSchema({
  projectId,
  agentId,
  isOpen,
}: {
  projectId: string;
  agentId: string | undefined;
  isOpen: boolean;
}) {
  const host = useAgentManagementHost();
  const session = isOpen ? (agentId ?? "new") : "closed";
  const [state, setState] = useState<SessionReading>({
    session,
    reading: NOTHING_READ,
    isDeriving: false,
  });
  const latestAsk = useRef(0);
  // A new session drops any answer still on its way, even reopening the same connector.
  useEffect(() => {
    latestAsk.current += 1;
  }, [session]);

  const derive = useCallback(
    (blocks: ConnectorBlocks) => {
      const input = deriveInputOf({ projectId, form: blocks });
      if (!input) return;
      latestAsk.current += 1;
      const ask = latestAsk.current;
      const readingOf = (previous: SessionReading) =>
        previous.session === session ? previous.reading : NOTHING_READ;
      setState((previous) => ({ session, reading: readingOf(previous), isDeriving: true }));
      const settle = (derivation: ConnectorInputSchemaDerivation) => {
        if (ask !== latestAsk.current) return;
        setState((previous) => ({
          session,
          reading: readingAfter({ previous: readingOf(previous), derivation }),
          isDeriving: false,
        }));
      };
      void host
        .agents()
        .deriveConnectorInputSchema(input)
        .then(settle, () => settle(UNANSWERED_DERIVATION));
    },
    [host, projectId, session],
  );

  const isCurrent = state.session === session;
  return {
    derive,
    reading: isCurrent ? state.reading : NOTHING_READ,
    isDeriving: isCurrent && state.isDeriving,
  };
}

/**
 * `settle()` derives once the form holds the blocks a just-finished edit wrote: the code editor's
 * Save & Close writes its code and closes in one handler, so the closing render's form is stale.
 */
export function useDeriveWhenSettled({
  form,
  derive,
}: {
  form: ConnectorBlocks;
  derive: (blocks: ConnectorBlocks) => void;
}) {
  const [asked, setAsked] = useState(0);
  const answered = useRef(0);
  useEffect(() => {
    if (asked === answered.current) return;
    answered.current = asked;
    derive(form);
  }, [asked, form, derive]);
  return useCallback(() => setAsked((count) => count + 1), []);
}
