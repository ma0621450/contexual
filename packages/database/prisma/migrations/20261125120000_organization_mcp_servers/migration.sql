-- Org-scoped remote MCP server connections (encrypted optional headers).
CREATE TABLE "OrganizationMcpServer" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "headersCiphertext" TEXT,
  "headersIv" TEXT,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "enabledTools" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "lastError" TEXT,
  "lastConnectedAt" TIMESTAMP(3),
  "connectedById" TEXT,
  "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OrganizationMcpServer_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrganizationMcpServer_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OrganizationMcpServer_connectedById_fkey"
    FOREIGN KEY ("connectedById") REFERENCES "User"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "OrganizationMcpServer_organizationId_name_key"
  ON "OrganizationMcpServer"("organizationId", "name");
CREATE INDEX "OrganizationMcpServer_organizationId_idx"
  ON "OrganizationMcpServer"("organizationId");
CREATE INDEX "OrganizationMcpServer_connectedById_idx"
  ON "OrganizationMcpServer"("connectedById");
