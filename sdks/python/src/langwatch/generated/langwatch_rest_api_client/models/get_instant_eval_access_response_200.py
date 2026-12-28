from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_instant_eval_access_response_200_organization_switch import (
    GetInstantEvalAccessResponse200OrganizationSwitch,
)

T = TypeVar("T", bound="GetInstantEvalAccessResponse200")


@_attrs_define
class GetInstantEvalAccessResponse200:
    """
    Attributes:
        released (bool): Whether Instant Evals are released for this project, on LangWatch's model or the project's own
            decision model. Released is eligibility: a run still needs its judge configured.
        hosted_released (bool): Whether LangWatch's own model is released to judge for this project.
        organization_switch (GetInstantEvalAccessResponse200OrganizationSwitch): The organization's own Instant Evals
            switch on LangWatch Cloud. An organization admin turns it on in Settings > Model providers. not_offered: the
            plan or the install decides instead, and the switch does not apply.
    """

    released: bool
    hosted_released: bool
    organization_switch: GetInstantEvalAccessResponse200OrganizationSwitch

    def to_dict(self) -> dict[str, Any]:
        released = self.released

        hosted_released = self.hosted_released

        organization_switch = self.organization_switch.value

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "released": released,
                "hostedReleased": hosted_released,
                "organizationSwitch": organization_switch,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        released = d.pop("released")

        hosted_released = d.pop("hostedReleased")

        organization_switch = GetInstantEvalAccessResponse200OrganizationSwitch(d.pop("organizationSwitch"))

        get_instant_eval_access_response_200 = cls(
            released=released,
            hosted_released=hosted_released,
            organization_switch=organization_switch,
        )

        return get_instant_eval_access_response_200
