from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_monitors_estimate_body_level import PostApiMonitorsEstimateBodyLevel
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_estimate_body_engine import PostApiMonitorsEstimateBodyEngine
    from ..models.post_api_monitors_estimate_body_preconditions_item import PostApiMonitorsEstimateBodyPreconditionsItem


T = TypeVar("T", bound="PostApiMonitorsEstimateBody")


@_attrs_define
class PostApiMonitorsEstimateBody:
    """
    Attributes:
        level (PostApiMonitorsEstimateBodyLevel):
        query (str):
        engine (PostApiMonitorsEstimateBodyEngine):
        preconditions (list[PostApiMonitorsEstimateBodyPreconditionsItem] | Unset):
        sample (float | Unset):
    """

    level: PostApiMonitorsEstimateBodyLevel
    query: str
    engine: PostApiMonitorsEstimateBodyEngine
    preconditions: list[PostApiMonitorsEstimateBodyPreconditionsItem] | Unset = UNSET
    sample: float | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        level = self.level.value

        query = self.query

        engine = self.engine.to_dict()

        preconditions: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.preconditions, Unset):
            preconditions = []
            for preconditions_item_data in self.preconditions:
                preconditions_item = preconditions_item_data.to_dict()
                preconditions.append(preconditions_item)

        sample = self.sample

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "level": level,
                "query": query,
                "engine": engine,
            }
        )
        if preconditions is not UNSET:
            field_dict["preconditions"] = preconditions
        if sample is not UNSET:
            field_dict["sample"] = sample

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_estimate_body_engine import PostApiMonitorsEstimateBodyEngine
        from ..models.post_api_monitors_estimate_body_preconditions_item import (
            PostApiMonitorsEstimateBodyPreconditionsItem,
        )

        d = dict(src_dict)
        level = PostApiMonitorsEstimateBodyLevel(d.pop("level"))

        query = d.pop("query")

        engine = PostApiMonitorsEstimateBodyEngine.from_dict(d.pop("engine"))

        _preconditions = d.pop("preconditions", UNSET)
        preconditions: list[PostApiMonitorsEstimateBodyPreconditionsItem] | Unset = UNSET
        if _preconditions is not UNSET:
            preconditions = []
            for preconditions_item_data in _preconditions:
                preconditions_item = PostApiMonitorsEstimateBodyPreconditionsItem.from_dict(preconditions_item_data)

                preconditions.append(preconditions_item)

        sample = d.pop("sample", UNSET)

        post_api_monitors_estimate_body = cls(
            level=level,
            query=query,
            engine=engine,
            preconditions=preconditions,
            sample=sample,
        )

        return post_api_monitors_estimate_body
