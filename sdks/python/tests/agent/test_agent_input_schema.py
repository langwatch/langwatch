# The input schema connect_agent registers (ADR-226, slice 2): one JSON Schema
# object built from the declared parameters, its hash, the caps it is checked
# against before register, and the defaults the SDK fills.
#
# See modules/agent/specs/agent-input-schema.feature

import asyncio
import hashlib
import json
import logging
import re
from typing import Any

import pytest
from pydantic import BaseModel, Field

from langwatch.agent import AgentCall, ConnectedAgent
from langwatch.agent import client as client_module
from langwatch.agent.schema import input_schema_hash, input_schema_problem


@pytest.fixture(autouse=True)
def isolated_default_client(monkeypatch):
    """Decoration registers with the default client; keep it off the network."""
    monkeypatch.delenv("LANGWATCH_API_KEY", raising=False)
    client_module._reset_default_client_for_tests()
    yield
    client_module._reset_default_client_for_tests()


class Address(BaseModel):
    city: str


class User(BaseModel):
    tier: str = "free"
    address: Address | None = None


class Node(BaseModel):
    name: str
    children: list["Node"] = Field(default_factory=list)


class Account(BaseModel):
    tier: str
    email: str = Field(default_factory=lambda: "test@example.com")


def references(node: Any) -> list[str]:
    """Every `$ref` string under a node."""
    if isinstance(node, list):
        return [ref for item in node for ref in references(item)]
    if not isinstance(node, dict):
        return []
    own = [node["$ref"]] if isinstance(node.get("$ref"), str) else []
    return own + [
        ref for key, child in node.items() if key != "$ref" for ref in references(child)
    ]


# @scenario "The Python SDK registers the function's parameters as the input schema"
def test_registration_carries_the_parameters_as_an_input_schema_and_its_hash():
    def agent(messages, region: str, plan: str = "free", retries: int = 3):
        return "ok"

    frame = ConnectedAgent(
        agent, name="support", environment="development"
    ).registration()

    expected = {
        "type": "object",
        "properties": {
            "region": {"type": "string"},
            "plan": {"type": "string", "default": "free"},
            "retries": {"type": "integer", "default": 3},
        },
        "required": ["region"],
    }
    canonical = json.dumps(expected, sort_keys=True, separators=(",", ":"))
    assert frame["inputSchema"] == expected
    assert frame["inputSchemaHash"] == (
        "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    )
    assert frame["parameters"] == expected


# @scenario "A pydantic model parameter sits once in the input schema's $defs"
def test_a_shared_model_sits_once_in_the_root_defs():
    def agent(messages, owner: User | None = None, users: list[User] | None = None):
        return "ok"

    schema = ConnectedAgent(agent, name="crm", environment="development").input_schema
    assert schema is not None

    assert set(schema["$defs"]) == {"User", "Address"}
    assert "#/$defs/User" in references(schema["properties"]["owner"])
    assert "#/$defs/User" in references(schema["properties"]["users"])
    assert "#/$defs/Address" in references(schema["$defs"]["User"])
    assert '"$defs":' not in json.dumps(schema["properties"])
    for ref in references(schema):
        assert ref.startswith("#/$defs/")
        assert ref.removeprefix("#/$defs/") in schema["$defs"]
    assert schema["properties"]["owner"]["default"] is None


# @scenario "A hook's keyword parameters join the input schema"
def test_a_hook_parameter_is_a_property_of_the_input_schema():
    def agent(messages, plan: str = "free"):
        return "ok"

    connected = ConnectedAgent(agent, name="shop", environment="development")

    @connected.scenario.setup
    def setup(run, seed_users: int = 2):
        return {}

    properties = connected.registration()["inputSchema"]["properties"]
    assert properties["seed_users"] == {"type": "integer", "default": 2}
    assert properties["plan"] == {"type": "string", "default": "free"}


# @scenario "The input schema hash does not depend on key order"
def test_the_hash_ignores_key_order_and_follows_content():
    first = {
        "type": "object",
        "properties": {"plan": {"type": "string", "default": "free"}},
    }
    reordered = {
        "properties": {"plan": {"default": "free", "type": "string"}},
        "type": "object",
    }
    grown = {
        "type": "object",
        "properties": {
            "plan": {"type": "string", "default": "free"},
            "region": {"type": "string"},
        },
    }

    assert re.fullmatch(r"sha256:[0-9a-f]{64}", input_schema_hash(first))
    assert input_schema_hash(first) == input_schema_hash(reordered)
    assert input_schema_hash(first) != input_schema_hash(grown)


# @scenario "An input schema register would refuse is left out with a warning"
def test_a_recursive_model_leaves_the_input_schema_out_with_one_warning(caplog):
    caplog.set_level(logging.WARNING, logger="langwatch.agent")

    def agent(messages, tree: Node | None = None):
        return "ok"

    connected = ConnectedAgent(agent, name="tree-agent", environment="development")
    frame = connected.registration()

    assert "inputSchema" not in frame
    assert "inputSchemaHash" not in frame
    assert "tree" in frame["parameters"]["properties"]
    warnings = [
        record.getMessage()
        for record in caplog.records
        if "without an input schema" in record.getMessage()
    ]
    assert len(warnings) == 1
    assert "tree-agent" in warnings[0]
    assert "refers to itself at #/$defs/Node" in warnings[0]


# @scenario "An input schema register would refuse is left out with a warning"
def test_an_oversized_schema_is_left_out():
    def agent(messages):
        return "ok"

    parameters = {
        f"field_{index}": {"type": "string", "description": "x" * 1024}
        for index in range(70)
    }
    frame = ConnectedAgent(
        agent, name="wide", environment="development", parameters=parameters
    ).registration()

    assert "inputSchema" not in frame
    assert len(frame["parameters"]["properties"]) == 70


def test_the_caps_mirror_the_platform():
    cycle = {
        "type": "object",
        "properties": {"a": {"$ref": "#/$defs/A"}},
        "$defs": {
            "A": {"type": "object", "properties": {"b": {"$ref": "#/$defs/B"}}},
            "B": {"type": "array", "items": {"$ref": "#/$defs/A"}},
        },
    }
    deep: dict[str, Any] = {"type": "object"}
    for _ in range(70):
        deep = {"type": "object", "properties": {"next": deep}}
    shared = {
        "type": "object",
        "properties": {
            "users": {"type": "array", "items": {"$ref": "#/$defs/User"}},
            "owner": {"$ref": "#/$defs/User", "default": {"$ref": "users[0]"}},
        },
        "$defs": {
            "User": {"type": "object", "properties": {"tier": {"type": "string"}}}
        },
    }

    assert "refers to itself at #/$defs/A" in (input_schema_problem(cycle) or "")
    assert "refers to itself at #" in (
        input_schema_problem({"type": "object", "properties": {"me": {"$ref": "#"}}})
        or ""
    )
    assert "levels deep" in (input_schema_problem(deep) or "")
    assert input_schema_problem(shared) is None


# @scenario "The SDK fills an entity's declared defaults before the agent's code runs"
def test_setup_receives_the_entity_with_its_defaults_filled():
    def agent(messages):
        return "ok"

    connected = ConnectedAgent(agent, name="billing", environment="development")
    seen: dict[str, Any] = {}

    @connected.scenario.setup
    def setup(run, account: Account | None = None):
        seen["account"] = account
        return {}

    call = AgentCall(messages=[], parameters={"account": {"tier": "gold"}})
    asyncio.run(connected.answer("setup", call))

    assert seen["account"] == Account(tier="gold", email="test@example.com")
