UPDATE "OrganizationMcpServer"
SET "enabledTools" = ARRAY[]::TEXT[]
WHERE "enabledTools" IS NULL;

ALTER TABLE "OrganizationMcpServer"
  ALTER COLUMN "enabledTools" SET NOT NULL,
  ALTER COLUMN "enabledTools" SET DEFAULT ARRAY[]::TEXT[];
