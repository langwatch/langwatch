from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.post_api_evaluators_version_restore_response_200_evaluator import (
        PostApiEvaluatorsVersionRestoreResponse200Evaluator,
    )


T = TypeVar("T", bound="PostApiEvaluatorsVersionRestoreResponse200")


@_attrs_define
class PostApiEvaluatorsVersionRestoreResponse200:
    """
    Attributes:
        saved (bool): False when the evaluator already was that version, so no new version was saved.
        restored_version (int): The version number whose content is now the latest.
        evaluator (PostApiEvaluatorsVersionRestoreResponse200Evaluator): The evaluator as it now stands, at its latest
            version.
    """

    saved: bool
    restored_version: int
    evaluator: PostApiEvaluatorsVersionRestoreResponse200Evaluator

    def to_dict(self) -> dict[str, Any]:
        saved = self.saved

        restored_version = self.restored_version

        evaluator = self.evaluator.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "saved": saved,
                "restoredVersion": restored_version,
                "evaluator": evaluator,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_evaluators_version_restore_response_200_evaluator import (
            PostApiEvaluatorsVersionRestoreResponse200Evaluator,
        )

        d = dict(src_dict)
        saved = d.pop("saved")

        restored_version = d.pop("restoredVersion")

        evaluator = PostApiEvaluatorsVersionRestoreResponse200Evaluator.from_dict(d.pop("evaluator"))

        post_api_evaluators_version_restore_response_200 = cls(
            saved=saved,
            restored_version=restored_version,
            evaluator=evaluator,
        )

        return post_api_evaluators_version_restore_response_200
