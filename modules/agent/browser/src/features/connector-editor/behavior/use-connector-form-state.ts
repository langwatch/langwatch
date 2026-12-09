import { useCallback, useEffect, useRef, useState } from "react";

import {
  EMPTY_CONNECTOR_FORM,
  formFromAgent,
  type ConnectorForm,
} from "../model/connector-form.ts";

type SavedAgent = { name?: string | null; config?: unknown };

/**
 * Form fields, seeded once per drawer session: the saved agent, or the starters when new.
 * `onSeeded` hears a saved agent's form once it is seeded.
 */
export function useConnectorFormState(input: {
  agent: SavedAgent | null | undefined;
  agentId: string | undefined;
  isOpen: boolean;
  onSeeded?: (form: ConnectorForm) => void;
}) {
  const { agent, agentId, isOpen, onSeeded } = input;
  const [form, setForm] = useState<ConnectorForm>(EMPTY_CONNECTOR_FORM);
  const seededFor = useRef<string | undefined>(void 0);
  const identity = agentId ?? "new";

  useEffect(() => {
    if (!isOpen) {
      seededFor.current = void 0;
      return;
    }
    if (seededFor.current === identity) return;
    if (agentId && !agent) return;
    const seeded = agent ? formFromAgent(agent) : EMPTY_CONNECTOR_FORM;
    setForm(seeded);
    seededFor.current = identity;
    if (agent) onSeeded?.(seeded);
  }, [agent, agentId, identity, isOpen, onSeeded]);

  const change = useCallback((values: Partial<ConnectorForm>) => {
    setForm((previous) => ({ ...previous, ...values }));
  }, []);

  return { form, change };
}
