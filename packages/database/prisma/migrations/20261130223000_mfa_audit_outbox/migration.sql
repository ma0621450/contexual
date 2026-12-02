-- Durable MFA-reset audit delivery, and a purpose on Google proofs so a
-- password-setup proof cannot disable MFA.
--
-- This migration does not change User.hasChosenPassword. A linked Google
-- identity does not tell a Google-only account from a password account that
-- later linked Google, so no row is reclassified.
--
-- Rollback:
--   DROP TABLE "AuditOutbox";
--   DROP TYPE "AuditOutboxStatus";
--   ALTER TABLE "MfaGoogleReauthProof" DROP COLUMN "purpose";
-- Undelivered audit intents are discarded. Password-setup proofs already
-- issued become ordinary MFA proofs if the column is removed; those proofs
-- expire within five minutes.

CREATE TYPE "AuditOutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'RETRY', 'DELIVERED', 'FAILED');

CREATE TABLE "AuditOutbox" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "status" "AuditOutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 8,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "lockedBy" TEXT,
    "lastError" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuditOutbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AuditOutbox_idempotencyKey_key" ON "AuditOutbox"("idempotencyKey");
CREATE INDEX "AuditOutbox_status_runAfter_idx" ON "AuditOutbox"("status", "runAfter");
CREATE INDEX "AuditOutbox_lockedAt_idx" ON "AuditOutbox"("lockedAt");

ALTER TABLE "MfaGoogleReauthProof" ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'mfa';
