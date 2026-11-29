-- Request records only. No worker reads these tables in this migration.
-- Partial unique indexes keep one active export and one active deletion per organization.

CREATE TYPE "OrganizationExportJobStatus" AS ENUM (
  'PENDING',
  'PROCESSING',
  'READY',
  'FAILED',
  'EXPIRED',
  'CANCELLED'
);

CREATE TYPE "OrganizationDeletionStatus" AS ENUM (
  'SCHEDULED',
  'CANCELLED',
  'PROCESSING',
  'COMPLETED',
  'FAILED'
);

CREATE TABLE "OrganizationExportJob" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "requestedById" TEXT NOT NULL,
  "status" "OrganizationExportJobStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" TEXT,
  "lastError" TEXT,
  "storageKey" TEXT,
  "byteSize" BIGINT,
  "expiresAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OrganizationExportJob_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OrganizationDeletionRequest" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "requestedById" TEXT NOT NULL,
  "status" "OrganizationDeletionStatus" NOT NULL DEFAULT 'SCHEDULED',
  "scheduledFor" TIMESTAMP(3) NOT NULL,
  "cancelledAt" TIMESTAMP(3),
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "confirmationHash" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "runAfter" TIMESTAMP(3) NOT NULL,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" TEXT,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OrganizationDeletionRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OrganizationExportJob_organizationId_status_runAfter_idx"
  ON "OrganizationExportJob"("organizationId", "status", "runAfter");
CREATE INDEX "OrganizationExportJob_organizationId_createdAt_idx"
  ON "OrganizationExportJob"("organizationId", "createdAt");
CREATE INDEX "OrganizationExportJob_lockedAt_idx"
  ON "OrganizationExportJob"("lockedAt");
CREATE UNIQUE INDEX "OrganizationExportJob_one_active_per_organization"
  ON "OrganizationExportJob"("organizationId")
  WHERE "status" IN ('PENDING', 'PROCESSING', 'READY');

CREATE INDEX "OrganizationDeletionRequest_organizationId_status_runAfter_idx"
  ON "OrganizationDeletionRequest"("organizationId", "status", "runAfter");
CREATE INDEX "OrganizationDeletionRequest_organizationId_createdAt_idx"
  ON "OrganizationDeletionRequest"("organizationId", "createdAt");
CREATE INDEX "OrganizationDeletionRequest_lockedAt_idx"
  ON "OrganizationDeletionRequest"("lockedAt");
CREATE UNIQUE INDEX "OrganizationDeletionRequest_one_active_per_organization"
  ON "OrganizationDeletionRequest"("organizationId")
  WHERE "status" IN ('SCHEDULED', 'PROCESSING');

ALTER TABLE "OrganizationExportJob"
  ADD CONSTRAINT "OrganizationExportJob_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrganizationExportJob"
  ADD CONSTRAINT "OrganizationExportJob_requestedById_fkey"
  FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "OrganizationDeletionRequest"
  ADD CONSTRAINT "OrganizationDeletionRequest_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrganizationDeletionRequest"
  ADD CONSTRAINT "OrganizationDeletionRequest_requestedById_fkey"
  FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "OrganizationExportJob" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OrganizationExportJob" FORCE ROW LEVEL SECURITY;
CREATE POLICY "organization_export_job_tenant_isolation" ON "OrganizationExportJob"
FOR ALL
USING (
  "organizationId" = current_setting('app.organization_id', true)
)
WITH CHECK (
  "organizationId" = current_setting('app.organization_id', true)
);

ALTER TABLE "OrganizationDeletionRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OrganizationDeletionRequest" FORCE ROW LEVEL SECURITY;
CREATE POLICY "organization_deletion_request_tenant_isolation" ON "OrganizationDeletionRequest"
FOR ALL
USING (
  "organizationId" = current_setting('app.organization_id', true)
)
WITH CHECK (
  "organizationId" = current_setting('app.organization_id', true)
);
