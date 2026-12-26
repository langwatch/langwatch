from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_insights_by_id_response_200_turn_source_type_0_type_0_ref import (
        GetApiInsightsByIdResponse200TurnSourceType0Type0Ref,
    )


T = TypeVar("T", bound="GetApiInsightsByIdResponse200TurnSourceType0Type0")


@_attrs_define
class GetApiInsightsByIdResponse200TurnSourceType0Type0:
    """
    Attributes:
        kind (Literal['evaluation_investigation']):
        ref (GetApiInsightsByIdResponse200TurnSourceType0Type0Ref):
    """

    kind: Literal["evaluation_investigation"]
    ref: GetApiInsightsByIdResponse200TurnSourceType0Type0Ref

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        ref = self.ref.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "ref": ref,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_insights_by_id_response_200_turn_source_type_0_type_0_ref import (
            GetApiInsightsByIdResponse200TurnSourceType0Type0Ref,
        )

        d = dict(src_dict)
        kind = cast(Literal["evaluation_investigation"], d.pop("kind"))
        if kind != "evaluation_investigation":
            raise ValueError(f"kind must match const 'evaluation_investigation', got '{kind}'")

        ref = GetApiInsightsByIdResponse200TurnSourceType0Type0Ref.from_dict(d.pop("ref"))

        get_api_insights_by_id_response_200_turn_source_type_0_type_0 = cls(
            kind=kind,
            ref=ref,
        )

        return get_api_insights_by_id_response_200_turn_source_type_0_type_0
