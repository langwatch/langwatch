"""How the evaluators that judge through dspy reach the model.

By default dspy sends requests with its own HTTP client. That client skips
`langevals_core.litellm_patch`, which is where a call gets the request's own
credentials, the egress policy, the call timeout and its usage record. So every
dspy judge is built here, on the litellm engine.
"""

import dspy
from dspy.utils.exceptions import is_retryable_lm_error
from tenacity import (
    Retrying,
    retry_if_exception,
    stop_after_attempt,
    wait_exponential,
)

MODEL_CALL_ATTEMPTS = 4
RETRY_MAX_WAIT_SECONDS = 10


def judge_lm(model: str, **settings) -> dspy.LM:
    # dspy's own retries sleep for as long as the provider's Retry-After says,
    # with no upper bound, so `ask_judge` retries instead.
    return dspy.LM(
        model=model,
        engine="litellm",
        model_type="chat",
        num_retries=0,
        **settings,
    )


def ask_judge(
    signature: type[dspy.Signature], lm: dspy.LM, **inputs
) -> dspy.Prediction:
    predict = dspy.Predict(signature)
    predict.set_lm(lm)
    retryer = Retrying(
        retry=retry_if_exception(is_retryable_lm_error),
        stop=stop_after_attempt(MODEL_CALL_ATTEMPTS),
        wait=wait_exponential(multiplier=1, max=RETRY_MAX_WAIT_SECONDS),
        reraise=True,
    )
    # dspy's default prompt format changes between releases. Naming the adapter
    # keeps the prompt that existing scores were produced with.
    with dspy.context(adapter=dspy.ChatAdapter()):
        return retryer(predict, **inputs)
