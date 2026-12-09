/**
 * The code each block starts with, naming what the block is sent and what it must return.
 * @see apps/scenario-child/src/rules/connector-block.rules.ts (connectorBlockInput and the answers)
 */

import type { PythonField } from "../../../model/workflow/code/python-provider.shared.ts";

export type ConnectorBlockKind = "setup" | "call" | "teardown";

export const CALL_STARTER = `class Code:
    def __call__(self, input: dict):
        # input["message"]: the user's message this turn
        # input["history"]: the whole conversation, this message included, each {"role": ..., "content": ...}
        # input["state"]: the run's state
        # input["threadId"]: the scenario's conversation id, the same for every block of the run
        # input["idempotencyKey"]: send it so a retried turn is not applied twice
        # A secret this agent names reads as secrets.NAME
        # Also return "state" to replace the run's state for later turns, teardown and the judge.
        return {"reply": f"You said: {input['message']}"}
`;

export const SETUP_STARTER = `from typing import Literal


class Code:
    def __call__(self, input: dict, tier: Literal["free", "gold"] = "free"):
        # Make the test data this run needs, for example an account in your API.
        # Each argument after input is a run parameter: typed and defaulted here, set per scenario.
        # Return the state the call and teardown blocks get, and optional run-scoped secrets.
        return {"state": {"accountId": "acc_1", "tier": tier}}
`;

export const TEARDOWN_STARTER = `class Code:
    def __call__(self, input: dict):
        # Remove what setup made; input["state"] is the run's state (setup's, or a call's update).
        return {}
`;

export const STARTER_BY_KIND: Record<ConnectorBlockKind, string> = {
  call: CALL_STARTER,
  setup: SETUP_STARTER,
  teardown: TEARDOWN_STARTER,
};

/** Every block is called with one `input` dict. */
export const BLOCK_INPUTS: readonly PythonField[] = [{ identifier: "input", type: "dict" }];

/** The keys the code editor warns about when a block's return leaves them out. */
export const BLOCK_OUTPUTS_BY_KIND: Record<ConnectorBlockKind, readonly PythonField[]> = {
  call: [{ identifier: "reply", type: "str" }],
  setup: [{ identifier: "state", type: "dict" }],
  teardown: [],
};
