from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.patch_api_scenarios_by_id_response_200_parameters_item_type import (
    PatchApiScenariosByIdResponse200ParametersItemType,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.patch_api_scenarios_by_id_response_200_parameters_item_default_value_type_1_type_0 import (
        PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type0,
    )
    from ..models.patch_api_scenarios_by_id_response_200_parameters_item_default_value_type_1_type_1_item import (
        PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type1Item,
    )


T = TypeVar("T", bound="PatchApiScenariosByIdResponse200ParametersItem")


@_attrs_define
class PatchApiScenariosByIdResponse200ParametersItem:
    """
    Attributes:
        name (str):
        description (str | Unset):
        default_value (bool | float | list[PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type1Item] |
            PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type0 | str | Unset):
        secret (bool | Unset):
        type_ (PatchApiScenariosByIdResponse200ParametersItemType | Unset):
        options (list[bool | float | str] | Unset):
        required (bool | Unset):
    """

    name: str
    description: str | Unset = UNSET
    default_value: (
        bool
        | float
        | list[PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type1Item]
        | PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type0
        | str
        | Unset
    ) = UNSET
    secret: bool | Unset = UNSET
    type_: PatchApiScenariosByIdResponse200ParametersItemType | Unset = UNSET
    options: list[bool | float | str] | Unset = UNSET
    required: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.patch_api_scenarios_by_id_response_200_parameters_item_default_value_type_1_type_0 import (
            PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type0,
        )

        name = self.name

        description = self.description

        default_value: bool | dict[str, Any] | float | list[dict[str, Any]] | str | Unset
        if isinstance(self.default_value, Unset):
            default_value = UNSET
        elif isinstance(self.default_value, PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type0):
            default_value = self.default_value.to_dict()
        elif isinstance(self.default_value, list):
            default_value = []
            for default_value_type_1_type_1_item_data in self.default_value:
                default_value_type_1_type_1_item = default_value_type_1_type_1_item_data.to_dict()
                default_value.append(default_value_type_1_type_1_item)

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
        from ..models.patch_api_scenarios_by_id_response_200_parameters_item_default_value_type_1_type_0 import (
            PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type0,
        )
        from ..models.patch_api_scenarios_by_id_response_200_parameters_item_default_value_type_1_type_1_item import (
            PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type1Item,
        )

        d = dict(src_dict)
        name = d.pop("name")

        description = d.pop("description", UNSET)

        def _parse_default_value(
            data: object,
        ) -> (
            bool
            | float
            | list[PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type1Item]
            | PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type0
            | str
            | Unset
        ):
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                default_value_type_1_type_0 = (
                    PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type0.from_dict(data)
                )

                return default_value_type_1_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, list):
                    raise TypeError()
                default_value_type_1_type_1 = []
                _default_value_type_1_type_1 = data
                for default_value_type_1_type_1_item_data in _default_value_type_1_type_1:
                    default_value_type_1_type_1_item = (
                        PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type1Item.from_dict(
                            default_value_type_1_type_1_item_data
                        )
                    )

                    default_value_type_1_type_1.append(default_value_type_1_type_1_item)

                return default_value_type_1_type_1
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(
                bool
                | float
                | list[PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type1Item]
                | PatchApiScenariosByIdResponse200ParametersItemDefaultValueType1Type0
                | str
                | Unset,
                data,
            )

        default_value = _parse_default_value(d.pop("defaultValue", UNSET))

        secret = d.pop("secret", UNSET)

        _type_ = d.pop("type", UNSET)
        type_: PatchApiScenariosByIdResponse200ParametersItemType | Unset
        if isinstance(_type_, Unset):
            type_ = UNSET
        else:
            type_ = PatchApiScenariosByIdResponse200ParametersItemType(_type_)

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

        patch_api_scenarios_by_id_response_200_parameters_item = cls(
            name=name,
            description=description,
            default_value=default_value,
            secret=secret,
            type_=type_,
            options=options,
            required=required,
        )

        return patch_api_scenarios_by_id_response_200_parameters_item
