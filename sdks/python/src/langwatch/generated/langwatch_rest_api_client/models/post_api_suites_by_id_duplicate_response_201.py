from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_suites_by_id_duplicate_response_201_kind import PostApiSuitesByIdDuplicateResponse201Kind
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_0 import (
        PostApiSuitesByIdDuplicateResponse201ScopeType0Type0,
    )
    from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_1 import (
        PostApiSuitesByIdDuplicateResponse201ScopeType0Type1,
    )
    from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_2 import (
        PostApiSuitesByIdDuplicateResponse201ScopeType0Type2,
    )
    from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_3 import (
        PostApiSuitesByIdDuplicateResponse201ScopeType0Type3,
    )
    from ..models.post_api_suites_by_id_duplicate_response_201_targets_item import (
        PostApiSuitesByIdDuplicateResponse201TargetsItem,
    )


T = TypeVar("T", bound="PostApiSuitesByIdDuplicateResponse201")


@_attrs_define
class PostApiSuitesByIdDuplicateResponse201:
    """
    Attributes:
        id (str):
        name (str):
        slug (str):
        description (None | str):
        scenario_ids (list[str]):
        targets (list[PostApiSuitesByIdDuplicateResponse201TargetsItem]):
        repeat_count (float):
        labels (list[str]):
        created_at (str):
        updated_at (str):
        platform_url (str):
        kind (PostApiSuitesByIdDuplicateResponse201Kind | Unset): custom is a hand-assembled run plan; folder is a test
            suite that groups scenarios filed into it. Absent on servers that predate test suites.
        scope (None | PostApiSuitesByIdDuplicateResponse201ScopeType0Type0 |
            PostApiSuitesByIdDuplicateResponse201ScopeType0Type1 | PostApiSuitesByIdDuplicateResponse201ScopeType0Type2 |
            PostApiSuitesByIdDuplicateResponse201ScopeType0Type3 | Unset):
        max_parallel (int | None | Unset): The most runs of the suite in flight at once, or null to queue them all at
            once. 1 runs the scenarios one at a time. Always null for a folder. Absent on servers that predate the setting.
    """

    id: str
    name: str
    slug: str
    description: None | str
    scenario_ids: list[str]
    targets: list[PostApiSuitesByIdDuplicateResponse201TargetsItem]
    repeat_count: float
    labels: list[str]
    created_at: str
    updated_at: str
    platform_url: str
    kind: PostApiSuitesByIdDuplicateResponse201Kind | Unset = UNSET
    scope: (
        None
        | PostApiSuitesByIdDuplicateResponse201ScopeType0Type0
        | PostApiSuitesByIdDuplicateResponse201ScopeType0Type1
        | PostApiSuitesByIdDuplicateResponse201ScopeType0Type2
        | PostApiSuitesByIdDuplicateResponse201ScopeType0Type3
        | Unset
    ) = UNSET
    max_parallel: int | None | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_0 import (
            PostApiSuitesByIdDuplicateResponse201ScopeType0Type0,
        )
        from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_1 import (
            PostApiSuitesByIdDuplicateResponse201ScopeType0Type1,
        )
        from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_2 import (
            PostApiSuitesByIdDuplicateResponse201ScopeType0Type2,
        )
        from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_3 import (
            PostApiSuitesByIdDuplicateResponse201ScopeType0Type3,
        )

        id = self.id

        name = self.name

        slug = self.slug

        description: None | str
        description = self.description

        scenario_ids = self.scenario_ids

        targets = []
        for targets_item_data in self.targets:
            targets_item = targets_item_data.to_dict()
            targets.append(targets_item)

        repeat_count = self.repeat_count

        labels = self.labels

        created_at = self.created_at

        updated_at = self.updated_at

        platform_url = self.platform_url

        kind: str | Unset = UNSET
        if not isinstance(self.kind, Unset):
            kind = self.kind.value

        scope: dict[str, Any] | None | Unset
        if isinstance(self.scope, Unset):
            scope = UNSET
        elif isinstance(self.scope, PostApiSuitesByIdDuplicateResponse201ScopeType0Type0):
            scope = self.scope.to_dict()
        elif isinstance(self.scope, PostApiSuitesByIdDuplicateResponse201ScopeType0Type1):
            scope = self.scope.to_dict()
        elif isinstance(self.scope, PostApiSuitesByIdDuplicateResponse201ScopeType0Type2):
            scope = self.scope.to_dict()
        elif isinstance(self.scope, PostApiSuitesByIdDuplicateResponse201ScopeType0Type3):
            scope = self.scope.to_dict()
        else:
            scope = self.scope

        max_parallel: int | None | Unset
        if isinstance(self.max_parallel, Unset):
            max_parallel = UNSET
        else:
            max_parallel = self.max_parallel

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "name": name,
                "slug": slug,
                "description": description,
                "scenarioIds": scenario_ids,
                "targets": targets,
                "repeatCount": repeat_count,
                "labels": labels,
                "createdAt": created_at,
                "updatedAt": updated_at,
                "platformUrl": platform_url,
            }
        )
        if kind is not UNSET:
            field_dict["kind"] = kind
        if scope is not UNSET:
            field_dict["scope"] = scope
        if max_parallel is not UNSET:
            field_dict["maxParallel"] = max_parallel

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_0 import (
            PostApiSuitesByIdDuplicateResponse201ScopeType0Type0,
        )
        from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_1 import (
            PostApiSuitesByIdDuplicateResponse201ScopeType0Type1,
        )
        from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_2 import (
            PostApiSuitesByIdDuplicateResponse201ScopeType0Type2,
        )
        from ..models.post_api_suites_by_id_duplicate_response_201_scope_type_0_type_3 import (
            PostApiSuitesByIdDuplicateResponse201ScopeType0Type3,
        )
        from ..models.post_api_suites_by_id_duplicate_response_201_targets_item import (
            PostApiSuitesByIdDuplicateResponse201TargetsItem,
        )

        d = dict(src_dict)
        id = d.pop("id")

        name = d.pop("name")

        slug = d.pop("slug")

        def _parse_description(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        description = _parse_description(d.pop("description"))

        scenario_ids = cast(list[str], d.pop("scenarioIds"))

        targets = []
        _targets = d.pop("targets")
        for targets_item_data in _targets:
            targets_item = PostApiSuitesByIdDuplicateResponse201TargetsItem.from_dict(targets_item_data)

            targets.append(targets_item)

        repeat_count = d.pop("repeatCount")

        labels = cast(list[str], d.pop("labels"))

        created_at = d.pop("createdAt")

        updated_at = d.pop("updatedAt")

        platform_url = d.pop("platformUrl")

        _kind = d.pop("kind", UNSET)
        kind: PostApiSuitesByIdDuplicateResponse201Kind | Unset
        if isinstance(_kind, Unset):
            kind = UNSET
        else:
            kind = PostApiSuitesByIdDuplicateResponse201Kind(_kind)

        def _parse_scope(
            data: object,
        ) -> (
            None
            | PostApiSuitesByIdDuplicateResponse201ScopeType0Type0
            | PostApiSuitesByIdDuplicateResponse201ScopeType0Type1
            | PostApiSuitesByIdDuplicateResponse201ScopeType0Type2
            | PostApiSuitesByIdDuplicateResponse201ScopeType0Type3
            | Unset
        ):
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                scope_type_0_type_0 = PostApiSuitesByIdDuplicateResponse201ScopeType0Type0.from_dict(data)

                return scope_type_0_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                scope_type_0_type_1 = PostApiSuitesByIdDuplicateResponse201ScopeType0Type1.from_dict(data)

                return scope_type_0_type_1
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                scope_type_0_type_2 = PostApiSuitesByIdDuplicateResponse201ScopeType0Type2.from_dict(data)

                return scope_type_0_type_2
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                scope_type_0_type_3 = PostApiSuitesByIdDuplicateResponse201ScopeType0Type3.from_dict(data)

                return scope_type_0_type_3
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(
                None
                | PostApiSuitesByIdDuplicateResponse201ScopeType0Type0
                | PostApiSuitesByIdDuplicateResponse201ScopeType0Type1
                | PostApiSuitesByIdDuplicateResponse201ScopeType0Type2
                | PostApiSuitesByIdDuplicateResponse201ScopeType0Type3
                | Unset,
                data,
            )

        scope = _parse_scope(d.pop("scope", UNSET))

        def _parse_max_parallel(data: object) -> int | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(int | None | Unset, data)

        max_parallel = _parse_max_parallel(d.pop("maxParallel", UNSET))

        post_api_suites_by_id_duplicate_response_201 = cls(
            id=id,
            name=name,
            slug=slug,
            description=description,
            scenario_ids=scenario_ids,
            targets=targets,
            repeat_count=repeat_count,
            labels=labels,
            created_at=created_at,
            updated_at=updated_at,
            platform_url=platform_url,
            kind=kind,
            scope=scope,
            max_parallel=max_parallel,
        )

        return post_api_suites_by_id_duplicate_response_201
