-- Authorized file deletion survives a worker crash and cannot be cancelled
-- by a later policy change. The new enum value is not used in this migration.
ALTER TYPE "DataRetentionJobStatus" ADD VALUE 'DELETING';

ALTER TABLE "DataRetentionJob"
  ADD COLUMN "deletionAuthorizedAt" TIMESTAMP(3);
