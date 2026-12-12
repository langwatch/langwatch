# Typed Scenario Connector blocks (ADR-226): run parameters read from a block's
# `Code.__call__`, validated when the block runs, and derived into one input
# schema when the connector is saved.
#
# See modules/agent/specs/scenario-connector-agent.feature

import json
import re
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from langwatch.agent._connector_block import derive_connector_schema
from langwatch.agent.schema import input_schema_hash

RULES_FILE = (
    Path(__file__).resolve().parents[4]
    / "apps/scenario-child/src/rules/connector-block.rules.ts"
)

TYPED_SETUP = """from typing import Literal


class Code:
    def __call__(self, input: dict, tier: Literal["free", "gold"] = "free"):
        return {"state": {"tier": tier}}
"""

UNIMPORTED = """class Who(BaseModel):
    name: str = Field(default="Ada")


class Code:
    def __call__(self, input: dict, tier: Literal["free", "gold"] = "free"):
        return {"state": {"tier": tier, "name": Who().name}}
"""

UNTYPED = """class Code:
    def __call__(self, input: dict):
        return {"state": {"params": input["params"]}}
"""


def typed_block_suffix() -> str:
    """The Python scenario-child appends to every block, read from where it is sent."""
    if not RULES_FILE.exists():
        pytest.skip("runs inside the monorepo, beside apps/scenario-child")
    source = RULES_FILE.read_text()
    match = re.search(r"export const TYPED_BLOCK_SUFFIX = `(.*?)`;", source, re.DOTALL)
    assert match, "TYPED_BLOCK_SUFFIX is not in connector-block.rules.ts"
    return match.group(1)


def block_prelude() -> str:
    """The one line of imports scenario-child puts ahead of every block."""
    if not RULES_FILE.exists():
        pytest.skip("runs inside the monorepo, beside apps/scenario-child")
    match = re.search(
        r'export const BLOCK_PRELUDE =\s*"(.*?)";', RULES_FILE.read_text(), re.DOTALL
    )
    assert match, "BLOCK_PRELUDE is not in connector-block.rules.ts"
    return match.group(1)


def run_block(code: str, params: dict[str, Any]) -> dict[str, Any]:
    """Runs a block the way the code runner does: the prelude, its code, then the suffix, then
    the first class with its own `__call__`, called with `input`."""
    scope: dict[str, Any] = {"__name__": "__user_code__"}
    if params:
        scope["params"] = SimpleNamespace(**params)
    exec(  # noqa: S102 — runs a block as the code runner does
        compile(
            f"{block_prelude()}\n{code}{typed_block_suffix()}", "<code-block>", "exec"
        ),
        scope,
    )
    entry = next(
        value
        for value in scope.values()
        if isinstance(value, type) and "__call__" in value.__dict__
    )
    return entry()(input={"kind": "setup", "params": params})


class TestTypedBlockAtRunTime:
    # @scenario "A typed block gets validated params"
    def test_passes_the_run_value_or_the_code_default_as_a_keyword(self):
        assert run_block(TYPED_SETUP, {"tier": "gold"}) == {"state": {"tier": "gold"}}
        assert run_block(TYPED_SETUP, {}) == {"state": {"tier": "free"}}

    # @scenario "A wrong param value fails the block naming the field"
    def test_refuses_a_value_outside_the_annotation_naming_it(self):
        from langwatch.agent import AgentParameterInvalid

        with pytest.raises(AgentParameterInvalid, match="'tier'"):
            run_block(TYPED_SETUP, {"tier": "platinum"})

    # @scenario "An untyped block runs as before"
    def test_leaves_an_untyped_block_as_written_without_the_sdk(self, monkeypatch):
        # A None entry makes any import of the module raise ImportError.
        monkeypatch.setitem(sys.modules, "langwatch.agent._connector_block", None)

        assert run_block(UNTYPED, {"tier": "gold"}) == {
            "state": {"params": {"tier": "gold"}}
        }

    # @scenario "A block can use Literal and BaseModel without importing them"
    def test_a_block_runs_with_the_typing_and_pydantic_names_unimported(self):
        assert run_block(UNIMPORTED, {"tier": "gold"}) == {
            "state": {"tier": "gold", "name": "Ada"}
        }
        from langwatch.agent import AgentParameterInvalid

        with pytest.raises(AgentParameterInvalid, match="'tier'"):
            run_block(UNIMPORTED, {"tier": "platinum"})


