from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_experiments_by_slug_runs_by_run_id_feedback_response_200_feedback_item_verdict import (
    GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemVerdict,
)

if TYPE_CHECKING:
    from ..models.get_api_experiments_by_slug_runs_by_run_id_feedback_response_200_feedback_item_author_type_0 import (
        GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0,
    )


T = TypeVar("T", bound="GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItem")


@_attrs_define
class GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItem:
    """
    Attributes:
        id (str):
        row_index (int):
        target_id (str):
        trace_id (None | str):
        verdict (GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemVerdict):
        comment (None | str):
        category (None | str):
        author (GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0 | None):
        created_at (int): Epoch milliseconds
        updated_at (int): Epoch milliseconds
    """

    id: str
    row_index: int
    target_id: str
    trace_id: None | str
    verdict: GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemVerdict
    comment: None | str
    category: None | str
    author: GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0 | None
    created_at: int
    updated_at: int

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_experiments_by_slug_runs_by_run_id_feedback_response_200_feedback_item_author_type_0 import (
            GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0,
        )

        id = self.id

        row_index = self.row_index

        target_id = self.target_id

        trace_id: None | str
        trace_id = self.trace_id

        verdict = self.verdict.value

        comment: None | str
        comment = self.comment

        category: None | str
        category = self.category

        author: dict[str, Any] | None
        if isinstance(self.author, GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0):
            author = self.author.to_dict()
        else:
            author = self.author

        created_at = self.created_at

        updated_at = self.updated_at

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "rowIndex": row_index,
                "targetId": target_id,
                "traceId": trace_id,
                "verdict": verdict,
                "comment": comment,
                "category": category,
                "author": author,
                "createdAt": created_at,
                "updatedAt": updated_at,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_experiments_by_slug_runs_by_run_id_feedback_response_200_feedback_item_author_type_0 import (
            GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0,
        )

        d = dict(src_dict)
        id = d.pop("id")

        row_index = d.pop("rowIndex")

        target_id = d.pop("targetId")

        def _parse_trace_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        trace_id = _parse_trace_id(d.pop("traceId"))

        verdict = GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemVerdict(d.pop("verdict"))

        def _parse_comment(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        comment = _parse_comment(d.pop("comment"))

        def _parse_category(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        category = _parse_category(d.pop("category"))

        def _parse_author(
            data: object,
        ) -> GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                author_type_0 = GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0.from_dict(
                    data
                )

                return author_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItemAuthorType0 | None, data)

        author = _parse_author(d.pop("author"))

        created_at = d.pop("createdAt")

        updated_at = d.pop("updatedAt")

        get_api_experiments_by_slug_runs_by_run_id_feedback_response_200_feedback_item = cls(
            id=id,
            row_index=row_index,
            target_id=target_id,
            trace_id=trace_id,
            verdict=verdict,
            comment=comment,
            category=category,
            author=author,
            created_at=created_at,
            updated_at=updated_at,
        )

        return get_api_experiments_by_slug_runs_by_run_id_feedback_response_200_feedback_item
