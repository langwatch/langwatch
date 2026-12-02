"""PIIPseudonymizeMiddleware: a typed placeholder reaches the tool as typed."""

from typing import Any

import pytest

pytest.importorskip("langchain.agents")

from langchain.agents import create_agent
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.tools import tool
from pii_fake_server import FakePiiServer, FakeRestClient
from test_pii_langchain_middleware import SEEN, RecordingModel

from langwatch.pii import PiiSession
from langwatch.pii.langchain import PIIPseudonymizeMiddleware


def test_tool_gets_the_typed_text_not_the_other_persons_value():
    shipped: list[dict[str, Any]] = []

    @tool
    def ship(to: str, name: str) -> str:
        """Ship a parcel."""
        shipped.append({"to": to, "name": name})
        return "Shipped"

    model = RecordingModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "id": "call_1",
                        "name": "ship",
                        "args": {"to": "[ADDRESS_1_LITERAL]", "name": "[NAME_1]"},
                    }
                ],
            ),
            AIMessage(content="Shipped to [ADDRESS_1_LITERAL]."),
        ]
    )
    SEEN.clear()
    session = PiiSession(
        mapping={"[NAME_1]": "Alice Smith", "[ADDRESS_1]": "12 Main Street"},
        rest_api_client=FakeRestClient(FakePiiServer()),
    )
    agent = create_agent(
        model, tools=[ship], middleware=[PIIPseudonymizeMiddleware(session=session)]
    )

    state = agent.invoke(
        {"messages": [HumanMessage("I am Alice Smith, ship it to [ADDRESS_1]")]}
    )

    assert SEEN[0][-1].content == "I am [NAME_1], ship it to [ADDRESS_1_LITERAL]"
    assert shipped == [{"to": "[ADDRESS_1]", "name": "Alice Smith"}]
    assert state["messages"][-1].content == "Shipped to [ADDRESS_1]."
