from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="PatchApiGatewayV1VirtualKeysByIdBodyProviderCredentialType0Type6")


@_attrs_define
class PatchApiGatewayV1VirtualKeysByIdBodyProviderCredentialType0Type6:
    """
    Attributes:
        kind (Literal['anthropic-compatible']):
        base_url (str):
        api_key (str | Unset):
        models (list[str] | Unset): Models this credential serves. They become the key's allowed models when its config
            names none.
    """

    kind: Literal["anthropic-compatible"]
    base_url: str
    api_key: str | Unset = UNSET
    models: list[str] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        base_url = self.base_url

        api_key = self.api_key

        models: list[str] | Unset = UNSET
        if not isinstance(self.models, Unset):
            models = self.models

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "base_url": base_url,
            }
        )
        if api_key is not UNSET:
            field_dict["api_key"] = api_key
        if models is not UNSET:
            field_dict["models"] = models

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = cast(Literal["anthropic-compatible"], d.pop("kind"))
        if kind != "anthropic-compatible":
            raise ValueError(f"kind must match const 'anthropic-compatible', got '{kind}'")

        base_url = d.pop("base_url")

        api_key = d.pop("api_key", UNSET)

        models = cast(list[str], d.pop("models", UNSET))

        patch_api_gateway_v1_virtual_keys_by_id_body_provider_credential_type_0_type_6 = cls(
            kind=kind,
            base_url=base_url,
            api_key=api_key,
            models=models,
        )

        return patch_api_gateway_v1_virtual_keys_by_id_body_provider_credential_type_0_type_6
