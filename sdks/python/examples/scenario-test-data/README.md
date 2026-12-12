# Scenario test data example

A test that creates a customer and an order through an in-memory support app with a plain helper, passes them to a scenario and deletes them in a `finally` block, whether the test passes or fails. The matching guide is the cookbook "Test an Agent Fully in Code".

The test data is plain JSON with the app's own field names:

```python
REFUND_CASE = {
    "customer": {"name": "Anna", "loyalty_tier": "gold"},
    "order": {"status": "delivered", "total": 49.90},
}
```

Setup creates the customer, then the order for that customer, fills in the defaults and returns both records with their real ids. Teardown deletes the order, then the customer, and returns what it deleted, for example `{"deleted": {"orders": 1, "customers": 1}}`. The test calls setup before its `try` block, since a failed setup already deletes what it created, and teardown in its `finally` block.

## Files

- `support_app.py`: the fake customer API and the agent that quotes refunds.
- `test_refund_agent.py`: the test data, its defaults, setup and teardown, the scenario test, and tests that setup fills defaults and links the order, that teardown deletes in reverse, and that a failed setup leaves no records.

## Run it

```bash
export OPENAI_API_KEY=...
uv run --with pytest --with pytest-asyncio --with "langwatch-scenario>1.7.1" pytest
```

This needs the release after 1.7.1: `uv run --with langwatch-scenario` alone installs 1.7.1, which lacks `state=`. The three tests without a scenario run need no API key.
