from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.run_test_suite_response_200_items_item import RunTestSuiteResponse200ItemsItem
    from ..models.run_test_suite_response_200_shadowed_evaluators_item import (
        RunTestSuiteResponse200ShadowedEvaluatorsItem,
    )
    from ..models.run_test_suite_response_200_skipped_archived import RunTestSuiteResponse200SkippedArchived


T = TypeVar("T", bound="RunTestSuiteResponse200")


@_attrs_define
class RunTestSuiteResponse200:
    """
    Attributes:
        scheduled (bool): True once the runs are queued.
        batch_run_id (str): The id of this batch. Every run started here carries it.
        set_id (str): The result set the batch is filed under in the platform.
        job_count (float): How many runs were queued.
        skipped_archived (RunTestSuiteResponse200SkippedArchived): What the run left out, and why.
        items (list[RunTestSuiteResponse200ItemsItem]): Every run this call queued.
        run_plan_id (str): The run plan this run was filed under.
        plan_name (str): The name that plan answers to.
        created (bool): True when this run created the plan, false when it joined a plan already there.
        platform_url (str): Where to watch this run in the LangWatch platform.
        shadowed_evaluators (list[RunTestSuiteResponse200ShadowedEvaluatorsItem] | Unset): Plan evaluators a test suite
            in the run already attaches with a different mapping. The suite's mapping runs; edit the suite's attachment or
            drop the evaluator from the plan to change it. Absent on servers that predate it.
    """

    scheduled: bool
    batch_run_id: str
    set_id: str
    job_count: float
    skipped_archived: RunTestSuiteResponse200SkippedArchived
    items: list[RunTestSuiteResponse200ItemsItem]
    run_plan_id: str
    plan_name: str
    created: bool
    platform_url: str
    shadowed_evaluators: list[RunTestSuiteResponse200ShadowedEvaluatorsItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        scheduled = self.scheduled

        batch_run_id = self.batch_run_id

        set_id = self.set_id

        job_count = self.job_count

        skipped_archived = self.skipped_archived.to_dict()

        items = []
        for items_item_data in self.items:
            items_item = items_item_data.to_dict()
            items.append(items_item)

        run_plan_id = self.run_plan_id

        plan_name = self.plan_name

        created = self.created

        platform_url = self.platform_url

        shadowed_evaluators: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.shadowed_evaluators, Unset):
            shadowed_evaluators = []
            for shadowed_evaluators_item_data in self.shadowed_evaluators:
                shadowed_evaluators_item = shadowed_evaluators_item_data.to_dict()
                shadowed_evaluators.append(shadowed_evaluators_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "scheduled": scheduled,
                "batchRunId": batch_run_id,
                "setId": set_id,
                "jobCount": job_count,
                "skippedArchived": skipped_archived,
                "items": items,
                "runPlanId": run_plan_id,
                "planName": plan_name,
                "created": created,
                "platformUrl": platform_url,
            }
        )
        if shadowed_evaluators is not UNSET:
            field_dict["shadowedEvaluators"] = shadowed_evaluators

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.run_test_suite_response_200_items_item import RunTestSuiteResponse200ItemsItem
        from ..models.run_test_suite_response_200_shadowed_evaluators_item import (
            RunTestSuiteResponse200ShadowedEvaluatorsItem,
        )
        from ..models.run_test_suite_response_200_skipped_archived import RunTestSuiteResponse200SkippedArchived

        d = dict(src_dict)
        scheduled = d.pop("scheduled")

        batch_run_id = d.pop("batchRunId")

        set_id = d.pop("setId")

        job_count = d.pop("jobCount")

        skipped_archived = RunTestSuiteResponse200SkippedArchived.from_dict(d.pop("skippedArchived"))

        items = []
        _items = d.pop("items")
        for items_item_data in _items:
            items_item = RunTestSuiteResponse200ItemsItem.from_dict(items_item_data)

            items.append(items_item)

        run_plan_id = d.pop("runPlanId")

        plan_name = d.pop("planName")

        created = d.pop("created")

        platform_url = d.pop("platformUrl")

        _shadowed_evaluators = d.pop("shadowedEvaluators", UNSET)
        shadowed_evaluators: list[RunTestSuiteResponse200ShadowedEvaluatorsItem] | Unset = UNSET
        if _shadowed_evaluators is not UNSET:
            shadowed_evaluators = []
            for shadowed_evaluators_item_data in _shadowed_evaluators:
                shadowed_evaluators_item = RunTestSuiteResponse200ShadowedEvaluatorsItem.from_dict(
                    shadowed_evaluators_item_data
                )

                shadowed_evaluators.append(shadowed_evaluators_item)

        run_test_suite_response_200 = cls(
            scheduled=scheduled,
            batch_run_id=batch_run_id,
            set_id=set_id,
            job_count=job_count,
            skipped_archived=skipped_archived,
            items=items,
            run_plan_id=run_plan_id,
            plan_name=plan_name,
            created=created,
            platform_url=platform_url,
            shadowed_evaluators=shadowed_evaluators,
        )

        return run_test_suite_response_200
