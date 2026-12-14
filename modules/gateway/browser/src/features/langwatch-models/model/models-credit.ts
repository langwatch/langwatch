/**
 * A prepaid credit balance, once credits exist. Nothing produces one yet: the slot that would show
 * it renders nothing until a caller hands it a value, so no balance is ever invented here.
 */
export type ModelsCreditBalance = Readonly<{ balanceUsd: string }>;
