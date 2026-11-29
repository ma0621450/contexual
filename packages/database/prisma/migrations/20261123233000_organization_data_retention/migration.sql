-- Existing organizations keep data until someone deletes it.
ALTER TABLE "Organization"
  ADD COLUMN "conversationRetentionDays" INTEGER,
  ADD COLUMN "fileRetentionDays" INTEGER;

ALTER TABLE "Organization"
  ADD CONSTRAINT "Organization_conversationRetentionDays_check"
  CHECK (
    "conversationRetentionDays" IS NULL
    OR "conversationRetentionDays" IN (30, 60, 90, 180, 365)
  ),
  ADD CONSTRAINT "Organization_fileRetentionDays_check"
  CHECK (
    "fileRetentionDays" IS NULL
    OR "fileRetentionDays" IN (30, 60, 90, 180, 365)
  );

ALTER TABLE "Conversation"
  ADD COLUMN "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Prefer the newest message. Conversations with no messages keep their creation time.
UPDATE "Conversation" AS conversation
SET "lastActivityAt" = COALESCE(
  (
    SELECT MAX(message."createdAt")
    FROM "Message" AS message
    WHERE message."conversationId" = conversation."id"
  ),
  conversation."createdAt"
);

CREATE INDEX "Conversation_organizationId_lastActivityAt_idx"
  ON "Conversation"("organizationId", "lastActivityAt");

CREATE TYPE "DataRetentionTargetType" AS ENUM ('CONVERSATION', 'FILE');
CREATE TYPE "DataRetentionJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'RETRY', 'COMPLETED', 'FAILED');

CREATE TABLE "DataRetentionJob" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "targetType" "DataRetentionTargetType" NOT NULL,
  "targetId" TEXT NOT NULL,
  "storageKey" TEXT,
  "status" "DataRetentionJobStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" TEXT,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "DataRetentionJob_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DataRetentionJob_organizationId_targetType_targetId_key"
  ON "DataRetentionJob"("organizationId", "targetType", "targetId");
CREATE INDEX "DataRetentionJob_organizationId_status_runAfter_idx"
  ON "DataRetentionJob"("organizationId", "status", "runAfter");
CREATE INDEX "DataRetentionJob_lockedAt_idx" ON "DataRetentionJob"("lockedAt");

ALTER TABLE "DataRetentionJob"
  ADD CONSTRAINT "DataRetentionJob_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DataRetentionJob" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DataRetentionJob" FORCE ROW LEVEL SECURITY;
CREATE POLICY "data_retention_job_tenant_isolation" ON "DataRetentionJob"
FOR ALL
USING (
  "organizationId" = current_setting('app.organization_id', true)
)
WITH CHECK (
  "organizationId" = current_setting('app.organization_id', true)
);
