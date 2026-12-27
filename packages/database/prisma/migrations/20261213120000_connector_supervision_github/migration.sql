-- GitHub provider + universal connector supervision tables.

ALTER TYPE "ConnectorProvider" ADD VALUE 'GITHUB';

CREATE TYPE "ConnectorActionRisk" AS ENUM ('READ', 'LOW_RISK', 'HIGH_RISK');

CREATE TYPE "ConnectorActionStatus" AS ENUM (
  'PENDING',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
  'EXECUTING',
  'EXECUTED',
  'FAILED',
  'CANCELLED'
);

CREATE TYPE "ConnectorLowRiskMode" AS ENUM ('AUTO', 'ASK');

CREATE TABLE "ConnectorActionRequest" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "conversationId" TEXT,
  "messageId" TEXT,
  "connectionId" TEXT,
  "provider" "ConnectorProvider",
  "toolName" TEXT NOT NULL,
  "risk" "ConnectorActionRisk" NOT NULL,
  "title" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "consequences" TEXT NOT NULL,
  "argsJson" JSONB NOT NULL,
  "payloadHash" TEXT NOT NULL,
  "status" "ConnectorActionStatus" NOT NULL DEFAULT 'PENDING',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "approvalTokenHash" TEXT,
  "executionTokenHash" TEXT,
  "tokenUsedAt" TIMESTAMP(3),
  "decidedAt" TIMESTAMP(3),
  "executedAt" TIMESTAMP(3),
  "errorCode" TEXT,
  "errorMessage" TEXT,
  "resultSummary" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ConnectorActionRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ConnectorActionRequest_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorActionRequest_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorActionRequest_connectionId_fkey"
    FOREIGN KEY ("connectionId") REFERENCES "ConnectorConnection"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ConnectorActionRequest_organizationId_userId_idempotencyKey_key"
  ON "ConnectorActionRequest"("organizationId", "userId", "idempotencyKey");
CREATE INDEX "ConnectorActionRequest_organizationId_userId_status_idx"
  ON "ConnectorActionRequest"("organizationId", "userId", "status");
CREATE INDEX "ConnectorActionRequest_expiresAt_idx"
  ON "ConnectorActionRequest"("expiresAt");
CREATE INDEX "ConnectorActionRequest_connectionId_idx"
  ON "ConnectorActionRequest"("connectionId");

CREATE TABLE "ConnectorActionPreference" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "lowRiskMode" "ConnectorLowRiskMode" NOT NULL DEFAULT 'ASK',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ConnectorActionPreference_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ConnectorActionPreference_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorActionPreference_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ConnectorActionPreference_organizationId_userId_key"
  ON "ConnectorActionPreference"("organizationId", "userId");

CREATE TABLE "ConnectorActivityEvent" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "provider" "ConnectorProvider",
  "connectionId" TEXT,
  "toolName" TEXT NOT NULL,
  "risk" "ConnectorActionRisk" NOT NULL,
  "outcome" TEXT NOT NULL,
  "requestId" TEXT,
  "details" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ConnectorActivityEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ConnectorActivityEvent_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorActivityEvent_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorActivityEvent_connectionId_fkey"
    FOREIGN KEY ("connectionId") REFERENCES "ConnectorConnection"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ConnectorActivityEvent_requestId_fkey"
    FOREIGN KEY ("requestId") REFERENCES "ConnectorActionRequest"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "ConnectorActivityEvent_organizationId_userId_createdAt_idx"
  ON "ConnectorActivityEvent"("organizationId", "userId", "createdAt");
CREATE INDEX "ConnectorActivityEvent_requestId_idx"
  ON "ConnectorActivityEvent"("requestId");
CREATE INDEX "ConnectorActivityEvent_connectionId_idx"
  ON "ConnectorActivityEvent"("connectionId");

-- Tenant RLS (matches connector platform pattern).
ALTER TABLE "ConnectorActionRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConnectorActionRequest" FORCE ROW LEVEL SECURITY;
ALTER TABLE "ConnectorActionPreference" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConnectorActionPreference" FORCE ROW LEVEL SECURITY;
ALTER TABLE "ConnectorActivityEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConnectorActivityEvent" FORCE ROW LEVEL SECURITY;

CREATE POLICY connector_action_request_tenant_isolation ON "ConnectorActionRequest"
  USING (
    "organizationId" = current_setting('app.organization_id', true)
    OR current_setting('app.file_worker', true) = '1'
  )
  WITH CHECK (
    "organizationId" = current_setting('app.organization_id', true)
    OR current_setting('app.file_worker', true) = '1'
  );

CREATE POLICY connector_action_preference_tenant_isolation ON "ConnectorActionPreference"
  USING (
    "organizationId" = current_setting('app.organization_id', true)
    OR current_setting('app.file_worker', true) = '1'
  )
  WITH CHECK (
    "organizationId" = current_setting('app.organization_id', true)
    OR current_setting('app.file_worker', true) = '1'
  );

CREATE POLICY connector_activity_event_tenant_isolation ON "ConnectorActivityEvent"
  USING (
    "organizationId" = current_setting('app.organization_id', true)
    OR current_setting('app.file_worker', true) = '1'
  )
  WITH CHECK (
    "organizationId" = current_setting('app.organization_id', true)
    OR current_setting('app.file_worker', true) = '1'
  );
