from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.post_api_monitors_estimate_body_level import PostApiMonitorsEstimateBodyLevel
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_estimate_body_engine import PostApiMonitorsEstimateBodyEngine


T = TypeVar("T", bound="PostApiMonitorsEstimateBody")


@_attrs_define
class PostApiMonitorsEstimateBody:
    """
    Attributes:
        level (PostApiMonitorsEstimateBodyLevel):
        query (str):
        engine (PostApiMonitorsEstimateBodyEngine):
        sample (float | Unset):
    """

    level: PostApiMonitorsEstimateBodyLevel
    query: str
    engine: PostApiMonitorsEstimateBodyEngine
    sample: float | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        level = self.level.value

        query = self.query

        engine = self.engine.to_dict()

        sample = self.sample

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "level": level,
                "query": query,
                "engine": engine,
            }
        )
        if sample is not UNSET:
            field_dict["sample"] = sample

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_estimate_body_engine import PostApiMonitorsEstimateBodyEngine

        d = dict(src_dict)
        level = PostApiMonitorsEstimateBodyLevel(d.pop("level"))

        query = d.pop("query")

        engine = PostApiMonitorsEstimateBodyEngine.from_dict(d.pop("engine"))

        sample = d.pop("sample", UNSET)

        post_api_monitors_estimate_body = cls(
            level=level,
            query=query,
            engine=engine,
            sample=sample,
        )

        return post_api_monitors_estimate_body
