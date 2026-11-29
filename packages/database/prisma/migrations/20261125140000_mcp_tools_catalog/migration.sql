-- Cache discovered MCP tool definitions for chat turns.
ALTER TABLE "OrganizationMcpServer"
  ADD COLUMN "toolsCatalog" JSONB;
