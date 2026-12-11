ALTER TABLE "Memory" DROP CONSTRAINT "Memory_scope_owner_check";

ALTER TABLE "Memory" ADD CONSTRAINT "Memory_scope_owner_check" CHECK (
    ("scope" = 'USER' AND "userId" IS NOT NULL AND "clientId" IS NULL)
    OR ("scope" = 'ORGANIZATION' AND "userId" IS NULL AND "clientId" IS NULL)
    OR ("scope" = 'CLIENT' AND "userId" IS NULL AND "clientId" IS NOT NULL)
);
