-- The passkey an operator marked for staff access approvals, and the nonce each approval signed (ADR-202).
CREATE TABLE IF NOT EXISTS "StaffAccessApprovalPasskey" (
    "userId" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "passkeyName" TEXT,
    "passkeyCreatedAt" TIMESTAMP(3) NOT NULL,
    "markedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "StaffAccessApprovalPasskey_pkey" PRIMARY KEY ("userId")
);
ALTER TABLE "StaffAccessRequest" ADD COLUMN IF NOT EXISTS "approvalNonce" TEXT;
