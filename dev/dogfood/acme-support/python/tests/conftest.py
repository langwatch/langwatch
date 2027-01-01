"""Shared fixtures for the scenario tests: a fresh order store, and a record
of every refund_order call the agent makes."""

from __future__ import annotations

from dataclasses import dataclass

import pytest

from app import agent
from app.accounts import ACCOUNTS, refund_order


@dataclass
class RefundCall:
    arguments: dict
    result: dict


@pytest.fixture(autouse=True)
def fresh_orders() -> None:
    """Every test starts with no refunds, so a rerun cannot hit amount_above_order_total."""
    for account in ACCOUNTS.values():
        for order in account.orders.values():
            order.refunded = 0.0


@pytest.fixture
def refund_calls(monkeypatch: pytest.MonkeyPatch) -> list[RefundCall]:
    """The real refund_order, wrapped so a test can see what the tool returned."""
    calls: list[RefundCall] = []

    def recording_refund_order(**arguments) -> dict:
        result = refund_order(**arguments)
        calls.append(RefundCall(arguments=arguments, result=result))
        return result

    monkeypatch.setattr(agent, "refund_order", recording_refund_order)
    return calls
