-- Existing workspaces keep today's public-link behavior.
CREATE TYPE "PublicSharingPolicy" AS ENUM ('ENABLED', 'ORGANIZATION_ONLY', 'DISABLED');
CREATE TYPE "PublicShareMaxExpiry" AS ENUM ('HOUR', 'DAY', 'WEEK', 'UNLIMITED');

ALTER TABLE "Organization"
  ADD COLUMN "publicSharingPolicy" "PublicSharingPolicy" NOT NULL DEFAULT 'ENABLED',
  ADD COLUMN "publicShareMaxExpiry" "PublicShareMaxExpiry" NOT NULL DEFAULT 'UNLIMITED';
