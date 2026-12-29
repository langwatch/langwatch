from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_monitors_by_monitor_id_batches_response_200_batches_item_item import (
    GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemItem,
)
from ..models.get_api_monitors_by_monitor_id_batches_response_200_batches_item_status import (
    GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemStatus,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="GetApiMonitorsByMonitorIdBatchesResponse200BatchesItem")


@_attrs_define
class GetApiMonitorsByMonitorIdBatchesResponse200BatchesItem:
    """
    Attributes:
        period_start (int):
        period_end (int):
        status (GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemStatus):
        matched (int):
        sent (int):
        judged (int):
        capped (int):
        skipped (int):
        failed (int):
        error (None | str):
        started_at (int):
        finished_at (int | None):
        results_gone (bool | Unset):
        item (GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemItem | Unset):
    """

    period_start: int
    period_end: int
    status: GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemStatus
    matched: int
    sent: int
    judged: int
    capped: int
    skipped: int
    failed: int
    error: None | str
    started_at: int
    finished_at: int | None
    results_gone: bool | Unset = UNSET
    item: GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemItem | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        period_start = self.period_start

        period_end = self.period_end

        status = self.status.value

        matched = self.matched

        sent = self.sent

        judged = self.judged

        capped = self.capped

        skipped = self.skipped

        failed = self.failed

        error: None | str
        error = self.error

        started_at = self.started_at

        finished_at: int | None
        finished_at = self.finished_at

        results_gone = self.results_gone

        item: str | Unset = UNSET
        if not isinstance(self.item, Unset):
            item = self.item.value

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "periodStart": period_start,
                "periodEnd": period_end,
                "status": status,
                "matched": matched,
                "sent": sent,
                "judged": judged,
                "capped": capped,
                "skipped": skipped,
                "failed": failed,
                "error": error,
                "startedAt": started_at,
                "finishedAt": finished_at,
            }
        )
        if results_gone is not UNSET:
            field_dict["resultsGone"] = results_gone
        if item is not UNSET:
            field_dict["item"] = item

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        period_start = d.pop("periodStart")

        period_end = d.pop("periodEnd")

        status = GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemStatus(d.pop("status"))

        matched = d.pop("matched")

        sent = d.pop("sent")

        judged = d.pop("judged")

        capped = d.pop("capped")

        skipped = d.pop("skipped")

        failed = d.pop("failed")

        def _parse_error(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        error = _parse_error(d.pop("error"))

        started_at = d.pop("startedAt")

        def _parse_finished_at(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        finished_at = _parse_finished_at(d.pop("finishedAt"))

        results_gone = d.pop("resultsGone", UNSET)

        _item = d.pop("item", UNSET)
        item: GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemItem | Unset
        if isinstance(_item, Unset):
            item = UNSET
        else:
            item = GetApiMonitorsByMonitorIdBatchesResponse200BatchesItemItem(_item)

        get_api_monitors_by_monitor_id_batches_response_200_batches_item = cls(
            period_start=period_start,
            period_end=period_end,
            status=status,
            matched=matched,
            sent=sent,
            judged=judged,
            capped=capped,
            skipped=skipped,
            failed=failed,
            error=error,
            started_at=started_at,
            finished_at=finished_at,
            results_gone=results_gone,
            item=item,
        )

        return get_api_monitors_by_monitor_id_batches_response_200_batches_item