SETUP = """class Code:
    def __call__(self, input: dict, tier: str = "free"):
        return {}
"""

CALL = """class Code:
    def __call__(self, input: dict, tier: str = "free", retries: int = 2):
        return {"reply": "hi"}
"""


class TestDeriveConnectorSchema:
    # @scenario "Saving typed blocks stores the merged schema"
    def test_merges_the_blocks_parameters_into_one_schema(self):
        derived = derive_connector_schema(
            [{"kind": "setup", "code": SETUP}, {"kind": "call", "code": CALL}]
        )

        schema = {
            "type": "object",
            "properties": {
                "tier": {"type": "string", "default": "free"},
                "retries": {"type": "integer", "default": 2},
            },
        }
        assert derived["inputSchema"] == schema
        assert derived["inputSchemaHash"] == input_schema_hash(schema)
        assert derived["usedBy"] == [
            {"name": "tier", "blocks": ["setup", "call"]},
            {"name": "retries", "blocks": ["call"]},
        ]
        assert set(derived["blocks"]) == {"setup", "call"}

    # @scenario "Saving typed blocks stores the merged schema"
    def test_merges_an_integer_and_a_number_as_a_number(self):
        derived = derive_connector_schema(
            [
                {
                    "kind": "setup",
                    "code": SETUP.replace('tier: str = "free"', "limit: int"),
                },
                {
                    "kind": "call",
                    "code": SETUP.replace('tier: str = "free"', "limit: float"),
                },
            ]
        )

        assert derived["inputSchema"]["properties"]["limit"] == {"type": "number"}
        assert derived["inputSchema"]["required"] == ["limit"]

    # @scenario "Conflicting types across blocks refuse the save"
    def test_names_the_parameter_and_both_blocks_when_types_differ(self):
        derived = derive_connector_schema(
            [
                {"kind": "setup", "code": SETUP.replace('str = "free"', "str")},
                {"kind": "call", "code": SETUP.replace('str = "free"', "bool")},
            ]
        )

        assert "inputSchema" not in derived
        assert derived["conflict"] == {
            "parameter": "tier",
            "blocks": ["setup", "call"],
            "reason": "is declared as string and as boolean",
        }

    # @scenario "Conflicting types across blocks refuse the save"
    def test_refuses_two_different_defaults(self):
        derived = derive_connector_schema(
            [
                {"kind": "setup", "code": SETUP},
                {"kind": "teardown", "code": SETUP.replace('"free"', '"gold"')},
            ]
        )

        assert derived["conflict"]["blocks"] == ["setup", "teardown"]
        assert "default" in derived["conflict"]["reason"]

    # @scenario "Code that doesn't parse shows its line"
    def test_names_the_block_and_line_of_a_syntax_error(self):
        broken = "class Code:\n    def __call__(self, input: dict):\n        return {\n"

        derived = derive_connector_schema(
            [{"kind": "setup", "code": SETUP}, {"kind": "call", "code": broken}]
        )

        assert "inputSchema" not in derived
        [error] = derived["errors"]
        assert error["block"] == "call"
        assert error["line"] == 3
        assert error["message"].startswith("SyntaxError")

    # @scenario "Code that doesn't parse shows its line"
    def test_names_the_line_where_importing_the_block_raised(self):
        raising = "import json\n\nraise RuntimeError('no')\n"

        [error] = derive_connector_schema([{"kind": "teardown", "code": raising}])[
            "errors"
        ]

        assert error == {"block": "teardown", "line": 3, "message": "RuntimeError: no"}

    # @scenario "A block can use Literal and BaseModel without importing them"
    def test_derives_a_block_that_imports_none_of_the_typing_names(self):
        derived = derive_connector_schema([{"kind": "setup", "code": UNIMPORTED}])

        assert derived["inputSchema"]["properties"] == {
            "tier": {"type": "string", "enum": ["free", "gold"], "default": "free"}
        }

    # @scenario "A block can use Literal and BaseModel without importing them"
    def test_reports_the_users_own_line_with_the_names_in_globals(self):
        [error] = derive_connector_schema(
            [{"kind": "call", "code": "import json\n\nMissing\n"}]
        )["errors"]

        assert error == {
            "block": "call",
            "line": 3,
            "message": "NameError: name 'Missing' is not defined",
        }

    # @scenario "A block can read secrets and params at import"
    def test_derives_a_block_that_reads_secrets_and_params_at_module_level(self):
        code = (
            "BASE_URL = secrets.SUPPORT_API_URL\n"
            "TOKEN = secrets['TOKEN']\n"
            "REGION = params.get('region')\n"
            "LABEL = f'{secrets.X}-{params.y}'\n"
            "AUTH = 'Bearer ' + secrets.TOKEN\n"
            "URL = secrets.URL + '/v1'\n"
            "NAMES = [n for n in secrets]\n"
            "D = dict(params)\n"
            "if hasattr(secrets, '__wrapped__'):\n"
            "    raise RuntimeError('dunder lookups must be refused')\n\n"
            "class Code:\n"
            "    def __call__(self, input: dict, tier: str = 'free'):\n"
            "        return {}\n"
        )

        derived = derive_connector_schema([{"kind": "call", "code": code}])

        assert "errors" not in derived
        assert derived["inputSchema"]["properties"] == {
            "tier": {"type": "string", "default": "free"}
        }

    # @scenario "A block can use Literal and BaseModel without importing them"
    def test_an_explicit_import_still_works(self):
        derived = derive_connector_schema([{"kind": "setup", "code": TYPED_SETUP}])

        assert derived["inputSchema"]["properties"]["tier"]["default"] == "free"

    # @scenario "A connector whose blocks take only input declares no inputs"
    def test_an_untyped_connector_derives_an_empty_schema(self):
        derived = derive_connector_schema(
            [{"kind": "call", "code": UNTYPED}, {"kind": "setup", "code": UNTYPED}]
        )

        assert derived["inputSchema"] == {"type": "object", "properties": {}}
        assert derived["usedBy"] == []

    # @scenario "The derive imports the blocks with no secrets, state or params"
    def test_never_calls_a_block(self):
        calls_out = "class Code:\n    def __call__(self, input: dict, n: int = 1):\n        raise SystemExit\n"

        derived = derive_connector_schema([{"kind": "call", "code": calls_out}])

        assert derived["inputSchema"]["properties"] == {
            "n": {"type": "integer", "default": 1}
        }


# What made one cold import of the SDK take 7 to 10 s: the generated REST client
# alone is some 6,000 modules, reached through prompts.
HEAVY_MODULES = (
    "opentelemetry",
    "liquid",
    "langwatch.generated",
    "langwatch.prompts",
    "langwatch.telemetry",
    "langwatch.agent.client",
)


class TestColdImport:
    # @scenario "Reading a typed block imports only the SDK's connector code"
    def test_importing_the_connector_block_skips_the_heavy_sdk(self):
        probe = (
            "import json, sys\n"
            "import langwatch.agent._connector_block\n"
            "print(json.dumps(sorted(sys.modules)))\n"
        )
        done = subprocess.run(
            [sys.executable, "-c", probe], capture_output=True, text=True, check=False
        )
        assert done.returncode == 0, done.stderr

        loaded = json.loads(done.stdout.splitlines()[-1])
        heavy = [
            name
            for name in loaded
            if any(
                name == root or name.startswith(f"{root}.") for root in HEAVY_MODULES
            )
        ]
        assert heavy == []
