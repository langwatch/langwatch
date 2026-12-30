from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="PatchApiGatewayV1VirtualKeysByIdBodyProviderCredentialType0Type3")


@_attrs_define
class PatchApiGatewayV1VirtualKeysByIdBodyProviderCredentialType0Type3:
    """
    Attributes:
        kind (Literal['openrouter']):
        api_key (str):
        models (list[str] | Unset): Models this credential serves. They become the key's allowed models when its config
            names none.
    """

    kind: Literal["openrouter"]
    api_key: str
    models: list[str] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        api_key = self.api_key

        models: list[str] | Unset = UNSET
        if not isinstance(self.models, Unset):
            models = self.models

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "api_key": api_key,
            }
        )
        if models is not UNSET:
            field_dict["models"] = models

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = cast(Literal["openrouter"], d.pop("kind"))
        if kind != "openrouter":
            raise ValueError(f"kind must match const 'openrouter', got '{kind}'")

        api_key = d.pop("api_key")

        models = cast(list[str], d.pop("models", UNSET))

        patch_api_gateway_v1_virtual_keys_by_id_body_provider_credential_type_0_type_3 = cls(
            kind=kind,
            api_key=api_key,
            models=models,
        )

        return patch_api_gateway_v1_virtual_keys_by_id_body_provider_credential_type_0_type_3
