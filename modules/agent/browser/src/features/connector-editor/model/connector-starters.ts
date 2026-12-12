/**
 * The code each block starts with, naming what the block is sent and what it must return.
 * @see apps/scenario-child/src/rules/connector-block.rules.ts (connectorBlockInput and the answers)
 */

import type { PythonField } from "../../../model/workflow/code/python-provider.shared.ts";

export type ConnectorBlockKind = "setup" | "call" | "teardown";

export const CALL_STARTER = `# No imports needed for Any, Literal, Optional, TypedDict (typing)
# or BaseModel, Field (pydantic).


class Message(TypedDict):
    role: str
    content: Any


class CallInput(TypedDict):
    message: str  # the user's message this turn
    # the whole conversation, this message included
    history: list[Message]
    state: dict  # the run's state
    params: dict  # the run's parameter values
    # the scenario's conversation id, the same for every block
    threadId: str
    # send it so a retried turn is not applied twice
    idempotencyKey: str


class Code:
    def __call__(self, input: CallInput):
        # A secret this agent names reads as secrets.NAME
        # Also return "state" to replace the run's state for later
        # turns, teardown and the judge.
        return {"reply": f"You said: {input['message']}"}
`;

export const SETUP_STARTER = `# No imports needed for Any, Literal, Optional, TypedDict (typing)
# or BaseModel, Field (pydantic).


class SetupInput(TypedDict):
    params: dict  # the run's parameter values
    # the scenario's conversation id, the same for every block
    threadId: str
    idempotencyKey: str


class Code:
    def __call__(self, input: SetupInput):
        # Runs once before the run. Make the test data it needs, for
        # example an account in your API, and return it as state:
        # {"state": {"accountId": ...}}. Call and teardown get that
        # state.
        # Run parameters are typed, defaulted arguments after input,
        # e.g. tier: Literal["free", "gold"] = "free".
        return {"state": {}}
`;

export const TEARDOWN_STARTER = `# No imports needed for Any, Literal, Optional, TypedDict (typing)
# or BaseModel, Field (pydantic).


class TeardownInput(TypedDict):
    state: dict  # the run's state: setup's, or a call's update
    params: dict  # the run's parameter values
    # the scenario's conversation id, the same for every block
    threadId: str
    idempotencyKey: str


class Code:
    def __call__(self, input: TeardownInput):
        # Runs once after the run. Remove what setup made.
        return {}
`;

export const STARTER_BY_KIND: Record<ConnectorBlockKind, string> = {
  call: CALL_STARTER,
  setup: SETUP_STARTER,
  teardown: TEARDOWN_STARTER,
};

/** Every block is called with one `input` dict (typed per block in its starter). */
export const BLOCK_INPUTS: readonly PythonField[] = [{ identifier: "input", type: "dict" }];

/** The keys the code editor warns about when a block's return leaves them out. */
export const BLOCK_OUTPUTS_BY_KIND: Record<ConnectorBlockKind, readonly PythonField[]> = {
  call: [{ identifier: "reply", type: "str" }],
  setup: [{ identifier: "state", type: "dict" }],
  teardown: [],
};

/**
 * True for a block that is blank or still the pass-through starter: it does nothing, so it is saved
 * as absent and a run skips its sandbox.
 */
export function isUntouchedBlock({ kind, code }: { kind: ConnectorBlockKind; code: string }) {
  const trimmed = code.trim();
  return trimmed === "" || (kind !== "call" && trimmed === STARTER_BY_KIND[kind].trim());
}
