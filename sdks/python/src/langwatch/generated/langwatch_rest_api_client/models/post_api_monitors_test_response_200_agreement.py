from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="PostApiMonitorsTestResponse200Agreement")


@_attrs_define
class PostApiMonitorsTestResponse200Agreement:
    """With monitorId: how many answers match the ones the saved evaluation stored for the same traces, of those that could
    be compared. Left out without monitorId, for topics, and when the stored answers could not be read.

        Attributes:
            matched (int):
            compared (int):
    """

    matched: int
    compared: int

    def to_dict(self) -> dict[str, Any]:
        matched = self.matched

        compared = self.compared

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "matched": matched,
                "compared": compared,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        matched = d.pop("matched")

        compared = d.pop("compared")

        post_api_monitors_test_response_200_agreement = cls(
            matched=matched,
            compared=compared,
        )

        return post_api_monitors_test_response_200_agreement
