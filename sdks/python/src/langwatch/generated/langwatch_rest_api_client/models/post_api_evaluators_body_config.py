from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

T = TypeVar("T", bound="PostApiEvaluatorsBodyConfig")


@_attrs_define
class PostApiEvaluatorsBodyConfig:
    """For a built-in evaluator: { evaluatorType, settings }; langwatch/query judges with no model, by a column of the
    online evaluation's own query: settings { resultType, column, failOnMatch }; langwatch/agent_judge looks things up
    with read-only tools before it judges: settings { prompt, model, resultType, tools }. For a code evaluator: { code,
    inputs: [{ identifier, type }] }; outputs are the fixed passed, score, label and details. For a workflow evaluator:
    {}.

    """

    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        post_api_evaluators_body_config = cls()

        post_api_evaluators_body_config.additional_properties = d
        return post_api_evaluators_body_config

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
