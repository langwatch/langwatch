from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_experiments_by_slug_runs_by_run_id_feedback_response_200_feedback_item import (
        GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItem,
    )


T = TypeVar("T", bound="GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200")


@_attrs_define
class GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200:
    """
    Attributes:
        feedback (list[GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItem]): Only verdicts on outputs
            this run still holds, newest first
        is_truncated (bool): More verdicts exist than were read; the newest are shown
    """

    feedback: list[GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItem]
    is_truncated: bool

    def to_dict(self) -> dict[str, Any]:
        feedback = []
        for feedback_item_data in self.feedback:
            feedback_item = feedback_item_data.to_dict()
            feedback.append(feedback_item)

        is_truncated = self.is_truncated

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "feedback": feedback,
                "isTruncated": is_truncated,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_experiments_by_slug_runs_by_run_id_feedback_response_200_feedback_item import (
            GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItem,
        )

        d = dict(src_dict)
        feedback = []
        _feedback = d.pop("feedback")
        for feedback_item_data in _feedback:
            feedback_item = GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200FeedbackItem.from_dict(
                feedback_item_data
            )

            feedback.append(feedback_item)

        is_truncated = d.pop("isTruncated")

        get_api_experiments_by_slug_runs_by_run_id_feedback_response_200 = cls(
            feedback=feedback,
            is_truncated=is_truncated,
        )

        return get_api_experiments_by_slug_runs_by_run_id_feedback_response_200
