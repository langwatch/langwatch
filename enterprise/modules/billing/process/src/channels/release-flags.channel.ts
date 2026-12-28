// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";

/** Asks whether a release flag, `release_strict_credits` among them, is on for a tenant. */
export type ReleaseFlagsChannel = Pick<FeatureFlagApi, "isEnabled">;
