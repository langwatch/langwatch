from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_evaluators_test_body import PostApiEvaluatorsTestBody
from ...models.post_api_evaluators_test_response_200 import PostApiEvaluatorsTestResponse200
from ...models.post_api_evaluators_test_response_402 import PostApiEvaluatorsTestResponse402
from ...models.post_api_evaluators_test_response_403 import PostApiEvaluatorsTestResponse403
from ...models.post_api_evaluators_test_response_404 import PostApiEvaluatorsTestResponse404
from ...types import Response, safe_http_status


def _get_kwargs(
    *,
    body: PostApiEvaluatorsTestBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/evaluators/test",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> (
    PostApiEvaluatorsTestResponse200
    | PostApiEvaluatorsTestResponse402
    | PostApiEvaluatorsTestResponse403
    | PostApiEvaluatorsTestResponse404
    | None
):
    if response.status_code == 200:
        response_200 = PostApiEvaluatorsTestResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 402:
        response_402 = PostApiEvaluatorsTestResponse402.from_dict(response.json())

        return response_402

    if response.status_code == 403:
        response_403 = PostApiEvaluatorsTestResponse403.from_dict(response.json())

        return response_403

    if response.status_code == 404:
        response_404 = PostApiEvaluatorsTestResponse404.from_dict(response.json())

        return response_404

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    PostApiEvaluatorsTestResponse200
    | PostApiEvaluatorsTestResponse402
    | PostApiEvaluatorsTestResponse403
    | PostApiEvaluatorsTestResponse404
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
    body: PostApiEvaluatorsTestBody,
) -> Response[
    PostApiEvaluatorsTestResponse200
    | PostApiEvaluatorsTestResponse402
    | PostApiEvaluatorsTestResponse403
    | PostApiEvaluatorsTestResponse404
]:
    """Test an evaluator on rows you send

     Run a saved evaluator, at its latest version, a label or a version, or one that is not saved, on up
    to 50 rows, and compare each answer with the expected one. Judge calls are paid, so an evaluator
    that can cost money needs `limitUsd`; the answer says what the run cost. Costs LangWatch cannot read
    are counted in `unknownCostCalls`, and the limit cannot stop them: those of a workflow, of custom
    code, of the organization's own decision model and of a model with no known price. Nothing is saved
    as an evaluation result. Sending the request again judges and pays again, so do not retry it blindly
    after a lost connection.

    Args:
        body (PostApiEvaluatorsTestBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiEvaluatorsTestResponse200 | PostApiEvaluatorsTestResponse402 | PostApiEvaluatorsTestResponse403 | PostApiEvaluatorsTestResponse404]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluatorsTestBody,
) -> (
    PostApiEvaluatorsTestResponse200
    | PostApiEvaluatorsTestResponse402
    | PostApiEvaluatorsTestResponse403
    | PostApiEvaluatorsTestResponse404
    | None
):
    """Test an evaluator on rows you send

     Run a saved evaluator, at its latest version, a label or a version, or one that is not saved, on up
    to 50 rows, and compare each answer with the expected one. Judge calls are paid, so an evaluator
    that can cost money needs `limitUsd`; the answer says what the run cost. Costs LangWatch cannot read
    are counted in `unknownCostCalls`, and the limit cannot stop them: those of a workflow, of custom
    code, of the organization's own decision model and of a model with no known price. Nothing is saved
    as an evaluation result. Sending the request again judges and pays again, so do not retry it blindly
    after a lost connection.

    Args:
        body (PostApiEvaluatorsTestBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiEvaluatorsTestResponse200 | PostApiEvaluatorsTestResponse402 | PostApiEvaluatorsTestResponse403 | PostApiEvaluatorsTestResponse404
    """

    return sync_detailed(
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluatorsTestBody,
) -> Response[
    PostApiEvaluatorsTestResponse200
    | PostApiEvaluatorsTestResponse402
    | PostApiEvaluatorsTestResponse403
    | PostApiEvaluatorsTestResponse404
]:
    """Test an evaluator on rows you send

     Run a saved evaluator, at its latest version, a label or a version, or one that is not saved, on up
    to 50 rows, and compare each answer with the expected one. Judge calls are paid, so an evaluator
    that can cost money needs `limitUsd`; the answer says what the run cost. Costs LangWatch cannot read
    are counted in `unknownCostCalls`, and the limit cannot stop them: those of a workflow, of custom
    code, of the organization's own decision model and of a model with no known price. Nothing is saved
    as an evaluation result. Sending the request again judges and pays again, so do not retry it blindly
    after a lost connection.

    Args:
        body (PostApiEvaluatorsTestBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiEvaluatorsTestResponse200 | PostApiEvaluatorsTestResponse402 | PostApiEvaluatorsTestResponse403 | PostApiEvaluatorsTestResponse404]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluatorsTestBody,
) -> (
    PostApiEvaluatorsTestResponse200
    | PostApiEvaluatorsTestResponse402
    | PostApiEvaluatorsTestResponse403
    | PostApiEvaluatorsTestResponse404
    | None
):
    """Test an evaluator on rows you send

     Run a saved evaluator, at its latest version, a label or a version, or one that is not saved, on up
    to 50 rows, and compare each answer with the expected one. Judge calls are paid, so an evaluator
    that can cost money needs `limitUsd`; the answer says what the run cost. Costs LangWatch cannot read
    are counted in `unknownCostCalls`, and the limit cannot stop them: those of a workflow, of custom
    code, of the organization's own decision model and of a model with no known price. Nothing is saved
    as an evaluation result. Sending the request again judges and pays again, so do not retry it blindly
    after a lost connection.

    Args:
        body (PostApiEvaluatorsTestBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiEvaluatorsTestResponse200 | PostApiEvaluatorsTestResponse402 | PostApiEvaluatorsTestResponse403 | PostApiEvaluatorsTestResponse404
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
        )
    ).parsed
