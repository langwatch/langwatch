-- IRREVERSIBLE: creates the "DashboardSidebarPlacement" table, holding members' sidebar placements.
-- A rollback leaves it in place; dropping it is an operator step confirmed in Ops.
-- Each member's own Add existing and Remove from <area> of a board, per organization and product.
CREATE TABLE IF NOT EXISTS "DashboardSidebarPlacement" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "homeProduct" TEXT NOT NULL,
    "dashboardId" TEXT NOT NULL,
    "placement" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DashboardSidebarPlacement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DashboardSidebarPlacement_member_board_key" ON "DashboardSidebarPlacement"("userId", "organizationId", "homeProduct", "dashboardId");
