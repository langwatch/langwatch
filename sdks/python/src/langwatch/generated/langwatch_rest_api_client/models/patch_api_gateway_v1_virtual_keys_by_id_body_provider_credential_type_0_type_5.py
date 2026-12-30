from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="PatchApiGatewayV1VirtualKeysByIdBodyProviderCredentialType0Type5")


@_attrs_define
class PatchApiGatewayV1VirtualKeysByIdBodyProviderCredentialType0Type5:
    """
    Attributes:
        kind (Literal['bedrock']):
        region (str):
        access_key_id (str):
        secret_access_key (str):
        session_token (str | Unset):
        models (list[str] | Unset): Models this credential serves. They become the key's allowed models when its config
            names none.
    """

    kind: Literal["bedrock"]
    region: str
    access_key_id: str
    secret_access_key: str
    session_token: str | Unset = UNSET
    models: list[str] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        region = self.region

        access_key_id = self.access_key_id

        secret_access_key = self.secret_access_key

        session_token = self.session_token

        models: list[str] | Unset = UNSET
        if not isinstance(self.models, Unset):
            models = self.models

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "region": region,
                "access_key_id": access_key_id,
                "secret_access_key": secret_access_key,
            }
        )
        if session_token is not UNSET:
            field_dict["session_token"] = session_token
        if models is not UNSET:
            field_dict["models"] = models

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = cast(Literal["bedrock"], d.pop("kind"))
        if kind != "bedrock":
            raise ValueError(f"kind must match const 'bedrock', got '{kind}'")

        region = d.pop("region")

        access_key_id = d.pop("access_key_id")

        secret_access_key = d.pop("secret_access_key")

        session_token = d.pop("session_token", UNSET)

        models = cast(list[str], d.pop("models", UNSET))

        patch_api_gateway_v1_virtual_keys_by_id_body_provider_credential_type_0_type_5 = cls(
            kind=kind,
            region=region,
            access_key_id=access_key_id,
            secret_access_key=secret_access_key,
            session_token=session_token,
            models=models,
        )

        return patch_api_gateway_v1_virtual_keys_by_id_body_provider_credential_type_0_type_5
