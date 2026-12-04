"""PIIPseudonymizeMiddleware inside a real LangChain v1 agent.

The model is a scripted fake that records what it received, so the test
checks that the model saw only placeholders while the tool and the final
state saw real values.
"""

from typing import Any

import pytest

pytest.importorskip("langchain.agents")

from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.tools import tool
from pii_fake_server import FakePiiServer, FakeRestClient

from langwatch.pii import PiiSession
from langwatch.pii.langchain import PIIPseudonymizeMiddleware

SEEN: list[list[Any]] = []


class RecordingModel(FakeMessagesListChatModel):

    def bind_tools(self, tools: Any, **kwargs: Any) -> "RecordingModel":
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        SEEN.append([message.model_copy(deep=True) for message in messages])
        return super()._generate(messages, stop=stop, run_manager=run_manager, **kwargs)


def test_agent_tool_and_answer_see_real_values_model_sees_placeholders():
    sent: list[dict] = []

    @tool
    def send_email(to: str, name: str) -> str:
        """Send a welcome email."""
        sent.append({"to": to, "name": name})
        return f"Sent to {to}"

    model = RecordingModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {"id": "call_1", "name": "send_email", "args": {"to": "[EMAIL_1]", "name": "[NAME_1]"}}
                ],
            ),
            AIMessage(content="Done, [NAME_1] got the mail."),
        ]
    )
    SEEN.clear()
    session = PiiSession(rest_api_client=FakeRestClient(FakePiiServer()))
    agent = create_agent(
        model,
        tools=[send_email],
        system_prompt="You send emails.",
        middleware=[PIIPseudonymizeMiddleware(session=session)],
    )

    state = agent.invoke(
        {"messages": [HumanMessage("Welcome Alice Smith, alice@acme.com")]}
    )

    assert sent == [{"to": "alice@acme.com", "name": "Alice Smith"}]
    assert state["messages"][-1].content == "Done, Alice Smith got the mail."
    assert state["messages"][0].content == "Welcome Alice Smith, alice@acme.com"

    for call in SEEN:
        text = " ".join(str(message.content) + str(getattr(message, "tool_calls", "")) for message in call)
        assert "Alice Smith" not in text
        assert "alice@acme.com" not in text
    assert SEEN[0][-1].content == "Welcome [NAME_1], [EMAIL_1]"
    assert SEEN[1][-1].content == "Sent to [EMAIL_1]"
