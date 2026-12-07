from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

if TYPE_CHECKING:
    from ..models.patch_api_suites_by_id_response_200_targets_item_run_parameters_additional_property_type_1_type_0 import (
        PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type0,
    )
    from ..models.patch_api_suites_by_id_response_200_targets_item_run_parameters_additional_property_type_1_type_1_item import (
        PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type1Item,
    )


T = TypeVar("T", bound="PatchApiSuitesByIdResponse200TargetsItemRunParameters")


@_attrs_define
class PatchApiSuitesByIdResponse200TargetsItemRunParameters:
    """ """

    additional_properties: dict[
        str,
        bool
        | float
        | list[PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type1Item]
        | PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type0
        | str,
    ] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        from ..models.patch_api_suites_by_id_response_200_targets_item_run_parameters_additional_property_type_1_type_0 import (
            PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type0,
        )

        field_dict: dict[str, Any] = {}
        for prop_name, prop in self.additional_properties.items():
            if isinstance(prop, PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type0):
                field_dict[prop_name] = prop.to_dict()
            elif isinstance(prop, list):
                field_dict[prop_name] = []
                for additional_property_type_1_type_1_item_data in prop:
                    additional_property_type_1_type_1_item = additional_property_type_1_type_1_item_data.to_dict()
                    field_dict[prop_name].append(additional_property_type_1_type_1_item)

            else:
                field_dict[prop_name] = prop

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.patch_api_suites_by_id_response_200_targets_item_run_parameters_additional_property_type_1_type_0 import (
            PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type0,
        )
        from ..models.patch_api_suites_by_id_response_200_targets_item_run_parameters_additional_property_type_1_type_1_item import (
            PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type1Item,
        )

        d = dict(src_dict)
        patch_api_suites_by_id_response_200_targets_item_run_parameters = cls()

        additional_properties = {}
        for prop_name, prop_dict in d.items():

            def _parse_additional_property(
                data: object,
            ) -> (
                bool
                | float
                | list[PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type1Item]
                | PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type0
                | str
            ):
                try:
                    if not isinstance(data, dict):
                        raise TypeError()
                    additional_property_type_1_type_0 = (
                        PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type0.from_dict(
                            data
                        )
                    )

                    return additional_property_type_1_type_0
                except (TypeError, ValueError, AttributeError, KeyError):
                    pass
                try:
                    if not isinstance(data, list):
                        raise TypeError()
                    additional_property_type_1_type_1 = []
                    _additional_property_type_1_type_1 = data
                    for additional_property_type_1_type_1_item_data in _additional_property_type_1_type_1:
                        additional_property_type_1_type_1_item = PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type1Item.from_dict(
                            additional_property_type_1_type_1_item_data
                        )

                        additional_property_type_1_type_1.append(additional_property_type_1_type_1_item)

                    return additional_property_type_1_type_1
                except (TypeError, ValueError, AttributeError, KeyError):
                    pass
                return cast(
                    bool
                    | float
                    | list[PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type1Item]
                    | PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type0
                    | str,
                    data,
                )

            additional_property = _parse_additional_property(prop_dict)

            additional_properties[prop_name] = additional_property

        patch_api_suites_by_id_response_200_targets_item_run_parameters.additional_properties = additional_properties
        return patch_api_suites_by_id_response_200_targets_item_run_parameters

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(
        self, key: str
    ) -> (
        bool
        | float
        | list[PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type1Item]
        | PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type0
        | str
    ):
        return self.additional_properties[key]

    def __setitem__(
        self,
        key: str,
        value: bool
        | float
        | list[PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type1Item]
        | PatchApiSuitesByIdResponse200TargetsItemRunParametersAdditionalPropertyType1Type0
        | str,
    ) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
