from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

T = TypeVar("T", bound="PostApiGuardrailsByEvaluatorBySubpathEvaluateBodyData")


@_attrs_define
class PostApiGuardrailsByEvaluatorBySubpathEvaluateBodyData:
    """The evaluator's variables. While online evaluations run on the new editor they can be top-level keys instead, and a
    call that sends `thread_id` may send none; before it, this field is required.

    """

    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        post_api_guardrails_by_evaluator_by_subpath_evaluate_body_data = cls()

        post_api_guardrails_by_evaluator_by_subpath_evaluate_body_data.additional_properties = d
        return post_api_guardrails_by_evaluator_by_subpath_evaluate_body_data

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
