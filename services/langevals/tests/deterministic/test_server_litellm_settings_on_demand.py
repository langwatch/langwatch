"""The server's litellm settings hold whenever litellm loads, before or after
the server: an evaluator that never calls litellm no longer loads it at start.

Runs in a fresh interpreter, since the test process has already loaded litellm.
"""

import os
import subprocess
import sys
import textwrap

SERVER_THEN_LITELLM = """
import sys
sys.argv = ["server.py", "--only", "openai"]
from langevals import server
import litellm
from langevals_core import litellm_patch
assert litellm.request_timeout == server.MODEL_TIMEOUT_SECONDS, litellm.request_timeout
assert litellm_patch.originals, "litellm was imported but never patched"
assert litellm.completion is not litellm_patch.originals["completion"]
"""


# @scenario "litellm is patched whenever it loads"
def test_litellm_loaded_after_the_server_gets_its_timeout_and_patch():
    result = subprocess.run(
        [sys.executable, "-c", textwrap.dedent(SERVER_THEN_LITELLM)],
        capture_output=True,
        text=True,
        timeout=300,
        env={**os.environ, "DISABLE_EVALUATORS_PRELOAD": "1", "LANGEVALS_MODEL_TIMEOUT": "17"},
    )
    assert result.returncode == 0, result.stderr[-4000:]
