from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0 import (
        SuspendStaffAccessAccountResponse200OutcomesItemType0,
    )
    from ..models.suspend_staff_access_account_response_200_outcomes_item_type_1 import (
        SuspendStaffAccessAccountResponse200OutcomesItemType1,
    )


T = TypeVar("T", bound="SuspendStaffAccessAccountResponse200")


@_attrs_define
class SuspendStaffAccessAccountResponse200:
    """
    Attributes:
        outcomes (list[SuspendStaffAccessAccountResponse200OutcomesItemType0 |
            SuspendStaffAccessAccountResponse200OutcomesItemType1]):
    """

    outcomes: list[
        SuspendStaffAccessAccountResponse200OutcomesItemType0 | SuspendStaffAccessAccountResponse200OutcomesItemType1
    ]

    def to_dict(self) -> dict[str, Any]:
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0 import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0,
        )

        outcomes = []
        for outcomes_item_data in self.outcomes:
            outcomes_item: dict[str, Any]
            if isinstance(outcomes_item_data, SuspendStaffAccessAccountResponse200OutcomesItemType0):
                outcomes_item = outcomes_item_data.to_dict()
            else:
                outcomes_item = outcomes_item_data.to_dict()

            outcomes.append(outcomes_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "outcomes": outcomes,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_0 import (
            SuspendStaffAccessAccountResponse200OutcomesItemType0,
        )
        from ..models.suspend_staff_access_account_response_200_outcomes_item_type_1 import (
            SuspendStaffAccessAccountResponse200OutcomesItemType1,
        )

        d = dict(src_dict)
        outcomes = []
        _outcomes = d.pop("outcomes")
        for outcomes_item_data in _outcomes:

            def _parse_outcomes_item(
                data: object,
            ) -> (
                SuspendStaffAccessAccountResponse200OutcomesItemType0
                | SuspendStaffAccessAccountResponse200OutcomesItemType1
            ):
                try:
                    if not isinstance(data, dict):
                        raise TypeError()
                    outcomes_item_type_0 = SuspendStaffAccessAccountResponse200OutcomesItemType0.from_dict(data)

                    return outcomes_item_type_0
                except (TypeError, ValueError, AttributeError, KeyError):
                    pass
                if not isinstance(data, dict):
                    raise TypeError()
                outcomes_item_type_1 = SuspendStaffAccessAccountResponse200OutcomesItemType1.from_dict(data)

                return outcomes_item_type_1

            outcomes_item = _parse_outcomes_item(outcomes_item_data)

            outcomes.append(outcomes_item)

        suspend_staff_access_account_response_200 = cls(
            outcomes=outcomes,
        )

        return suspend_staff_access_account_response_200
