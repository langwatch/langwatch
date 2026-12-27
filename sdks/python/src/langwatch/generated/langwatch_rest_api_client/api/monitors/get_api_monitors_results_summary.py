from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.get_api_monitors_results_summary_response_200 import GetApiMonitorsResultsSummaryResponse200
from ...types import UNSET, Response, Unset, safe_http_status


def _get_kwargs(
    *,
    time_zone: str | Unset = UNSET,
) -> dict[str, Any]:

    params: dict[str, Any] = {}

    params["timeZone"] = time_zone

    params = {k: v for k, v in params.items() if v is not UNSET and v is not None}

    _kwargs: dict[str, Any] = {
        "method": "get",
        "url": "/api/v1/monitors/results/summary",
        "params": params,
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> GetApiMonitorsResultsSummaryResponse200 | None:
    if response.status_code == 200:
        response_200 = GetApiMonitorsResultsSummaryResponse200.from_dict(response.json())

        return response_200

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[GetApiMonitorsResultsSummaryResponse200]:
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
    time_zone: str | Unset = UNSET,
) -> Response[GetApiMonitorsResultsSummaryResponse200]:
    """Read every online evaluation's week

     Read the runs, result, cost and prompt cache share of every online evaluation in the project over
    the last seven days, one point a day. Times are epoch milliseconds. Details, error text and reasons
    are left out, and `contentHidden` is true, for a key the project's captured content is hidden from.
    Costs are null, and `costHidden` is true, without cost:view.

    Args:
        time_zone (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiMonitorsResultsSummaryResponse200]
    """

    kwargs = _get_kwargs(
        time_zone=time_zone,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    *,
    client: AuthenticatedClient,
    time_zone: str | Unset = UNSET,
) -> GetApiMonitorsResultsSummaryResponse200 | None:
    """Read every online evaluation's week

     Read the runs, result, cost and prompt cache share of every online evaluation in the project over
    the last seven days, one point a day. Times are epoch milliseconds. Details, error text and reasons
    are left out, and `contentHidden` is true, for a key the project's captured content is hidden from.
    Costs are null, and `costHidden` is true, without cost:view.

    Args:
        time_zone (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiMonitorsResultsSummaryResponse200
    """

    return sync_detailed(
        client=client,
        time_zone=time_zone,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    time_zone: str | Unset = UNSET,
) -> Response[GetApiMonitorsResultsSummaryResponse200]:
    """Read every online evaluation's week

     Read the runs, result, cost and prompt cache share of every online evaluation in the project over
    the last seven days, one point a day. Times are epoch milliseconds. Details, error text and reasons
    are left out, and `contentHidden` is true, for a key the project's captured content is hidden from.
    Costs are null, and `costHidden` is true, without cost:view.

    Args:
        time_zone (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiMonitorsResultsSummaryResponse200]
    """

    kwargs = _get_kwargs(
        time_zone=time_zone,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    time_zone: str | Unset = UNSET,
) -> GetApiMonitorsResultsSummaryResponse200 | None:
    """Read every online evaluation's week

     Read the runs, result, cost and prompt cache share of every online evaluation in the project over
    the last seven days, one point a day. Times are epoch milliseconds. Details, error text and reasons
    are left out, and `contentHidden` is true, for a key the project's captured content is hidden from.
    Costs are null, and `costHidden` is true, without cost:view.

    Args:
        time_zone (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiMonitorsResultsSummaryResponse200
    """

    return (
        await asyncio_detailed(
            client=client,
            time_zone=time_zone,
        )
    ).parsed
