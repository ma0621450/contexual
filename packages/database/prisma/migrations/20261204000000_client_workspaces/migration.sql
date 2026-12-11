-- CreateEnum
CREATE TYPE "ClientWorkspaceStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ClientAssignmentRole" AS ENUM ('MANAGER', 'CONTRIBUTOR', 'VIEWER');

-- CreateEnum
CREATE TYPE "ClientAccessMode" AS ENUM ('RESTRICTED', 'SHARED');

-- CreateEnum
CREATE TYPE "ClientAssetKind" AS ENUM ('LOGO', 'GUIDELINE', 'REFERENCE', 'OTHER');

-- CreateEnum
CREATE TYPE "ClientBudgetEnforcement" AS ENUM ('OFF', 'SOFT', 'HARD');

-- CreateEnum
CREATE TYPE "ClientBudgetNoticeStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "UsageLogStatus" AS ENUM ('COMPLETED', 'INTERRUPTED', 'MISSING_USAGE');

-- AlterEnum
ALTER TYPE "MemoryScope" ADD VALUE 'CLIENT';

-- AlterTable
ALTER TABLE "ChatFolder" ADD COLUMN     "clientId" TEXT;

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "clientId" TEXT;

-- AlterTable
ALTER TABLE "Membership" ADD COLUMN     "activeClientId" TEXT;

-- AlterTable
ALTER TABLE "Memory" ADD COLUMN     "clientId" TEXT;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "clientAccessMode" "ClientAccessMode" NOT NULL DEFAULT 'RESTRICTED';

-- AlterTable
ALTER TABLE "StoredFile" ADD COLUMN     "clientId" TEXT;

-- AlterTable
ALTER TABLE "UsageLog" ADD COLUMN     "clientId" TEXT,
ADD COLUMN     "requestId" TEXT,
ADD COLUMN     "status" "UsageLogStatus";

-- AlterTable
ALTER TABLE "UsageReservation" ADD COLUMN     "clientId" TEXT;

-- CreateTable
CREATE TABLE "ClientWorkspace" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "referenceCode" TEXT,
    "status" "ClientWorkspaceStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientWorkspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientAssignment" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "ClientAssignmentRole" NOT NULL,
    "assignedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientBrandKit" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "displayName" TEXT,
    "website" TEXT,
    "description" TEXT,
    "primaryColor" TEXT,
    "secondaryColor" TEXT,
    "typeface" TEXT,
    "tone" TEXT,
    "writingStyle" TEXT,
    "preferredVocabulary" TEXT,
    "phrasesToAvoid" TEXT,
    "audience" TEXT,
    "customInstructions" TEXT,
    "goodExamples" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientBrandKit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientAsset" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "kind" "ClientAssetKind" NOT NULL DEFAULT 'REFERENCE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientModelPolicy" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "allowedModelIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "defaultModel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientModelPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientBudget" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "monthlyLimitCents" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "enforcement" "ClientBudgetEnforcement" NOT NULL DEFAULT 'OFF',
    "warningPercentages" INTEGER[] DEFAULT ARRAY[80, 100]::INTEGER[],
    "spentCents" INTEGER NOT NULL DEFAULT 0,
    "periodStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientBudget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientBudgetNotice" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "periodStartedAt" TIMESTAMP(3) NOT NULL,
    "thresholdPercent" INTEGER NOT NULL,
    "status" "ClientBudgetNoticeStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientBudgetNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientUsageExportJob" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT,
    "requestedById" TEXT NOT NULL,
    "status" "OrganizationExportJobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "lockedBy" TEXT,
    "lastError" TEXT,
    "storageKey" TEXT,
    "byteSize" INTEGER,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientUsageExportJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClientWorkspace_organizationId_status_idx" ON "ClientWorkspace"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ClientWorkspace_organizationId_id_key" ON "ClientWorkspace"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ClientWorkspace_organizationId_referenceCode_key" ON "ClientWorkspace"("organizationId", "referenceCode");

