from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.create_agent_body_type_6_config_input_schema_issue_block import (
    CreateAgentBodyType6ConfigInputSchemaIssueBlock,
)
from ..models.create_agent_body_type_6_config_input_schema_issue_reason import (
    CreateAgentBodyType6ConfigInputSchemaIssueReason,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="CreateAgentBodyType6ConfigInputSchemaIssue")


@_attrs_define
class CreateAgentBodyType6ConfigInputSchemaIssue:
    """
    Attributes:
        reason (CreateAgentBodyType6ConfigInputSchemaIssueReason):
        message (str):
        block (CreateAgentBodyType6ConfigInputSchemaIssueBlock | Unset):
        line (int | Unset):
    """

    reason: CreateAgentBodyType6ConfigInputSchemaIssueReason
    message: str
    block: CreateAgentBodyType6ConfigInputSchemaIssueBlock | Unset = UNSET
    line: int | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        reason = self.reason.value

        message = self.message

        block: str | Unset = UNSET
        if not isinstance(self.block, Unset):
            block = self.block.value

        line = self.line

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "reason": reason,
                "message": message,
            }
        )
        if block is not UNSET:
            field_dict["block"] = block
        if line is not UNSET:
            field_dict["line"] = line

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        reason = CreateAgentBodyType6ConfigInputSchemaIssueReason(d.pop("reason"))

        message = d.pop("message")

        _block = d.pop("block", UNSET)
        block: CreateAgentBodyType6ConfigInputSchemaIssueBlock | Unset
        if isinstance(_block, Unset):
            block = UNSET
        else:
            block = CreateAgentBodyType6ConfigInputSchemaIssueBlock(_block)

        line = d.pop("line", UNSET)

        create_agent_body_type_6_config_input_schema_issue = cls(
            reason=reason,
            message=message,
            block=block,
            line=line,
        )

        create_agent_body_type_6_config_input_schema_issue.additional_properties = d
        return create_agent_body_type_6_config_input_schema_issue

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
