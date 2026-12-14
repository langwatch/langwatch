"""PEP 562 lazy exports for `langwatch` and `langwatch.agent`.

The platform's code sandbox imports `langwatch.agent._connector_block` in a fresh
interpreter for every Scenario Connector block it runs or reads, so importing a
package must not load the whole SDK. See the cold-import scenario in
modules/agent/specs/scenario-connector-agent.feature.
"""

from __future__ import annotations

from collections.abc import Mapping, MutableMapping
from importlib import import_module
from importlib.util import find_spec
from typing import Any


def lazy_attribute(
    *,
    package: str,
    namespace: MutableMapping[str, Any],
    attributes: Mapping[str, str],
    name: str,
) -> Any:
    """A package's `__getattr__`: `name` from the module `attributes` maps it to, else its submodule.

    A resolved export is cached in `namespace`, the package's globals. A submodule
    is reachable as an attribute without importing it first, as it was while the
    package imported its submodules eagerly.
    """
    module = attributes.get(name)
    if module is not None:
        value = getattr(import_module(module, package), name)
        namespace[name] = value
        return value
    missing = AttributeError(f"module '{package}' has no attribute '{name}'")
    if name.startswith("__") or find_spec(f"{package}.{name}") is None:
        raise missing
    try:
        return import_module(f"{package}.{name}")
    except ImportError as error:
        # An integration whose optional dependency is absent reads as absent, as before.
        raise missing from error
