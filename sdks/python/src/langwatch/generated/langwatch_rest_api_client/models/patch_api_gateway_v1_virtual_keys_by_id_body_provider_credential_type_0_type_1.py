from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="PatchApiGatewayV1VirtualKeysByIdBodyProviderCredentialType0Type1")


@_attrs_define
class PatchApiGatewayV1VirtualKeysByIdBodyProviderCredentialType0Type1:
    """
    Attributes:
        kind (Literal['openai']):
        api_key (str):
        base_url (str | Unset): The OpenAI address to call, for example https://eu.api.openai.com/v1. Left out,
            https://api.openai.com.
        models (list[str] | Unset): Models this credential serves. They become the key's allowed models when its config
            names none.
    """

    kind: Literal["openai"]
    api_key: str
    base_url: str | Unset = UNSET
    models: list[str] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        api_key = self.api_key

        base_url = self.base_url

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
        if base_url is not UNSET:
            field_dict["base_url"] = base_url
        if models is not UNSET:
            field_dict["models"] = models

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = cast(Literal["openai"], d.pop("kind"))
        if kind != "openai":
            raise ValueError(f"kind must match const 'openai', got '{kind}'")

        api_key = d.pop("api_key")

        base_url = d.pop("base_url", UNSET)

        models = cast(list[str], d.pop("models", UNSET))

        patch_api_gateway_v1_virtual_keys_by_id_body_provider_credential_type_0_type_1 = cls(
            kind=kind,
            api_key=api_key,
            base_url=base_url,
            models=models,
        )

        return patch_api_gateway_v1_virtual_keys_by_id_body_provider_credential_type_0_type_1
