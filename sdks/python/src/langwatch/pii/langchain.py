"""LangChain v1 agent middleware that pseudonymizes PII around each model call.

The agent's state keeps the real values. Only the request sent to the model is
redacted, with numbered placeholders, and the model's answer is restored before
it reaches the state: tool calls run with real values and the final answer
reads with real values. Requires ``langchain>=1.0``.
"""

import json
from collections.abc import Callable
from typing import Any

from langchain.agents.middleware import AgentMiddleware, ModelRequest
from langchain_core.messages import AIMessage, BaseMessage

from ._session import PiiLevel, PiiSession, json_text_slots

_Slot = tuple[str, Callable[[str], None]]


def _message_slots(message: BaseMessage) -> list[_Slot]:
    slots: list[_Slot] = []

    if isinstance(message.content, str):
        if message.content:

            def set_content(value: str, message: BaseMessage = message) -> None:
                message.content = value

            slots.append((message.content, set_content))
    elif isinstance(message.content, list):
        for index, block in enumerate(message.content):
            if isinstance(block, str) and block:

                def set_item(value: str, content: list = message.content, index: int = index) -> None:
                    content[index] = value

                slots.append((block, set_item))
            elif (
                isinstance(block, dict)
                and block.get("type") == "text"
                and isinstance(block.get("text"), str)
                and block["text"]
            ):

                def set_text(value: str, block: dict = block) -> None:
                    block["text"] = value

                slots.append((block["text"], set_text))
            elif isinstance(block, dict) and block.get("type") in ("tool_use", "tool_call"):
                key = "input" if isinstance(block.get("input"), dict) else "args"
                if isinstance(block.get(key), dict):

                    def set_input(value: str, block: dict = block, key: str = key) -> None:
                        block[key] = json.loads(value)

                    slots.extend(
                        json_text_slots(json.dumps(block[key], ensure_ascii=False), set_input)
                    )

    if isinstance(message, AIMessage):
        for tool_call in message.tool_calls:

            def set_args(value: str, tool_call: Any = tool_call) -> None:
                tool_call["args"] = json.loads(value)

            slots.extend(
                json_text_slots(json.dumps(tool_call["args"], ensure_ascii=False), set_args)
            )
    return slots


def _copy_messages(request: ModelRequest) -> tuple[list[BaseMessage], BaseMessage | None, list[_Slot]]:
    messages = [message.model_copy(deep=True) for message in request.messages]
    system = (
        request.system_message.model_copy(deep=True)
        if request.system_message is not None
        else None
    )
    slots: list[_Slot] = []
    for message in ([system] if system is not None else []) + messages:
        slots.extend(_message_slots(message))
    return messages, system, slots


def _override(request: ModelRequest, messages: list[BaseMessage], system: BaseMessage | None) -> ModelRequest:
    if system is not None:
        return request.override(messages=messages, system_message=system)
    return request.override(messages=messages)


class PIIPseudonymizeMiddleware(AgentMiddleware):
    """Redacts PII with numbered placeholders before every model call and
    restores the real values in the model's answer.

    ::

        from langchain.agents import create_agent
        from langwatch.pii.langchain import PIIPseudonymizeMiddleware

        agent = create_agent(
            "openai:gpt-5-mini",
            tools=[send_email],
            middleware=[PIIPseudonymizeMiddleware()],
        )

    One middleware keeps one mapping. Build the agent per conversation, or
    pass the conversation's ``session``, to keep conversations apart.
    """

    def __init__(
        self,
        *,
        session: PiiSession | None = None,
        level: PiiLevel = "strict",
    ) -> None:
        super().__init__()
        self.session = session or PiiSession(level=level)

    @property
    def name(self) -> str:
        return "PIIPseudonymizeMiddleware"

    def _restore_result(self, result: Any, mapping_id: str | None) -> Any:
        if isinstance(result, BaseMessage):
            return self._restore_message(result, mapping_id)
        inner = getattr(result, "model_response", None)
        if inner is not None:
            self._restore_result(inner, mapping_id)
            return result
        messages = getattr(result, "result", None)
        if isinstance(messages, list):
            result.result = [self._restore_result(message, mapping_id) for message in messages]
        return result

    def _restore_message(self, message: BaseMessage, mapping_id: str | None) -> BaseMessage:
        restored = message.model_copy(deep=True)
        restored.content = self.session.restore(restored.content, mapping_id=mapping_id)
        if isinstance(restored.content, str) and isinstance(message.content, str):
            self.session.remember(restored.content, message.content)
        if isinstance(restored, AIMessage):
            for tool_call in restored.tool_calls:
                raw_args = tool_call["args"]
                tool_call["args"] = self.session.restore(raw_args, mapping_id=mapping_id)
                self.session.remember(
                    json.dumps(tool_call["args"], ensure_ascii=False),
                    json.dumps(raw_args, ensure_ascii=False),
                )
        return restored

    def wrap_model_call(self, request: ModelRequest, handler: Callable[[ModelRequest], Any]) -> Any:
        messages, system, slots = _copy_messages(request)
        redacted = self.session.redact_texts([text for text, _ in slots])
        for (_, set_value), text in zip(slots, redacted):
            set_value(text)
        mapping_id = self.session.mapping_id
        return self._restore_result(handler(_override(request, messages, system)), mapping_id)

    async def awrap_model_call(self, request: ModelRequest, handler: Callable[[ModelRequest], Any]) -> Any:
        messages, system, slots = _copy_messages(request)
        redacted = await self.session.aredact_texts([text for text, _ in slots])
        for (_, set_value), text in zip(slots, redacted):
            set_value(text)
        mapping_id = self.session.mapping_id
        return self._restore_result(
            await handler(_override(request, messages, system)), mapping_id
        )


__all__ = ["PIIPseudonymizeMiddleware"]
