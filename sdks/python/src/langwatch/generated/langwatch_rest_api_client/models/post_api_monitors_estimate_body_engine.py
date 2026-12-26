from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_monitors_estimate_body_engine_kind import PostApiMonitorsEstimateBodyEngineKind
from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiMonitorsEstimateBodyEngine")


@_attrs_define
class PostApiMonitorsEstimateBodyEngine:
    """
    Attributes:
        kind (PostApiMonitorsEstimateBodyEngineKind):
        model (str | Unset):
        prompt (str | Unset):
        questions (int | Unset):
    """

    kind: PostApiMonitorsEstimateBodyEngineKind
    model: str | Unset = UNSET
    prompt: str | Unset = UNSET
    questions: int | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind.value

        model = self.model

        prompt = self.prompt

        questions = self.questions

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
            }
        )
        if model is not UNSET:
            field_dict["model"] = model
        if prompt is not UNSET:
            field_dict["prompt"] = prompt
        if questions is not UNSET:
            field_dict["questions"] = questions

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = PostApiMonitorsEstimateBodyEngineKind(d.pop("kind"))

        model = d.pop("model", UNSET)

        prompt = d.pop("prompt", UNSET)

        questions = d.pop("questions", UNSET)

        post_api_monitors_estimate_body_engine = cls(
            kind=kind,
            model=model,
            prompt=prompt,
            questions=questions,
        )

        return post_api_monitors_estimate_body_engine
