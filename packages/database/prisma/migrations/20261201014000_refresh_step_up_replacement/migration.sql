-- A step-up replacement is not refresh-token reuse.
-- The old password credential points at the pending challenge that replaced it.
--
-- Rollback:
--   ALTER TABLE "RefreshToken" DROP COLUMN "replacedBySessionId";
-- After rollback, a stale step-up cookie is treated as reuse and can revoke
-- the user's other refresh rows, including that pending challenge.

ALTER TABLE "RefreshToken" ADD COLUMN "replacedBySessionId" TEXT;
