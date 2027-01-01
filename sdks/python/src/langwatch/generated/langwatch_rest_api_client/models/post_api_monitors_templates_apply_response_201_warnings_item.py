from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiMonitorsTemplatesApplyResponse201WarningsItem")


@_attrs_define
class PostApiMonitorsTemplatesApplyResponse201WarningsItem:
    """
    Attributes:
        code (Literal['model_shutting_down']):
        message (str):
        model (str):
        shut_down_on (str): The day the provider shuts the model down, as YYYY-MM-DD.
        replacement (str | Unset): A model to use instead, by the id a save takes.
    """

    code: Literal["model_shutting_down"]
    message: str
    model: str
    shut_down_on: str
    replacement: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        code = self.code

        message = self.message

        model = self.model

        shut_down_on = self.shut_down_on

        replacement = self.replacement

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "code": code,
                "message": message,
                "model": model,
                "shutDownOn": shut_down_on,
            }
        )
        if replacement is not UNSET:
            field_dict["replacement"] = replacement

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        code = cast(Literal["model_shutting_down"], d.pop("code"))
        if code != "model_shutting_down":
            raise ValueError(f"code must match const 'model_shutting_down', got '{code}'")

        message = d.pop("message")

        model = d.pop("model")

        shut_down_on = d.pop("shutDownOn")

        replacement = d.pop("replacement", UNSET)

        post_api_monitors_templates_apply_response_201_warnings_item = cls(
            code=code,
            message=message,
            model=model,
            shut_down_on=shut_down_on,
            replacement=replacement,
        )

        return post_api_monitors_templates_apply_response_201_warnings_item
