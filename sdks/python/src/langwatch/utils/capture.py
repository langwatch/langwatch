from typing import Any, AsyncGenerator, Callable, Generator, List, Optional, TypeVar

from langwatch.utils.utils import milliseconds_timestamp

T = TypeVar("T")


def capture_chunks_with_timings_and_reyield(
    generator: Generator[T, Any, Any],
    callback: Callable[[List[T], Optional[int], int], Any],
    on_error: Optional[Callable[[Exception], Any]] = None,
) -> Generator[T, Any, Any]:
    chunks: List[T] = []
    first_token_at: Optional[int] = None
    try:
        for chunk in generator:
            chunks.append(chunk)
            if not first_token_at:
                first_token_at = milliseconds_timestamp()
            yield chunk
    except Exception as err:
        # The stream broke partway: let the caller end its span with the error.
        if on_error:
            on_error(err)
        raise
    finished_at = milliseconds_timestamp()
    callback(chunks, first_token_at, finished_at)


async def capture_async_chunks_with_timings_and_reyield(
    generator: AsyncGenerator[T, Any],
    callback: Callable[[List[T], Optional[int], int], Any],
    on_error: Optional[Callable[[Exception], Any]] = None,
) -> AsyncGenerator[T, Any]:
    chunks: List[T] = []
    first_token_at: Optional[int] = None
    try:
        async for chunk in generator:
            chunks.append(chunk)
            if not first_token_at:
                first_token_at = milliseconds_timestamp()
            yield chunk
    except Exception as err:
        # The stream broke partway: let the caller end its span with the error.
        if on_error:
            on_error(err)
        raise
    finished_at = milliseconds_timestamp()
    callback(chunks, first_token_at, finished_at)
