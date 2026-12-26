from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.get_api_trace_import_response_200 import GetApiTraceImportResponse200
from ...models.get_api_trace_import_response_400 import GetApiTraceImportResponse400
from ...models.get_api_trace_import_response_401 import GetApiTraceImportResponse401
from ...models.get_api_trace_import_response_422 import GetApiTraceImportResponse422
from ...models.get_api_trace_import_response_500 import GetApiTraceImportResponse500
from ...types import Response, safe_http_status


def _get_kwargs() -> dict[str, Any]:

    _kwargs: dict[str, Any] = {
        "method": "get",
        "url": "/api/v1/trace-import",
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> (
    GetApiTraceImportResponse200
    | GetApiTraceImportResponse400
    | GetApiTraceImportResponse401
    | GetApiTraceImportResponse422
    | GetApiTraceImportResponse500
    | None
):
    if response.status_code == 200:
        response_200 = GetApiTraceImportResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 400:
        response_400 = GetApiTraceImportResponse400.from_dict(response.json())

        return response_400

    if response.status_code == 401:
        response_401 = GetApiTraceImportResponse401.from_dict(response.json())

        return response_401

    if response.status_code == 422:
        response_422 = GetApiTraceImportResponse422.from_dict(response.json())

        return response_422

    if response.status_code == 500:
        response_500 = GetApiTraceImportResponse500.from_dict(response.json())

        return response_500

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    GetApiTraceImportResponse200
    | GetApiTraceImportResponse400
    | GetApiTraceImportResponse401
    | GetApiTraceImportResponse422
    | GetApiTraceImportResponse500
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
    GetApiTraceImportResponse200
    | GetApiTraceImportResponse400
    | GetApiTraceImportResponse401
    | GetApiTraceImportResponse422
    | GetApiTraceImportResponse500
]:
    """Read the trace import settings

     What an import of old traces must fit: how far back it reaches, how long the project keeps traces,
    and the size of one request. Refused with `trace_import_disabled` unless a self-hosted install has
    switched the import on.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiTraceImportResponse200 | GetApiTraceImportResponse400 | GetApiTraceImportResponse401 | GetApiTraceImportResponse422 | GetApiTraceImportResponse500]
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
    GetApiTraceImportResponse200
    | GetApiTraceImportResponse400
    | GetApiTraceImportResponse401
    | GetApiTraceImportResponse422
    | GetApiTraceImportResponse500
    | None
):
    """Read the trace import settings

     What an import of old traces must fit: how far back it reaches, how long the project keeps traces,
    and the size of one request. Refused with `trace_import_disabled` unless a self-hosted install has
    switched the import on.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiTraceImportResponse200 | GetApiTraceImportResponse400 | GetApiTraceImportResponse401 | GetApiTraceImportResponse422 | GetApiTraceImportResponse500
    """

    return sync_detailed(
        client=client,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
) -> Response[
    GetApiTraceImportResponse200
    | GetApiTraceImportResponse400
    | GetApiTraceImportResponse401
    | GetApiTraceImportResponse422
    | GetApiTraceImportResponse500
]:
    """Read the trace import settings

     What an import of old traces must fit: how far back it reaches, how long the project keeps traces,
    and the size of one request. Refused with `trace_import_disabled` unless a self-hosted install has
    switched the import on.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiTraceImportResponse200 | GetApiTraceImportResponse400 | GetApiTraceImportResponse401 | GetApiTraceImportResponse422 | GetApiTraceImportResponse500]
    """

    kwargs = _get_kwargs()

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
) -> (
    GetApiTraceImportResponse200
    | GetApiTraceImportResponse400
    | GetApiTraceImportResponse401
    | GetApiTraceImportResponse422
    | GetApiTraceImportResponse500
    | None
):
    """Read the trace import settings

     What an import of old traces must fit: how far back it reaches, how long the project keeps traces,
    and the size of one request. Refused with `trace_import_disabled` unless a self-hosted install has
    switched the import on.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiTraceImportResponse200 | GetApiTraceImportResponse400 | GetApiTraceImportResponse401 | GetApiTraceImportResponse422 | GetApiTraceImportResponse500
    """

    return (
        await asyncio_detailed(
            client=client,
        )
    ).parsed
