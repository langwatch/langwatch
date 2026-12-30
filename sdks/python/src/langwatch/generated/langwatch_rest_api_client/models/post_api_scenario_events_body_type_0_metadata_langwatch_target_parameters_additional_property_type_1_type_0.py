from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

T = TypeVar("T", bound="PostApiScenarioEventsBodyType0MetadataLangwatchTargetParametersAdditionalPropertyType1Type0")


@_attrs_define
class PostApiScenarioEventsBodyType0MetadataLangwatchTargetParametersAdditionalPropertyType1Type0:
    """ """

    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        post_api_scenario_events_body_type_0_metadata_langwatch_target_parameters_additional_property_type_1_type_0 = (
            cls()
        )

        post_api_scenario_events_body_type_0_metadata_langwatch_target_parameters_additional_property_type_1_type_0.additional_properties = d
        return (
            post_api_scenario_events_body_type_0_metadata_langwatch_target_parameters_additional_property_type_1_type_0
        )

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
