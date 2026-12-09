from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

T = TypeVar("T", bound="RerunRunPlanResponse200ItemsItemTargetRunParametersAdditionalPropertyType1Type1Item")


@_attrs_define
class RerunRunPlanResponse200ItemsItemTargetRunParametersAdditionalPropertyType1Type1Item:
    """ """

    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        rerun_run_plan_response_200_items_item_target_run_parameters_additional_property_type_1_type_1_item = cls()

        rerun_run_plan_response_200_items_item_target_run_parameters_additional_property_type_1_type_1_item.additional_properties = d
        return rerun_run_plan_response_200_items_item_target_run_parameters_additional_property_type_1_type_1_item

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