-- CreateIndex
CREATE INDEX "ClientAssignment_organizationId_userId_idx" ON "ClientAssignment"("organizationId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientAssignment_clientId_userId_key" ON "ClientAssignment"("clientId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientBrandKit_clientId_key" ON "ClientBrandKit"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientBrandKit_organizationId_clientId_key" ON "ClientBrandKit"("organizationId", "clientId");

-- CreateIndex
CREATE INDEX "ClientAsset_organizationId_clientId_idx" ON "ClientAsset"("organizationId", "clientId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientAsset_clientId_fileId_key" ON "ClientAsset"("clientId", "fileId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientModelPolicy_clientId_key" ON "ClientModelPolicy"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientModelPolicy_organizationId_clientId_key" ON "ClientModelPolicy"("organizationId", "clientId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientBudget_clientId_key" ON "ClientBudget"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientBudget_organizationId_clientId_key" ON "ClientBudget"("organizationId", "clientId");

-- CreateIndex
CREATE INDEX "ClientBudgetNotice_status_runAfter_idx" ON "ClientBudgetNotice"("status", "runAfter");

-- CreateIndex
CREATE UNIQUE INDEX "ClientBudgetNotice_clientId_periodStartedAt_thresholdPercen_key" ON "ClientBudgetNotice"("clientId", "periodStartedAt", "thresholdPercent");

-- CreateIndex
CREATE INDEX "ClientUsageExportJob_organizationId_status_runAfter_idx" ON "ClientUsageExportJob"("organizationId", "status", "runAfter");

-- CreateIndex
CREATE INDEX "ChatFolder_organizationId_clientId_idx" ON "ChatFolder"("organizationId", "clientId");

-- CreateIndex
CREATE INDEX "Conversation_organizationId_clientId_updatedAt_idx" ON "Conversation"("organizationId", "clientId", "updatedAt");

-- CreateIndex
CREATE INDEX "Memory_organizationId_clientId_scope_idx" ON "Memory"("organizationId", "clientId", "scope");

-- CreateIndex
CREATE INDEX "StoredFile_organizationId_clientId_createdAt_idx" ON "StoredFile"("organizationId", "clientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StoredFile_organizationId_id_key" ON "StoredFile"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "UsageLog_requestId_key" ON "UsageLog"("requestId");

-- CreateIndex
CREATE INDEX "UsageLog_organizationId_clientId_createdAt_idx" ON "UsageLog"("organizationId", "clientId", "createdAt");

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_organizationId_activeClientId_fkey" FOREIGN KEY ("organizationId", "activeClientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatFolder" ADD CONSTRAINT "ChatFolder_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageLog" ADD CONSTRAINT "UsageLog_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageReservation" ADD CONSTRAINT "UsageReservation_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientWorkspace" ADD CONSTRAINT "ClientWorkspace_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientWorkspace" ADD CONSTRAINT "ClientWorkspace_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientAssignment" ADD CONSTRAINT "ClientAssignment_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientAssignment" ADD CONSTRAINT "ClientAssignment_userId_organizationId_fkey" FOREIGN KEY ("userId", "organizationId") REFERENCES "Membership"("userId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientAssignment" ADD CONSTRAINT "ClientAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientAssignment" ADD CONSTRAINT "ClientAssignment_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientBrandKit" ADD CONSTRAINT "ClientBrandKit_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientAsset" ADD CONSTRAINT "ClientAsset_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientAsset" ADD CONSTRAINT "ClientAsset_organizationId_fileId_fkey" FOREIGN KEY ("organizationId", "fileId") REFERENCES "StoredFile"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientModelPolicy" ADD CONSTRAINT "ClientModelPolicy_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientBudget" ADD CONSTRAINT "ClientBudget_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientBudgetNotice" ADD CONSTRAINT "ClientBudgetNotice_organizationId_clientId_fkey" FOREIGN KEY ("organizationId", "clientId") REFERENCES "ClientWorkspace"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Organization RLS only. Client isolation stays in the API.
ALTER TABLE "ClientWorkspace" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientWorkspace" FORCE ROW LEVEL SECURITY;
CREATE POLICY "client_workspace_tenant_isolation" ON "ClientWorkspace"
FOR ALL
USING ("organizationId" = current_setting('app.organization_id', true))
WITH CHECK ("organizationId" = current_setting('app.organization_id', true));

ALTER TABLE "ClientAssignment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientAssignment" FORCE ROW LEVEL SECURITY;
CREATE POLICY "client_assignment_tenant_isolation" ON "ClientAssignment"
FOR ALL
USING ("organizationId" = current_setting('app.organization_id', true))
WITH CHECK ("organizationId" = current_setting('app.organization_id', true));

ALTER TABLE "ClientBrandKit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientBrandKit" FORCE ROW LEVEL SECURITY;
CREATE POLICY "client_brand_kit_tenant_isolation" ON "ClientBrandKit"
FOR ALL
USING ("organizationId" = current_setting('app.organization_id', true))
WITH CHECK ("organizationId" = current_setting('app.organization_id', true));

ALTER TABLE "ClientAsset" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientAsset" FORCE ROW LEVEL SECURITY;
CREATE POLICY "client_asset_tenant_isolation" ON "ClientAsset"
FOR ALL
USING ("organizationId" = current_setting('app.organization_id', true))
WITH CHECK ("organizationId" = current_setting('app.organization_id', true));

ALTER TABLE "ClientModelPolicy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientModelPolicy" FORCE ROW LEVEL SECURITY;
CREATE POLICY "client_model_policy_tenant_isolation" ON "ClientModelPolicy"
FOR ALL
USING ("organizationId" = current_setting('app.organization_id', true))
WITH CHECK ("organizationId" = current_setting('app.organization_id', true));

ALTER TABLE "ClientBudget" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientBudget" FORCE ROW LEVEL SECURITY;
CREATE POLICY "client_budget_tenant_isolation" ON "ClientBudget"
FOR ALL
USING ("organizationId" = current_setting('app.organization_id', true))
WITH CHECK ("organizationId" = current_setting('app.organization_id', true));

ALTER TABLE "ClientBudgetNotice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientBudgetNotice" FORCE ROW LEVEL SECURITY;
CREATE POLICY "client_budget_notice_tenant_isolation" ON "ClientBudgetNotice"
FOR ALL
USING ("organizationId" = current_setting('app.organization_id', true))
WITH CHECK ("organizationId" = current_setting('app.organization_id', true));

ALTER TABLE "ClientUsageExportJob" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientUsageExportJob" FORCE ROW LEVEL SECURITY;
CREATE POLICY "client_usage_export_tenant_isolation" ON "ClientUsageExportJob"
FOR ALL
USING ("organizationId" = current_setting('app.organization_id', true))
WITH CHECK ("organizationId" = current_setting('app.organization_id', true));

