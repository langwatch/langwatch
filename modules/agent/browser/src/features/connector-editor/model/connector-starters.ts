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
        # Also return "state" to replace the run's state for later turns and teardown, and
        # "changes", sentences on what this turn changed, shown under the turn; the judge does not read them.
        return {"reply": f"You said: {input['message']}"}
`;

export const SETUP_STARTER = `class Code:
    def __call__(self, input: dict):
        # Make the test data this run needs, for example an account in your API.
        # input["params"]: the run's parameters; an object or list value arrives as it was set.
        # "changes": what you made, in plain sentences; the judge and the simulated user read them.
        # "state": what the call and teardown blocks get; only they read it. Optional run-scoped "secrets".
        return {
            "changes": ["Created account acc_1 with loyalty tier gold"],
            "state": {"accountId": "acc_1"},
        }
`;

export const TEARDOWN_STARTER = `class Code:
    def __call__(self, input: dict):
        # Remove what setup made; input["state"] is the run's state (setup's, or a call's update).
        # "changes": what you removed, in plain sentences, shown on the run.
        return {"changes": [f"Deleted account {input['state'].get('accountId')}"]}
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
