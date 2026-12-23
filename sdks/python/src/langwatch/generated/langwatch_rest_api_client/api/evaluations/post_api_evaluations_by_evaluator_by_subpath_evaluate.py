from typing import Any
from urllib.parse import quote

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_evaluations_by_evaluator_by_subpath_evaluate_body import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateBody,
)
from ...models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_200_type_0 import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0,
)
from ...models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_200_type_1 import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1,
)
from ...models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_200_type_2 import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2,
)
from ...models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_400 import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400,
)
from ...models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_401 import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401,
)
from ...models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_403 import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403,
)
from ...models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_404 import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404,
)
from ...models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_499 import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499,
)
from ...models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_504 import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504,
)
from ...types import Response, safe_http_status


def _get_kwargs(
    evaluator: str,
    subpath: str,
    *,
    body: PostApiEvaluationsByEvaluatorBySubpathEvaluateBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/evaluations/{evaluator}/{subpath}/evaluate".format(
            evaluator=quote(str(evaluator), safe=""),
            subpath=quote(str(subpath), safe=""),
        ),
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504
    | None
):
    if response.status_code == 200:

        def _parse_response_200(
            data: object,
        ) -> (
            PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0
            | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1
            | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2
        ):
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                response_200_type_0 = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0.from_dict(data)

                return response_200_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                response_200_type_1 = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1.from_dict(data)

                return response_200_type_1
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            response_200_type_2 = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2.from_dict(data)

            return response_200_type_2

        response_200 = _parse_response_200(response.json())

        return response_200

    if response.status_code == 400:
        response_400 = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400.from_dict(response.json())

        return response_400

    if response.status_code == 401:
        response_401 = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401.from_dict(response.json())

        return response_401

    if response.status_code == 403:
        response_403 = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403.from_dict(response.json())

        return response_403

    if response.status_code == 404:
        response_404 = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404.from_dict(response.json())

        return response_404

    if response.status_code == 499:
        response_499 = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499.from_dict(response.json())

        return response_499

    if response.status_code == 504:
        response_504 = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504.from_dict(response.json())

        return response_504

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504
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
    evaluator: str,
    subpath: str,
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluationsByEvaluatorBySubpathEvaluateBody,
) -> Response[
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504
]:
    """Run a namespaced evaluator

     Run one evaluator whose id has two segments, such as `ragas/faithfulness` or
    `langevals/valid_format`. Identical to the single-segment form in every other respect; the id is
    simply split across two path segments.

    Args:
        evaluator (str):
        subpath (str):
        body (PostApiEvaluationsByEvaluatorBySubpathEvaluateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504]
    """

    kwargs = _get_kwargs(
        evaluator=evaluator,
        subpath=subpath,
        body=body,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    evaluator: str,
    subpath: str,
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluationsByEvaluatorBySubpathEvaluateBody,
) -> (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504
    | None
):
    """Run a namespaced evaluator

     Run one evaluator whose id has two segments, such as `ragas/faithfulness` or
    `langevals/valid_format`. Identical to the single-segment form in every other respect; the id is
    simply split across two path segments.

    Args:
        evaluator (str):
        subpath (str):
        body (PostApiEvaluationsByEvaluatorBySubpathEvaluateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504
    """

    return sync_detailed(
        evaluator=evaluator,
        subpath=subpath,
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    evaluator: str,
    subpath: str,
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluationsByEvaluatorBySubpathEvaluateBody,
) -> Response[
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504
]:
    """Run a namespaced evaluator

     Run one evaluator whose id has two segments, such as `ragas/faithfulness` or
    `langevals/valid_format`. Identical to the single-segment form in every other respect; the id is
    simply split across two path segments.

    Args:
        evaluator (str):
        subpath (str):
        body (PostApiEvaluationsByEvaluatorBySubpathEvaluateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504]
    """

    kwargs = _get_kwargs(
        evaluator=evaluator,
        subpath=subpath,
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    evaluator: str,
    subpath: str,
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluationsByEvaluatorBySubpathEvaluateBody,
) -> (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499
    | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504
    | None
):
    """Run a namespaced evaluator

     Run one evaluator whose id has two segments, such as `ragas/faithfulness` or
    `langevals/valid_format`. Identical to the single-segment form in every other respect; the id is
    simply split across two path segments.

    Args:
        evaluator (str):
        subpath (str):
        body (PostApiEvaluationsByEvaluatorBySubpathEvaluateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type0 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type1 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse400 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse401 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse403 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse404 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse499 | PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504
    """

    return (
        await asyncio_detailed(
            evaluator=evaluator,
            subpath=subpath,
            client=client,
            body=body,
        )
    ).parsed
