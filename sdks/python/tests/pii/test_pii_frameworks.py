"""wrap_openai inside agent frameworks that take an OpenAI client.

A real ``AsyncOpenAI`` talks to a scripted chat completions endpoint over an
httpx mock transport, so the framework runs unmodified: it calls the tool
with real values while the model only ever receives placeholders.
Each test skips when its framework is not installed.
"""

import json
from typing import Any

import httpx
import pytest
from openai import AsyncOpenAI
from pii_fake_server import FakePiiServer, FakeRestClient

from langwatch.pii import PiiSession, wrap_openai

PROMPT = "Send a welcome mail to Alice Smith at alice@acme.com"


class ScriptedChatCompletions:
    """Answers a tool call first and a final text second, recording requests."""

    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.requests.append(body)
        has_tool_result = any(message.get("role") == "tool" for message in body["messages"])
        if not has_tool_result:
            tool_name = body["tools"][0]["function"]["name"]
            message: dict[str, Any] = {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {
                        "id": "call_1",
                        "type": "function",
                        "function": {
                            "name": tool_name,
                            "arguments": '{"to": "[EMAIL_1]", "name": "[NAME_1]"}',
                        },
                    }
                ],
            }
            finish = "tool_calls"
        else:
            message = {"role": "assistant", "content": "Done, [NAME_1] got the welcome mail."}
            finish = "stop"
        return httpx.Response(
            200,
            json={
                "id": "c1",
                "object": "chat.completion",
                "created": 0,
                "model": "test-model",
                "choices": [{"index": 0, "finish_reason": finish, "message": message}],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
            },
        )


def wrapped_client(model: ScriptedChatCompletions) -> Any:
    raw = AsyncOpenAI(
        api_key="sk-test",
        base_url="http://openai.test/v1",
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(model.handler)),
    )
    session = PiiSession(rest_api_client=FakeRestClient(FakePiiServer()))
    return wrap_openai(raw, session=session)


def assert_model_saw_only_placeholders(model: ScriptedChatCompletions) -> None:
    assert len(model.requests) == 2
    for request in model.requests:
        sent = json.dumps(request["messages"])
        assert "Alice Smith" not in sent
        assert "alice@acme.com" not in sent
    assert "[EMAIL_1]" in json.dumps(model.requests[1]["messages"])


@pytest.mark.asyncio
async def test_openai_agents_sdk():
    agents = pytest.importorskip("agents")
    model = ScriptedChatCompletions()
    sent: list[dict[str, str]] = []

    @agents.function_tool
    def send_email(to: str, name: str) -> str:
        """Send a welcome email."""
        sent.append({"to": to, "name": name})
        return f"Sent to {to}"

    agents.set_tracing_disabled(True)
    agent = agents.Agent(
        name="mailer",
        instructions="You send emails.",
        tools=[send_email],
        model=agents.OpenAIChatCompletionsModel(model="test-model", openai_client=wrapped_client(model)),
    )
    result = await agents.Runner.run(agent, PROMPT)

    assert sent == [{"to": "alice@acme.com", "name": "Alice Smith"}]
    assert result.final_output == "Done, Alice Smith got the welcome mail."
    assert_model_saw_only_placeholders(model)


@pytest.mark.asyncio
async def test_pydantic_ai():
    pydantic_ai = pytest.importorskip("pydantic_ai")
    OpenAIChatModel = pytest.importorskip("pydantic_ai.models.openai", exc_type=ImportError).OpenAIChatModel
    OpenAIProvider = pytest.importorskip("pydantic_ai.providers.openai", exc_type=ImportError).OpenAIProvider

    model = ScriptedChatCompletions()
    sent: list[dict[str, str]] = []
    agent = pydantic_ai.Agent(
        OpenAIChatModel("test-model", provider=OpenAIProvider(openai_client=wrapped_client(model))),
        instructions="You send emails.",
    )

    @agent.tool_plain
    def send_email(to: str, name: str) -> str:
        """Send a welcome email."""
        sent.append({"to": to, "name": name})
        return f"Sent to {to}"

    result = await agent.run(PROMPT)

    assert sent == [{"to": "alice@acme.com", "name": "Alice Smith"}]
    assert result.output == "Done, Alice Smith got the welcome mail."
    assert_model_saw_only_placeholders(model)
