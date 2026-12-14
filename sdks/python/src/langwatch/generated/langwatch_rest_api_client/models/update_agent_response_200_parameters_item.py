from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.update_agent_response_200_parameters_item_type import UpdateAgentResponse200ParametersItemType
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.update_agent_response_200_parameters_item_default_value_type_3_type_0 import (
        UpdateAgentResponse200ParametersItemDefaultValueType3Type0,
    )


T = TypeVar("T", bound="UpdateAgentResponse200ParametersItem")


@_attrs_define
class UpdateAgentResponse200ParametersItem:
    """
    Attributes:
        name (str):
        description (str | Unset):
        default_value (bool | float | list[Any] | str | Unset |
            UpdateAgentResponse200ParametersItemDefaultValueType3Type0):
        secret (bool | Unset):
        type_ (UpdateAgentResponse200ParametersItemType | Unset):
        options (list[bool | float | str] | Unset):
        required (bool | Unset):
    """

    name: str
    description: str | Unset = UNSET
    default_value: (
        bool | float | list[Any] | str | Unset | UpdateAgentResponse200ParametersItemDefaultValueType3Type0
    ) = UNSET
    secret: bool | Unset = UNSET
    type_: UpdateAgentResponse200ParametersItemType | Unset = UNSET
    options: list[bool | float | str] | Unset = UNSET
    required: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.update_agent_response_200_parameters_item_default_value_type_3_type_0 import (
            UpdateAgentResponse200ParametersItemDefaultValueType3Type0,
        )

        name = self.name

        description = self.description

        default_value: bool | dict[str, Any] | float | list[Any] | str | Unset
        if isinstance(self.default_value, Unset):
            default_value = UNSET
        elif isinstance(self.default_value, UpdateAgentResponse200ParametersItemDefaultValueType3Type0):
            default_value = self.default_value.to_dict()
        elif isinstance(self.default_value, list):
            default_value = self.default_value

        else:
            default_value = self.default_value

        secret = self.secret

        type_: str | Unset = UNSET
        if not isinstance(self.type_, Unset):
            type_ = self.type_.value

        options: list[bool | float | str] | Unset = UNSET
        if not isinstance(self.options, Unset):
            options = []
            for options_item_data in self.options:
                options_item: bool | float | str
                options_item = options_item_data
                options.append(options_item)

        required = self.required

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "name": name,
            }
        )
        if description is not UNSET:
            field_dict["description"] = description
        if default_value is not UNSET:
            field_dict["defaultValue"] = default_value
        if secret is not UNSET:
            field_dict["secret"] = secret
        if type_ is not UNSET:
            field_dict["type"] = type_
        if options is not UNSET:
            field_dict["options"] = options
        if required is not UNSET:
            field_dict["required"] = required

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.update_agent_response_200_parameters_item_default_value_type_3_type_0 import (
            UpdateAgentResponse200ParametersItemDefaultValueType3Type0,
        )

        d = dict(src_dict)
        name = d.pop("name")

        description = d.pop("description", UNSET)

        def _parse_default_value(
            data: object,
        ) -> bool | float | list[Any] | str | Unset | UpdateAgentResponse200ParametersItemDefaultValueType3Type0:
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                default_value_type_3_type_0 = UpdateAgentResponse200ParametersItemDefaultValueType3Type0.from_dict(data)

                return default_value_type_3_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, list):
                    raise TypeError()
                default_value_type_3_type_1 = cast(list[Any], data)

                return default_value_type_3_type_1
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(
                bool | float | list[Any] | str | Unset | UpdateAgentResponse200ParametersItemDefaultValueType3Type0,
                data,
            )

        default_value = _parse_default_value(d.pop("defaultValue", UNSET))

        secret = d.pop("secret", UNSET)

        _type_ = d.pop("type", UNSET)
        type_: UpdateAgentResponse200ParametersItemType | Unset
        if isinstance(_type_, Unset):
            type_ = UNSET
        else:
            type_ = UpdateAgentResponse200ParametersItemType(_type_)

        _options = d.pop("options", UNSET)
        options: list[bool | float | str] | Unset = UNSET
        if _options is not UNSET:
            options = []
            for options_item_data in _options:

                def _parse_options_item(data: object) -> bool | float | str:
                    return cast(bool | float | str, data)

                options_item = _parse_options_item(options_item_data)

                options.append(options_item)

        required = d.pop("required", UNSET)

        update_agent_response_200_parameters_item = cls(
            name=name,
            description=description,
            default_value=default_value,
            secret=secret,
            type_=type_,
            options=options,
            required=required,
        )

        return update_agent_response_200_parameters_item
