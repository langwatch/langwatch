from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_preview_response_200_traces_item import PostApiMonitorsPreviewResponse200TracesItem
    from ..models.post_api_monitors_preview_response_200_window import PostApiMonitorsPreviewResponse200Window


T = TypeVar("T", bound="PostApiMonitorsPreviewResponse200")


@_attrs_define
class PostApiMonitorsPreviewResponse200:
    """
    Attributes:
        window (PostApiMonitorsPreviewResponse200Window):
        cut_to_days (int | None):
        traces (list[PostApiMonitorsPreviewResponse200TracesItem]):
        has_more (bool):
        checked_matches (int | Unset):
        content_hidden (bool | Unset): true when the project hides captured content from this key.
    """

    window: PostApiMonitorsPreviewResponse200Window
    cut_to_days: int | None
    traces: list[PostApiMonitorsPreviewResponse200TracesItem]
    has_more: bool
    checked_matches: int | Unset = UNSET
    content_hidden: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        window = self.window.to_dict()

        cut_to_days: int | None
        cut_to_days = self.cut_to_days

        traces = []
        for traces_item_data in self.traces:
            traces_item = traces_item_data.to_dict()
            traces.append(traces_item)

        has_more = self.has_more

        checked_matches = self.checked_matches

        content_hidden = self.content_hidden

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "window": window,
                "cutToDays": cut_to_days,
                "traces": traces,
                "hasMore": has_more,
            }
        )
        if checked_matches is not UNSET:
            field_dict["checkedMatches"] = checked_matches
        if content_hidden is not UNSET:
            field_dict["contentHidden"] = content_hidden

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_preview_response_200_traces_item import (
            PostApiMonitorsPreviewResponse200TracesItem,
        )
        from ..models.post_api_monitors_preview_response_200_window import PostApiMonitorsPreviewResponse200Window

        d = dict(src_dict)
        window = PostApiMonitorsPreviewResponse200Window.from_dict(d.pop("window"))

        def _parse_cut_to_days(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        cut_to_days = _parse_cut_to_days(d.pop("cutToDays"))

        traces = []
        _traces = d.pop("traces")
        for traces_item_data in _traces:
            traces_item = PostApiMonitorsPreviewResponse200TracesItem.from_dict(traces_item_data)

            traces.append(traces_item)

        has_more = d.pop("hasMore")

        checked_matches = d.pop("checkedMatches", UNSET)

        content_hidden = d.pop("contentHidden", UNSET)

        post_api_monitors_preview_response_200 = cls(
            window=window,
            cut_to_days=cut_to_days,
            traces=traces,
            has_more=has_more,
            checked_matches=checked_matches,
            content_hidden=content_hidden,
        )

        return post_api_monitors_preview_response_200
