from typing import Any
from urllib.parse import quote

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.get_api_monitors_by_monitor_id_topics_response_200 import GetApiMonitorsByMonitorIdTopicsResponse200
from ...models.get_api_monitors_by_monitor_id_topics_response_404 import GetApiMonitorsByMonitorIdTopicsResponse404
from ...types import UNSET, Response, Unset, safe_http_status


def _get_kwargs(
    monitor_id: str,
    *,
    days: int | Unset = UNSET,
    start: int | Unset = UNSET,
    end: int | Unset = UNSET,
    outcome_monitor_id: str | Unset = UNSET,
) -> dict[str, Any]:

    params: dict[str, Any] = {}

    params["days"] = days

    params["start"] = start

    params["end"] = end

    params["outcomeMonitorId"] = outcome_monitor_id

    params = {k: v for k, v in params.items() if v is not UNSET and v is not None}

    _kwargs: dict[str, Any] = {
        "method": "get",
        "url": "/api/v1/monitors/{monitor_id}/topics".format(
            monitor_id=quote(str(monitor_id), safe=""),
        ),
        "params": params,
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> GetApiMonitorsByMonitorIdTopicsResponse200 | GetApiMonitorsByMonitorIdTopicsResponse404 | None:
    if response.status_code == 200:
        response_200 = GetApiMonitorsByMonitorIdTopicsResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 404:
        response_404 = GetApiMonitorsByMonitorIdTopicsResponse404.from_dict(response.json())

        return response_404

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[GetApiMonitorsByMonitorIdTopicsResponse200 | GetApiMonitorsByMonitorIdTopicsResponse404]:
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
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    days: int | Unset = UNSET,
    start: int | Unset = UNSET,
    end: int | Unset = UNSET,
    outcome_monitor_id: str | Unset = UNSET,
) -> Response[GetApiMonitorsByMonitorIdTopicsResponse200 | GetApiMonitorsByMonitorIdTopicsResponse404]:
    """Read a topic evaluation's topics

     Read the topics a topic clustering evaluation put its items in over a window, largest first, with
    each topic's share and the share another evaluation passed. Times are epoch milliseconds.

    Args:
        monitor_id (str):
        days (int | Unset):
        start (int | Unset):
        end (int | Unset):
        outcome_monitor_id (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiMonitorsByMonitorIdTopicsResponse200 | GetApiMonitorsByMonitorIdTopicsResponse404]
    """

    kwargs = _get_kwargs(
        monitor_id=monitor_id,
        days=days,
        start=start,
        end=end,
        outcome_monitor_id=outcome_monitor_id,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    days: int | Unset = UNSET,
    start: int | Unset = UNSET,
    end: int | Unset = UNSET,
    outcome_monitor_id: str | Unset = UNSET,
) -> GetApiMonitorsByMonitorIdTopicsResponse200 | GetApiMonitorsByMonitorIdTopicsResponse404 | None:
    """Read a topic evaluation's topics

     Read the topics a topic clustering evaluation put its items in over a window, largest first, with
    each topic's share and the share another evaluation passed. Times are epoch milliseconds.

    Args:
        monitor_id (str):
        days (int | Unset):
        start (int | Unset):
        end (int | Unset):
        outcome_monitor_id (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiMonitorsByMonitorIdTopicsResponse200 | GetApiMonitorsByMonitorIdTopicsResponse404
    """

    return sync_detailed(
        monitor_id=monitor_id,
        client=client,
        days=days,
        start=start,
        end=end,
        outcome_monitor_id=outcome_monitor_id,
    ).parsed


async def asyncio_detailed(
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    days: int | Unset = UNSET,
    start: int | Unset = UNSET,
    end: int | Unset = UNSET,
    outcome_monitor_id: str | Unset = UNSET,
) -> Response[GetApiMonitorsByMonitorIdTopicsResponse200 | GetApiMonitorsByMonitorIdTopicsResponse404]:
    """Read a topic evaluation's topics

     Read the topics a topic clustering evaluation put its items in over a window, largest first, with
    each topic's share and the share another evaluation passed. Times are epoch milliseconds.

    Args:
        monitor_id (str):
        days (int | Unset):
        start (int | Unset):
        end (int | Unset):
        outcome_monitor_id (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiMonitorsByMonitorIdTopicsResponse200 | GetApiMonitorsByMonitorIdTopicsResponse404]
    """

    kwargs = _get_kwargs(
        monitor_id=monitor_id,
        days=days,
        start=start,
        end=end,
        outcome_monitor_id=outcome_monitor_id,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    days: int | Unset = UNSET,
    start: int | Unset = UNSET,
    end: int | Unset = UNSET,
    outcome_monitor_id: str | Unset = UNSET,
) -> GetApiMonitorsByMonitorIdTopicsResponse200 | GetApiMonitorsByMonitorIdTopicsResponse404 | None:
    """Read a topic evaluation's topics

     Read the topics a topic clustering evaluation put its items in over a window, largest first, with
    each topic's share and the share another evaluation passed. Times are epoch milliseconds.

    Args:
        monitor_id (str):
        days (int | Unset):
        start (int | Unset):
        end (int | Unset):
        outcome_monitor_id (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiMonitorsByMonitorIdTopicsResponse200 | GetApiMonitorsByMonitorIdTopicsResponse404
    """

    return (
        await asyncio_detailed(
            monitor_id=monitor_id,
            client=client,
            days=days,
            start=start,
            end=end,
            outcome_monitor_id=outcome_monitor_id,
        )
    ).parsed
