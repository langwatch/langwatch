"""Test a support agent against a customer and order that the test creates from fixtures.

The fixtures are the data, written with the support app's own entity and field names and keyed
by entity type. An order links to its customer with an explicit {"$ref": "customers[0].id"}.
Setup creates each entity in order through the app's API, filling in each factory's defaults and
resolving refs to real ids, and returns the same shape. Teardown deletes in reverse and returns
what it deleted.

Run it with `uv run --with pytest --with pytest-asyncio --with "langwatch-scenario>1.7.1" pytest`.
The `scenario` marker and `state=` need a `langwatch-scenario` release later than 1.7.1.
Set `OPENAI_API_KEY`: the simulated user and the judge call a model.
"""

from __future__ import annotations

import re
from contextlib import contextmanager

import pytest
import scenario

import support_app

scenario.configure(default_model="openai/gpt-5-mini")

# The world this scenario tests: only the fields it cares about. A different world, such as a
# customer whose order is still in transit, is a different scenario with its own fixtures.
REFUND_CASE = {
    "customers": [{"name": "Anna", "loyalty_tier": "gold"}],
    "orders": [{"customer_id": {"$ref": "customers[0].id"}, "status": "delivered", "total": 49.90}],
}

# One factory per entity type, in dependency order: its create call and the defaults for the
# fields a fixture may leave out.
FACTORIES = {
    "customers": (
        support_app.create_customer,
        {"name": "Test Customer", "plan": "pro", "loyalty_tier": "standard"},
    ),
    "orders": (support_app.create_order, {"status": "delivered", "total": 10.0}),
}
DELETERS = {"customers": support_app.delete_customer, "orders": support_app.delete_order}

REF_PATH = re.compile(r"^(\w+)(?:\[(\d+)\])?\.(\w+)$")


def resolve(value, created):
    """Replace every {"$ref": "entity[index].field"} with that field of an entity created earlier."""
    if isinstance(value, dict):
        if set(value) == {"$ref"}:
            entity, index, field = REF_PATH.match(value["$ref"]).groups()
            target = created[entity]
            return (target[int(index)] if index is not None else target)[field]
        return {key: resolve(item, created) for key, item in value.items()}
    if isinstance(value, list):
        return [resolve(item, created) for item in value]
    return value


def setup_fixtures(fixtures):
    """Create every entity in order and return the fixtures with defaults and real ids filled in."""
    created = {}
    made = []  # (entity, id) in creation order, to undo a partial setup

    def create(entity, item):
        factory, defaults = FACTORIES[entity]
        body = {**defaults, **resolve(item, created)}
        record = factory(**body)
        made.append((entity, record["id"]))
        return {**body, "id": record["id"]}

    try:
        for entity, fixture in fixtures.items():
            if entity not in FACTORIES:
                raise ValueError(f"No factory for the entity type {entity!r}")
            if isinstance(fixture, list):
                created[entity] = []
                for item in fixture:
                    created[entity].append(create(entity, item))
            else:
                created[entity] = create(entity, fixture)
    except Exception:
        for entity, record_id in reversed(made):
            DELETERS[entity](record_id)
        raise
    return created


def teardown_fixtures(state):
    """Delete what setup created, in reverse order, and return how many of each it deleted."""
    deleted = {}
    for entity in reversed(list(FACTORIES)):
        fixture = state.get(entity)
        if not fixture:
            continue
        for item in reversed(fixture if isinstance(fixture, list) else [fixture]):
            DELETERS[entity](item["id"])
            deleted[entity] = deleted.get(entity, 0) + 1
    return {"deleted": deleted}


@contextmanager
def fixtures(spec):
    state = setup_fixtures(spec)
    try:
        yield state
    finally:
        teardown_fixtures(state)


@pytest.fixture
def refund_case():
    with fixtures(REFUND_CASE) as state:
        yield state


@pytest.mark.scenario(
    name="refund for a delivered order", set_id="refunds", id="refund-delivered-order"
)
@pytest.mark.asyncio
async def test_agent_quotes_the_refund(refund_case):
    customer_id = refund_case["customers"][0]["id"]

    class SupportAgent(scenario.AgentAdapter):
        async def call(self, input: scenario.AgentInput) -> scenario.AgentReturnTypes:
            return support_app.support_agent(input.messages, customer_id=customer_id)

    result = await scenario.run(
        name="refund for a delivered order",
        description="Anna, a gold customer, asks for a refund on her latest order.",
        agents=[
            SupportAgent(),
            scenario.UserSimulatorAgent(),
            scenario.JudgeAgent(
                criteria=["The agent quotes a refund of 49.90 for Anna's delivered order"]
            ),
        ],
        script=[scenario.user(), scenario.agent(), scenario.judge()],
        state=refund_case,
    )

    assert result.success


def test_setup_fills_defaults_and_resolves_refs():
    with fixtures(REFUND_CASE) as state:
        customer = state["customers"][0]
        assert customer["plan"] == "pro"
        assert state["orders"][0]["customer_id"] == customer["id"]


def test_teardown_deletes_in_reverse_and_counts():
    before = support_app.record_count()
    state = setup_fixtures(REFUND_CASE)
    assert support_app.record_count() == before + 2

    assert teardown_fixtures(state) == {"deleted": {"orders": 1, "customers": 1}}
    assert support_app.record_count() == before


def test_a_failed_setup_removes_what_it_created():
    before = support_app.record_count()
    broken = {"customers": [{"name": "Anna"}], "orders": [{"customer_id": "cus_missing"}]}

    with pytest.raises(KeyError):
        setup_fixtures(broken)

    assert support_app.record_count() == before
