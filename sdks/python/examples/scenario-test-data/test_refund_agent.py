"""Test a support agent against a customer and order that the test creates.

The test data is plain JSON, written with the support app's own field names: one customer and one
order. Setup creates the customer, then the order for that customer, filling in each default, and
returns the records with their real ids. Teardown deletes in reverse and returns what it deleted.
A test that reads the data calls setup itself and teardown in a `finally` block, so the data is
deleted whether the test passes or fails.

Run it with `uv run --with pytest --with pytest-asyncio --with "langwatch-scenario>1.7.1" pytest`.
The `scenario` marker and `state=` need a `langwatch-scenario` release later than 1.7.1.
Set `OPENAI_API_KEY`: the simulated user and the judge call a model.
"""

from __future__ import annotations

import pytest
import scenario

import support_app

scenario.configure(default_model="openai/gpt-5-mini")

# The world this scenario tests: only the fields it cares about. A different world, such as a
# customer whose order is still in transit, is a different scenario with its own test data.
REFUND_CASE = {
    "customer": {"name": "Anna", "loyalty_tier": "gold"},
    "order": {"status": "delivered", "total": 49.90},
}

CUSTOMER_DEFAULTS = {"name": "Test Customer", "plan": "pro", "loyalty_tier": "standard"}
ORDER_DEFAULTS = {"status": "delivered", "total": 10.0}


def setup_test_data(case):
    """Create the customer, then its order, and return both with defaults and real ids filled in."""
    customer = support_app.create_customer(**{**CUSTOMER_DEFAULTS, **case["customer"]})
    try:
        order = support_app.create_order(
            **{**ORDER_DEFAULTS, **case["order"], "customer_id": customer["id"]}
        )
    except Exception:
        support_app.delete_customer(customer["id"])
        raise
    return {"customer": customer, "order": order}


def teardown_test_data(state):
    """Delete what setup created, the order first, and return how many of each it deleted."""
    support_app.delete_order(state["order"]["id"])
    support_app.delete_customer(state["customer"]["id"])
    return {"deleted": {"orders": 1, "customers": 1}}


@pytest.mark.scenario(
    name="refund for a delivered order", set_id="refunds", id="refund-delivered-order"
)
@pytest.mark.asyncio
async def test_agent_quotes_the_refund():
    # Created before `try`: a failed setup already deletes what it created.
    refund_case = setup_test_data(REFUND_CASE)
    try:
        customer_id = refund_case["customer"]["id"]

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
    finally:
        teardown_test_data(refund_case)


def test_setup_fills_defaults_and_links_the_order():
    state = setup_test_data(REFUND_CASE)
    try:
        assert state["customer"]["plan"] == "pro"
        assert state["order"]["customer_id"] == state["customer"]["id"]
    finally:
        teardown_test_data(state)


def test_teardown_deletes_in_reverse_and_counts():
    before = support_app.record_count()
    state = setup_test_data(REFUND_CASE)
    assert support_app.record_count() == before + 2

    assert teardown_test_data(state) == {"deleted": {"orders": 1, "customers": 1}}
    assert support_app.record_count() == before


def test_a_failed_setup_removes_what_it_created():
    before = support_app.record_count()
    # The customer is created, then the order fails: the app has no "amount" field.
    broken = {"customer": {"name": "Anna"}, "order": {"amount": 49.90}}

    with pytest.raises(TypeError):
        setup_test_data(broken)

    assert support_app.record_count() == before
