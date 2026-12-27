from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_backtest_dataset_body_evaluator_settings import (
        PostApiMonitorsBacktestDatasetBodyEvaluatorSettings,
    )


T = TypeVar("T", bound="PostApiMonitorsBacktestDatasetBodyEvaluator")


@_attrs_define
class PostApiMonitorsBacktestDatasetBodyEvaluator:
    """An evaluator that is not saved, in place of evaluatorId.

    Attributes:
        evaluator_type (str): A built-in evaluator, e.g. langevals/llm_boolean.
        settings (PostApiMonitorsBacktestDatasetBodyEvaluatorSettings | Unset): Its settings, such as model and prompt.
    """

    evaluator_type: str
    settings: PostApiMonitorsBacktestDatasetBodyEvaluatorSettings | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        evaluator_type = self.evaluator_type

        settings: dict[str, Any] | Unset = UNSET
        if not isinstance(self.settings, Unset):
            settings = self.settings.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "evaluatorType": evaluator_type,
            }
        )
        if settings is not UNSET:
            field_dict["settings"] = settings

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_backtest_dataset_body_evaluator_settings import (
            PostApiMonitorsBacktestDatasetBodyEvaluatorSettings,
        )

        d = dict(src_dict)
        evaluator_type = d.pop("evaluatorType")

        _settings = d.pop("settings", UNSET)
        settings: PostApiMonitorsBacktestDatasetBodyEvaluatorSettings | Unset
        if isinstance(_settings, Unset):
            settings = UNSET
        else:
            settings = PostApiMonitorsBacktestDatasetBodyEvaluatorSettings.from_dict(_settings)

        post_api_monitors_backtest_dataset_body_evaluator = cls(
            evaluator_type=evaluator_type,
            settings=settings,
        )

        return post_api_monitors_backtest_dataset_body_evaluator
