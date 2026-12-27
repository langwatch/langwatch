from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.post_api_monitors_estimate_body_preconditions_item_field_type_0 import (
    PostApiMonitorsEstimateBodyPreconditionsItemFieldType0,
)
from ..models.post_api_monitors_estimate_body_preconditions_item_rule import (
    PostApiMonitorsEstimateBodyPreconditionsItemRule,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiMonitorsEstimateBodyPreconditionsItem")


@_attrs_define
class PostApiMonitorsEstimateBodyPreconditionsItem:
    """
    Attributes:
        field (Literal['input'] | Literal['output'] | PostApiMonitorsEstimateBodyPreconditionsItemFieldType0):
        rule (PostApiMonitorsEstimateBodyPreconditionsItemRule):
        value (str):
        key (str | Unset):
        subkey (str | Unset):
    """

    field: Literal["input"] | Literal["output"] | PostApiMonitorsEstimateBodyPreconditionsItemFieldType0
    rule: PostApiMonitorsEstimateBodyPreconditionsItemRule
    value: str
    key: str | Unset = UNSET
    subkey: str | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        field: Literal["input"] | Literal["output"] | str
        if isinstance(self.field, PostApiMonitorsEstimateBodyPreconditionsItemFieldType0):
            field = self.field.value
        else:
            field = self.field

        rule = self.rule.value

        value = self.value

        key = self.key

        subkey = self.subkey

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "field": field,
                "rule": rule,
                "value": value,
            }
        )
        if key is not UNSET:
            field_dict["key"] = key
        if subkey is not UNSET:
            field_dict["subkey"] = subkey

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)

        def _parse_field(
            data: object,
        ) -> Literal["input"] | Literal["output"] | PostApiMonitorsEstimateBodyPreconditionsItemFieldType0:
            if data in (
                "input",
                "output",
            ):
                return cast(
                    Literal["input"] | Literal["output"] | PostApiMonitorsEstimateBodyPreconditionsItemFieldType0, data
                )
            try:
                if not isinstance(data, str):
                    raise TypeError()
                field_type_0 = PostApiMonitorsEstimateBodyPreconditionsItemFieldType0(data)

                return field_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            raise ValueError(f"field must be one of 'input', 'output', got '{data}'")

        field = _parse_field(d.pop("field"))

        rule = PostApiMonitorsEstimateBodyPreconditionsItemRule(d.pop("rule"))

        value = d.pop("value")

        key = d.pop("key", UNSET)

        subkey = d.pop("subkey", UNSET)

        post_api_monitors_estimate_body_preconditions_item = cls(
            field=field,
            rule=rule,
            value=value,
            key=key,
            subkey=subkey,
        )

        post_api_monitors_estimate_body_preconditions_item.additional_properties = d
        return post_api_monitors_estimate_body_preconditions_item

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
