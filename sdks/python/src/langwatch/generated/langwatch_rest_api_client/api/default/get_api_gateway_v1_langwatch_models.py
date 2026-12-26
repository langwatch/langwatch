from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.get_api_gateway_v1_langwatch_models_response_200 import GetApiGatewayV1LangwatchModelsResponse200
from ...models.get_api_gateway_v1_langwatch_models_response_400 import GetApiGatewayV1LangwatchModelsResponse400
from ...models.get_api_gateway_v1_langwatch_models_response_401 import GetApiGatewayV1LangwatchModelsResponse401
from ...models.get_api_gateway_v1_langwatch_models_response_403 import GetApiGatewayV1LangwatchModelsResponse403
from ...models.get_api_gateway_v1_langwatch_models_response_500 import GetApiGatewayV1LangwatchModelsResponse500
from ...types import Response, safe_http_status


def _get_kwargs() -> dict[str, Any]:

    _kwargs: dict[str, Any] = {
        "method": "get",
        "url": "/api/gateway/v1/langwatch-models",
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> (
    GetApiGatewayV1LangwatchModelsResponse200
    | GetApiGatewayV1LangwatchModelsResponse400
    | GetApiGatewayV1LangwatchModelsResponse401
    | GetApiGatewayV1LangwatchModelsResponse403
    | GetApiGatewayV1LangwatchModelsResponse500
    | None
):
    if response.status_code == 200:
        response_200 = GetApiGatewayV1LangwatchModelsResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 400:
        response_400 = GetApiGatewayV1LangwatchModelsResponse400.from_dict(response.json())

        return response_400

    if response.status_code == 401:
        response_401 = GetApiGatewayV1LangwatchModelsResponse401.from_dict(response.json())

        return response_401

    if response.status_code == 403:
        response_403 = GetApiGatewayV1LangwatchModelsResponse403.from_dict(response.json())

        return response_403

    if response.status_code == 500:
        response_500 = GetApiGatewayV1LangwatchModelsResponse500.from_dict(response.json())

        return response_500

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    GetApiGatewayV1LangwatchModelsResponse200
    | GetApiGatewayV1LangwatchModelsResponse400
    | GetApiGatewayV1LangwatchModelsResponse401
    | GetApiGatewayV1LangwatchModelsResponse403
    | GetApiGatewayV1LangwatchModelsResponse500
]:
    # LangWatch override: use safe_http_status to tolerate non-IANA status codes
    # (Cloudflare 520-527, AWS WAF 561, etc). Upstream still crashes here.
    # Tracked upstream: https://github.com/openapi-generators/openapi-python-client/pull/1407
    return Response(
        status_code=safe_http_status(response.status_code),
        content=response.content,
        headers=response.headers,
        parsed=_parse_response(client=client, response=response),
    )


def sync_detailed(
    *,
    client: AuthenticatedClient,
) -> Response[
    GetApiGatewayV1LangwatchModelsResponse200
    | GetApiGatewayV1LangwatchModelsResponse400
    | GetApiGatewayV1LangwatchModelsResponse401
    | GetApiGatewayV1LangwatchModelsResponse403
    | GetApiGatewayV1LangwatchModelsResponse500
]:
    """List the LangWatch models and their prices

     The models LangWatch hosts (langwatch/...) with their prices, as the gateway lists them on
    /v1/models, for a caller the gateway does not take: a person signed in with an access token, such as
    a hosted MCP client. Requires models:call at the caller's project. Empty while LangWatch models are
    off for the organization.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiGatewayV1LangwatchModelsResponse200 | GetApiGatewayV1LangwatchModelsResponse400 | GetApiGatewayV1LangwatchModelsResponse401 | GetApiGatewayV1LangwatchModelsResponse403 | GetApiGatewayV1LangwatchModelsResponse500]
    """

    kwargs = _get_kwargs()

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    *,
    client: AuthenticatedClient,
) -> (
    GetApiGatewayV1LangwatchModelsResponse200
    | GetApiGatewayV1LangwatchModelsResponse400
    | GetApiGatewayV1LangwatchModelsResponse401
    | GetApiGatewayV1LangwatchModelsResponse403
    | GetApiGatewayV1LangwatchModelsResponse500
    | None
):
    """List the LangWatch models and their prices

     The models LangWatch hosts (langwatch/...) with their prices, as the gateway lists them on
    /v1/models, for a caller the gateway does not take: a person signed in with an access token, such as
    a hosted MCP client. Requires models:call at the caller's project. Empty while LangWatch models are
    off for the organization.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiGatewayV1LangwatchModelsResponse200 | GetApiGatewayV1LangwatchModelsResponse400 | GetApiGatewayV1LangwatchModelsResponse401 | GetApiGatewayV1LangwatchModelsResponse403 | GetApiGatewayV1LangwatchModelsResponse500
    """

    return sync_detailed(
        client=client,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
) -> Response[
    GetApiGatewayV1LangwatchModelsResponse200
    | GetApiGatewayV1LangwatchModelsResponse400
    | GetApiGatewayV1LangwatchModelsResponse401
    | GetApiGatewayV1LangwatchModelsResponse403
    | GetApiGatewayV1LangwatchModelsResponse500
]:
    """List the LangWatch models and their prices

     The models LangWatch hosts (langwatch/...) with their prices, as the gateway lists them on
    /v1/models, for a caller the gateway does not take: a person signed in with an access token, such as
    a hosted MCP client. Requires models:call at the caller's project. Empty while LangWatch models are
    off for the organization.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiGatewayV1LangwatchModelsResponse200 | GetApiGatewayV1LangwatchModelsResponse400 | GetApiGatewayV1LangwatchModelsResponse401 | GetApiGatewayV1LangwatchModelsResponse403 | GetApiGatewayV1LangwatchModelsResponse500]
    """

    kwargs = _get_kwargs()

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
) -> (
    GetApiGatewayV1LangwatchModelsResponse200
    | GetApiGatewayV1LangwatchModelsResponse400
    | GetApiGatewayV1LangwatchModelsResponse401
    | GetApiGatewayV1LangwatchModelsResponse403
    | GetApiGatewayV1LangwatchModelsResponse500
    | None
):
    """List the LangWatch models and their prices

     The models LangWatch hosts (langwatch/...) with their prices, as the gateway lists them on
    /v1/models, for a caller the gateway does not take: a person signed in with an access token, such as
    a hosted MCP client. Requires models:call at the caller's project. Empty while LangWatch models are
    off for the organization.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiGatewayV1LangwatchModelsResponse200 | GetApiGatewayV1LangwatchModelsResponse400 | GetApiGatewayV1LangwatchModelsResponse401 | GetApiGatewayV1LangwatchModelsResponse403 | GetApiGatewayV1LangwatchModelsResponse500
    """

    return (
        await asyncio_detailed(
            client=client,
        )
    ).parsed
