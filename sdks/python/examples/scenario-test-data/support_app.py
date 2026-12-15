"""A tiny in-memory support app: a customer API and an agent that quotes refunds.

Stands in for your own service so the example runs with no external system.
"""

from __future__ import annotations

import uuid

_customers: dict[str, dict] = {}
_orders: dict[str, dict] = {}


def create_customer(name: str, plan: str, loyalty_tier: str = "standard") -> dict:
    customer = {
        "id": f"cus_{uuid.uuid4().hex[:8]}",
        "name": name,
        "plan": plan,
        "loyalty_tier": loyalty_tier,
    }
    _customers[customer["id"]] = customer
    return customer


def create_order(customer_id: str, status: str, total: float) -> dict:
    if customer_id not in _customers:
        raise KeyError(customer_id)
    order = {
        "id": f"ord_{uuid.uuid4().hex[:8]}",
        "customer_id": customer_id,
        "status": status,
        "total": total,
    }
    _orders[order["id"]] = order
    return order


def delete_order(order_id: str) -> None:
    _orders.pop(order_id, None)


def delete_customer(customer_id: str) -> None:
    _customers.pop(customer_id, None)


def list_orders(customer_id: str) -> list[dict]:
    return [o for o in _orders.values() if o["customer_id"] == customer_id]


def record_count() -> int:
    return len(_customers) + len(_orders)


def support_agent(messages: list[dict], customer_id: str) -> str:
    """Quote a refund for the customer's latest order, from the app's own data."""
    orders = list_orders(customer_id)
    if not orders:
        return "I can't find any orders on your account."
    order = orders[-1]
    if order["status"] == "delivered":
        return f"Order {order['id']} was delivered. I can refund ${order['total']:.2f}."
    return f"Order {order['id']} is {order['status']}, so it can't be refunded yet."
