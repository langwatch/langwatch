from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="RunTestSuiteResponse200ShadowedEvaluatorsItem")


@_attrs_define
class RunTestSuiteResponse200ShadowedEvaluatorsItem:
    """
    Attributes:
        evaluator_id (str): The evaluator the plan attaches.
        suite_id (str): The test suite whose own attachment of it runs.
    """

    evaluator_id: str
    suite_id: str

    def to_dict(self) -> dict[str, Any]:
        evaluator_id = self.evaluator_id

        suite_id = self.suite_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "evaluatorId": evaluator_id,
                "suiteId": suite_id,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        evaluator_id = d.pop("evaluatorId")

        suite_id = d.pop("suiteId")

        run_test_suite_response_200_shadowed_evaluators_item = cls(
            evaluator_id=evaluator_id,
            suite_id=suite_id,
        )

        return run_test_suite_response_200_shadowed_evaluators_item
