"""litellm costs about 250 MB at import, so an evaluator that never calls it must
not load it, and every litellm that does load must still be patched.

Each case runs in a fresh interpreter: the test process has long since
imported litellm, and what is checked here is the order of first imports.
"""

import subprocess
import sys
import textwrap

PATCHED = """
from langevals_core import litellm_patch
assert litellm_patch.originals, "litellm was imported but never patched"
assert litellm.completion is not litellm_patch.originals["completion"]
assert litellm.acompletion is not litellm_patch.originals["acompletion"]
assert litellm.embedding is not litellm_patch.originals["embedding"]
assert litellm.cost_calculator.completion_cost is not litellm_patch.originals["completion_cost"]
assert litellm.disable_aiohttp_transport is True
"""


def run_fresh(*parts: str) -> None:
    code = "\n".join(textwrap.dedent(part) for part in parts)
    result = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        timeout=300,
    )
    assert result.returncode == 0, result.stderr[-4000:]


# @scenario "An evaluator that never calls litellm starts without loading it"
def test_the_evaluator_base_loads_without_litellm():
    run_fresh(
        """
        import sys
        import langevals_core.base_evaluator
        import langevals_core.litellm_patch
        import langevals_core.model_pricing
        import langevals_core.token_budget
        import langevals_core.utils
        assert "litellm" not in sys.modules, "litellm was loaded by langevals_core"
        """
    )


# @scenario "litellm is patched whenever it loads"
def test_litellm_imported_after_the_evaluator_base_is_patched():
    run_fresh(
        """
        import langevals_core.base_evaluator
        import litellm
        """,
        PATCHED,
    )


# @scenario "litellm is patched whenever it loads"
def test_litellm_imported_before_the_evaluator_base_is_patched():
    run_fresh(
        """
        import litellm
        import langevals_core.base_evaluator
        """,
        PATCHED,
    )


# @scenario "litellm is patched whenever it loads"
def test_litellm_loaded_by_a_token_count_is_patched():
    run_fresh(
        """
        import sys
        import langevals_core.base_evaluator
        from langevals_core.token_budget import count_tokens
        assert "litellm" not in sys.modules
        assert count_tokens("gpt-4o", "hello world") > 0
        litellm = sys.modules["litellm"]
        """,
        PATCHED,
    )


# @scenario "The retry rules for litellm errors hold once litellm loads"
def test_a_failure_before_litellm_loads_earns_no_extra_attempt():
    run_fresh(
        """
        import sys
        from tenacity import Retrying, wait_none
        from langevals_core.base_evaluator import never_retried, stop_retrying
        calls = []
        def fail():
            calls.append(1)
            raise ConnectionError("refused")
        try:
            Retrying(stop=stop_retrying(1), wait=wait_none(), reraise=True)(fail)
        except ConnectionError:
            pass
        assert calls == [1], calls
        assert not never_retried(ConnectionError("refused"))
        assert "litellm" not in sys.modules
        """
    )


# @scenario "The retry rules for litellm errors hold once litellm loads"
def test_litellm_errors_keep_their_retry_rules_once_loaded():
    run_fresh(
        """
        import litellm
        from tenacity import Retrying, wait_none
        from langevals_core.base_evaluator import never_retried, stop_retrying
        calls = []
        def rate_limited():
            calls.append(1)
            raise litellm.RateLimitError("slow down", llm_provider="openai", model="gpt-4o")
        try:
            Retrying(stop=stop_retrying(1), wait=wait_none(), reraise=True)(rate_limited)
        except litellm.RateLimitError:
            pass
        assert calls == [1, 1], calls
        refused = litellm.BadRequestError("content policy", model="gpt-4o", llm_provider="openai")
        assert never_retried(refused)
        """
    )
