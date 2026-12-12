"""Connect the function that runs your agent to LangWatch Agent Testing.

    import langwatch

    @langwatch.connect_agent(name="support-agent")
    def support_agent(messages: list[langwatch.Message], plan: str = "free") -> str:
        ...

    langwatch.agent.serve()

See `dev/docs/adr/128-connected-agents.md` and `specs/python-sdk/agent-decorator.feature`.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .._lazy import lazy_attribute

if TYPE_CHECKING:
    from .client import AgentClient, default_client, serve
    from .decorator import (
        AgentCall,
        AgentReply,
        ConnectedAgent,
        ScenarioRun,
        connect_agent,
    )
    from .protocol import PROTOCOL_VERSION, Message
    from .schema import AgentParameterInvalid, AgentReplyInvalid, Param

# Resolved on first use: the code sandbox imports `._connector_block` cold for
# every block it runs, and `.client` pulls in httpx and OpenTelemetry.
_LAZY_ATTRIBUTES = {
    "AgentClient": ".client",
    "default_client": ".client",
    "serve": ".client",
    "AgentCall": ".decorator",
    "AgentReply": ".decorator",
    "ConnectedAgent": ".decorator",
    "ScenarioRun": ".decorator",
    "connect_agent": ".decorator",
    "PROTOCOL_VERSION": ".protocol",
    "Message": ".protocol",
    "AgentParameterInvalid": ".schema",
    "AgentReplyInvalid": ".schema",
    "Param": ".schema",
}


def __getattr__(name: str) -> Any:
    return lazy_attribute(
        package=__name__, namespace=globals(), attributes=_LAZY_ATTRIBUTES, name=name
    )


__all__ = [
    "PROTOCOL_VERSION",
    "AgentCall",
    "AgentClient",
    "AgentParameterInvalid",
    "AgentReply",
    "AgentReplyInvalid",
    "ConnectedAgent",
    "Message",
    "Param",
    "ScenarioRun",
    "connect_agent",
    "default_client",
    "serve",
]
