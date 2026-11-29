-- Per-conversation MCP server selection for the chat tool loop.
ALTER TABLE "Conversation"
  ADD COLUMN "mcpServerIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
