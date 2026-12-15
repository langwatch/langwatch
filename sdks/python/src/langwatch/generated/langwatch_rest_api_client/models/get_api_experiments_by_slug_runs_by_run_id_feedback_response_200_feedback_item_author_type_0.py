from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0")


@_attrs_define
class GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0:
    """
    Attributes:
        id (str):
        name (None | str):
    """

    id: str
    name: None | str

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        name: None | str
        name = self.name

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "name": name,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        id = d.pop("id")

        def _parse_name(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        name = _parse_name(d.pop("name"))

        get_api_experiments_by_slug_runs_by_run_id_feedback_response_200_feedback_item_author_type_0 = cls(
            id=id,
            name=name,
        )

        return get_api_experiments_by_slug_runs_by_run_id_feedback_response_200_feedback_item_author_type_0
