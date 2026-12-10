from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.register_connected_agent_instance_body_agents_item_hooks import (
        RegisterConnectedAgentInstanceBodyAgentsItemHooks,
    )
    from ..models.register_connected_agent_instance_body_agents_item_input_schema import (
        RegisterConnectedAgentInstanceBodyAgentsItemInputSchema,
    )
    from ..models.register_connected_agent_instance_body_agents_item_parameters import (
        RegisterConnectedAgentInstanceBodyAgentsItemParameters,
    )


T = TypeVar("T", bound="RegisterConnectedAgentInstanceBodyAgentsItem")


@_attrs_define
class RegisterConnectedAgentInstanceBodyAgentsItem:
    """
    Attributes:
        name (str):
        environment (str):
        parameters (RegisterConnectedAgentInstanceBodyAgentsItemParameters | Unset):
        concurrency (int | Unset):
        timeout_ms (int | Unset):
        sticky (bool | Unset):
        hooks (RegisterConnectedAgentInstanceBodyAgentsItemHooks | Unset):
        input_schema (RegisterConnectedAgentInstanceBodyAgentsItemInputSchema | Unset):
        input_schema_hash (str | Unset):
    """

    name: str
    environment: str
    parameters: RegisterConnectedAgentInstanceBodyAgentsItemParameters | Unset = UNSET
    concurrency: int | Unset = UNSET
    timeout_ms: int | Unset = UNSET
    sticky: bool | Unset = UNSET
    hooks: RegisterConnectedAgentInstanceBodyAgentsItemHooks | Unset = UNSET
    input_schema: RegisterConnectedAgentInstanceBodyAgentsItemInputSchema | Unset = UNSET
    input_schema_hash: str | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        name = self.name

        environment = self.environment

        parameters: dict[str, Any] | Unset = UNSET
        if not isinstance(self.parameters, Unset):
            parameters = self.parameters.to_dict()

        concurrency = self.concurrency

        timeout_ms = self.timeout_ms

        sticky = self.sticky

        hooks: dict[str, Any] | Unset = UNSET
        if not isinstance(self.hooks, Unset):
            hooks = self.hooks.to_dict()

        input_schema: dict[str, Any] | Unset = UNSET
        if not isinstance(self.input_schema, Unset):
            input_schema = self.input_schema.to_dict()

        input_schema_hash = self.input_schema_hash

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "name": name,
                "environment": environment,
            }
        )
        if parameters is not UNSET:
            field_dict["parameters"] = parameters
        if concurrency is not UNSET:
            field_dict["concurrency"] = concurrency
        if timeout_ms is not UNSET:
            field_dict["timeoutMs"] = timeout_ms
        if sticky is not UNSET:
            field_dict["sticky"] = sticky
        if hooks is not UNSET:
            field_dict["hooks"] = hooks
        if input_schema is not UNSET:
            field_dict["inputSchema"] = input_schema
        if input_schema_hash is not UNSET:
            field_dict["inputSchemaHash"] = input_schema_hash

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.register_connected_agent_instance_body_agents_item_hooks import (
            RegisterConnectedAgentInstanceBodyAgentsItemHooks,
        )
        from ..models.register_connected_agent_instance_body_agents_item_input_schema import (
            RegisterConnectedAgentInstanceBodyAgentsItemInputSchema,
        )
        from ..models.register_connected_agent_instance_body_agents_item_parameters import (
            RegisterConnectedAgentInstanceBodyAgentsItemParameters,
        )

        d = dict(src_dict)
        name = d.pop("name")

        environment = d.pop("environment")

        _parameters = d.pop("parameters", UNSET)
        parameters: RegisterConnectedAgentInstanceBodyAgentsItemParameters | Unset
        if isinstance(_parameters, Unset):
            parameters = UNSET
        else:
            parameters = RegisterConnectedAgentInstanceBodyAgentsItemParameters.from_dict(_parameters)

        concurrency = d.pop("concurrency", UNSET)

        timeout_ms = d.pop("timeoutMs", UNSET)

        sticky = d.pop("sticky", UNSET)

        _hooks = d.pop("hooks", UNSET)
        hooks: RegisterConnectedAgentInstanceBodyAgentsItemHooks | Unset
        if isinstance(_hooks, Unset):
            hooks = UNSET
        else:
            hooks = RegisterConnectedAgentInstanceBodyAgentsItemHooks.from_dict(_hooks)

        _input_schema = d.pop("inputSchema", UNSET)
        input_schema: RegisterConnectedAgentInstanceBodyAgentsItemInputSchema | Unset
        if isinstance(_input_schema, Unset):
            input_schema = UNSET
        else:
            input_schema = RegisterConnectedAgentInstanceBodyAgentsItemInputSchema.from_dict(_input_schema)

        input_schema_hash = d.pop("inputSchemaHash", UNSET)

        register_connected_agent_instance_body_agents_item = cls(
            name=name,
            environment=environment,
            parameters=parameters,
            concurrency=concurrency,
            timeout_ms=timeout_ms,
            sticky=sticky,
            hooks=hooks,
            input_schema=input_schema,
            input_schema_hash=input_schema_hash,
        )

        register_connected_agent_instance_body_agents_item.additional_properties = d
        return register_connected_agent_instance_body_agents_item

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
