# Scenario test data example

A pytest fixture that creates a customer and an order through an in-memory support app, passes them to a scenario and deletes them afterwards. The matching guide is the cookbook "Test an Agent Fully in Code".

The test data is written as fixtures, keyed by entity type, with the app's own field names:

```python
REFUND_CASE = {
    "customers": [{"name": "Anna", "loyalty_tier": "gold"}],
    "orders": [{"customer_id": {"$ref": "customers[0].id"}, "status": "delivered", "total": 49.90}],
}
```

Setup creates each entity in order, fills in each factory's defaults, resolves every `{"$ref": ...}` to the real id and returns the same shape. Teardown deletes in reverse order and returns what it deleted, for example `{"deleted": {"orders": 1, "customers": 1}}`.

## Files

- `support_app.py`: the fake customer API and the agent that quotes refunds.
- `test_refund_agent.py`: the fixtures, the factories, the `$ref` resolver, setup and teardown, the scenario test, and tests that setup fills defaults and ids, that teardown deletes in reverse, and that a failed setup leaves no records.

## Run it

```bash
export OPENAI_API_KEY=...
uv run --with pytest --with pytest-asyncio --with "langwatch-scenario>1.7.1" pytest
```

This needs the release after 1.7.1: `uv run --with langwatch-scenario` alone installs 1.7.1, which lacks `state=`. The three tests without a scenario run need no API key.
