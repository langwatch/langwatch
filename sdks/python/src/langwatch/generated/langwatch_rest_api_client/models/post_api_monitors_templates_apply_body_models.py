from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiMonitorsTemplatesApplyBodyModels")


@_attrs_define
class PostApiMonitorsTemplatesApplyBodyModels:
    """
    Attributes:
        llm_judge (str | Unset):
        decision (str | Unset):
    """

    llm_judge: str | Unset = UNSET
    decision: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        llm_judge = self.llm_judge

        decision = self.decision

        field_dict: dict[str, Any] = {}

        field_dict.update({})
        if llm_judge is not UNSET:
            field_dict["llmJudge"] = llm_judge
        if decision is not UNSET:
            field_dict["decision"] = decision

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        llm_judge = d.pop("llmJudge", UNSET)

        decision = d.pop("decision", UNSET)

        post_api_monitors_templates_apply_body_models = cls(
            llm_judge=llm_judge,
            decision=decision,
        )

        return post_api_monitors_templates_apply_body_models
