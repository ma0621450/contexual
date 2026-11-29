-- Connector platform (Google Drive first) + StoredFile visibility.

CREATE TYPE "ConnectorProvider" AS ENUM ('GOOGLE_DRIVE');
CREATE TYPE "ConnectorScope" AS ENUM ('ORGANIZATION', 'USER');
CREATE TYPE "ConnectorConnectionStatus" AS ENUM ('ACTIVE', 'NEEDS_REAUTH', 'DISABLED');
CREATE TYPE "ConnectorSyncJobStatus" AS ENUM (
  'PENDING',
  'PROCESSING',
  'RETRY',
  'COMPLETED',
  'FAILED'
);
CREATE TYPE "FileVisibility" AS ENUM ('ORGANIZATION', 'USER');

ALTER TABLE "StoredFile"
  ADD COLUMN "visibility" "FileVisibility" NOT NULL DEFAULT 'ORGANIZATION',
  ADD COLUMN "ownerUserId" TEXT,
  ADD COLUMN "sourceConnectionId" TEXT;

CREATE TABLE "ConnectorConnection" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT,
  "provider" "ConnectorProvider" NOT NULL,
  "scope" "ConnectorScope" NOT NULL,
  "status" "ConnectorConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
  "accessTokenCiphertext" TEXT NOT NULL,
  "accessTokenIv" TEXT NOT NULL,
  "refreshTokenCiphertext" TEXT,
  "refreshTokenIv" TEXT,
  "tokenExpiresAt" TIMESTAMP(3),
  "externalAccountId" TEXT,
  "externalAccountEmail" TEXT,
  "config" JSONB,
  "syncCursor" TEXT,
  "lastSyncedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "connectedById" TEXT,
  "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ConnectorConnection_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ConnectorConnection_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorConnection_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorConnection_connectedById_fkey"
    FOREIGN KEY ("connectedById") REFERENCES "User"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "ConnectorSyncJob" (
  "id" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "status" "ConnectorSyncJobStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INT NOT NULL DEFAULT 0,
  "maxAttempts" INT NOT NULL DEFAULT 5,
  "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" TEXT,
  "lastErrorCode" TEXT,
  "lastErrorMessage" TEXT,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ConnectorSyncJob_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ConnectorSyncJob_connectionId_fkey"
    FOREIGN KEY ("connectionId") REFERENCES "ConnectorConnection"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorSyncJob_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "ConnectorItem" (
  "id" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "externalRevision" TEXT,
  "name" TEXT NOT NULL,
  "mimeType" TEXT,
  "storedFileId" TEXT,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ConnectorItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ConnectorItem_connectionId_fkey"
    FOREIGN KEY ("connectionId") REFERENCES "ConnectorConnection"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorItem_storedFileId_fkey"
    FOREIGN KEY ("storedFileId") REFERENCES "StoredFile"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

ALTER TABLE "StoredFile"
  ADD CONSTRAINT "StoredFile_ownerUserId_fkey"
    FOREIGN KEY ("ownerUserId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "StoredFile_sourceConnectionId_fkey"
    FOREIGN KEY ("sourceConnectionId") REFERENCES "ConnectorConnection"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "StoredFile_organizationId_visibility_ownerUserId_idx"
  ON "StoredFile"("organizationId", "visibility", "ownerUserId");
CREATE INDEX "StoredFile_sourceConnectionId_idx"
  ON "StoredFile"("sourceConnectionId");

CREATE INDEX "ConnectorConnection_organizationId_provider_idx"
  ON "ConnectorConnection"("organizationId", "provider");
CREATE INDEX "ConnectorConnection_organizationId_userId_provider_idx"
  ON "ConnectorConnection"("organizationId", "userId", "provider");
CREATE INDEX "ConnectorConnection_connectedById_idx"
  ON "ConnectorConnection"("connectedById");

-- One org-scoped connection per provider; one personal connection per member+provider.
CREATE UNIQUE INDEX "ConnectorConnection_org_provider_unique"
  ON "ConnectorConnection"("organizationId", "provider")
  WHERE "scope" = 'ORGANIZATION';
CREATE UNIQUE INDEX "ConnectorConnection_user_provider_unique"
  ON "ConnectorConnection"("organizationId", "userId", "provider")
  WHERE "scope" = 'USER';

CREATE INDEX "ConnectorSyncJob_status_runAfter_idx"
  ON "ConnectorSyncJob"("status", "runAfter");
CREATE INDEX "ConnectorSyncJob_organizationId_status_runAfter_idx"
  ON "ConnectorSyncJob"("organizationId", "status", "runAfter");
CREATE INDEX "ConnectorSyncJob_connectionId_status_idx"
  ON "ConnectorSyncJob"("connectionId", "status");
CREATE INDEX "ConnectorSyncJob_lockedAt_idx"
  ON "ConnectorSyncJob"("lockedAt");

CREATE UNIQUE INDEX "ConnectorItem_connectionId_externalId_key"
  ON "ConnectorItem"("connectionId", "externalId");
CREATE INDEX "ConnectorItem_organizationId_idx"
  ON "ConnectorItem"("organizationId");
CREATE INDEX "ConnectorItem_storedFileId_idx"
  ON "ConnectorItem"("storedFileId");

ALTER TABLE "ConnectorConnection" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConnectorConnection" FORCE ROW LEVEL SECURITY;
CREATE POLICY "connector_connection_tenant_isolation" ON "ConnectorConnection"
FOR ALL
USING (
  "organizationId" = current_setting('app.organization_id', true)
)
WITH CHECK (
  "organizationId" = current_setting('app.organization_id', true)
);
CREATE POLICY "connector_connection_worker" ON "ConnectorConnection"
FOR ALL
USING (current_setting('app.file_worker', true) = 'true')
WITH CHECK (current_setting('app.file_worker', true) = 'true');

ALTER TABLE "ConnectorSyncJob" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConnectorSyncJob" FORCE ROW LEVEL SECURITY;
CREATE POLICY "connector_sync_job_tenant_isolation" ON "ConnectorSyncJob"
FOR ALL
USING (
  "organizationId" = current_setting('app.organization_id', true)
)
WITH CHECK (
  "organizationId" = current_setting('app.organization_id', true)
);
CREATE POLICY "connector_sync_job_worker" ON "ConnectorSyncJob"
FOR ALL
USING (current_setting('app.file_worker', true) = 'true')
WITH CHECK (current_setting('app.file_worker', true) = 'true');

ALTER TABLE "ConnectorItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConnectorItem" FORCE ROW LEVEL SECURITY;
CREATE POLICY "connector_item_tenant_isolation" ON "ConnectorItem"
FOR ALL
USING (
  "organizationId" = current_setting('app.organization_id', true)
)
WITH CHECK (
  "organizationId" = current_setting('app.organization_id', true)
);
CREATE POLICY "connector_item_worker" ON "ConnectorItem"
FOR ALL
USING (current_setting('app.file_worker', true) = 'true')
WITH CHECK (current_setting('app.file_worker', true) = 'true');
