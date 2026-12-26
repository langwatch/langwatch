from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_monitors_estimate_body_engine_extra_questions_item_kind import (
    PostApiMonitorsEstimateBodyEngineExtraQuestionsItemKind,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_estimate_body_engine_extra_questions_item_options_item import (
        PostApiMonitorsEstimateBodyEngineExtraQuestionsItemOptionsItem,
    )
    from ..models.post_api_monitors_estimate_body_engine_extra_questions_item_range import (
        PostApiMonitorsEstimateBodyEngineExtraQuestionsItemRange,
    )


T = TypeVar("T", bound="PostApiMonitorsEstimateBodyEngineExtraQuestionsItem")


@_attrs_define
class PostApiMonitorsEstimateBodyEngineExtraQuestionsItem:
    """
    Attributes:
        kind (PostApiMonitorsEstimateBodyEngineExtraQuestionsItemKind):
        instructions (str):
        id (str | Unset):
        range_ (PostApiMonitorsEstimateBodyEngineExtraQuestionsItemRange | Unset):
        options (list[PostApiMonitorsEstimateBodyEngineExtraQuestionsItemOptionsItem] | Unset):
    """

    kind: PostApiMonitorsEstimateBodyEngineExtraQuestionsItemKind
    instructions: str
    id: str | Unset = UNSET
    range_: PostApiMonitorsEstimateBodyEngineExtraQuestionsItemRange | Unset = UNSET
    options: list[PostApiMonitorsEstimateBodyEngineExtraQuestionsItemOptionsItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind.value

        instructions = self.instructions

        id = self.id

        range_: dict[str, Any] | Unset = UNSET
        if not isinstance(self.range_, Unset):
            range_ = self.range_.to_dict()

        options: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.options, Unset):
            options = []
            for options_item_data in self.options:
                options_item = options_item_data.to_dict()
                options.append(options_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "instructions": instructions,
            }
        )
        if id is not UNSET:
            field_dict["id"] = id
        if range_ is not UNSET:
            field_dict["range"] = range_
        if options is not UNSET:
            field_dict["options"] = options

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_estimate_body_engine_extra_questions_item_options_item import (
            PostApiMonitorsEstimateBodyEngineExtraQuestionsItemOptionsItem,
        )
        from ..models.post_api_monitors_estimate_body_engine_extra_questions_item_range import (
            PostApiMonitorsEstimateBodyEngineExtraQuestionsItemRange,
        )

        d = dict(src_dict)
        kind = PostApiMonitorsEstimateBodyEngineExtraQuestionsItemKind(d.pop("kind"))

        instructions = d.pop("instructions")

        id = d.pop("id", UNSET)

        _range_ = d.pop("range", UNSET)
        range_: PostApiMonitorsEstimateBodyEngineExtraQuestionsItemRange | Unset
        if isinstance(_range_, Unset):
            range_ = UNSET
        else:
            range_ = PostApiMonitorsEstimateBodyEngineExtraQuestionsItemRange.from_dict(_range_)

        _options = d.pop("options", UNSET)
        options: list[PostApiMonitorsEstimateBodyEngineExtraQuestionsItemOptionsItem] | Unset = UNSET
        if _options is not UNSET:
            options = []
            for options_item_data in _options:
                options_item = PostApiMonitorsEstimateBodyEngineExtraQuestionsItemOptionsItem.from_dict(
                    options_item_data
                )

                options.append(options_item)

        post_api_monitors_estimate_body_engine_extra_questions_item = cls(
            kind=kind,
            instructions=instructions,
            id=id,
            range_=range_,
            options=options,
        )

        return post_api_monitors_estimate_body_engine_extra_questions_item
