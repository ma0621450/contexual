-- Account-level MFA recovery support.
--
-- hasChosenPassword defaults to TRUE for every existing row. That preserves
-- password reauthentication. It does not mark Google-only accounts as
-- password accounts, and it does not mark password accounts as Google-only.
-- New Google-created accounts set the flag false in application code.
-- A person who later chooses a password sets it true.
--
-- Rollback:
--   DROP TABLE "MfaGoogleReauthProof";
--   DROP TABLE "MfaGoogleReauth";
--   DROP TABLE "MfaRecoveryReveal";
--   ALTER TABLE "User" DROP COLUMN "hasChosenPassword";
-- In-flight Google challenges and unretrieved recovery-code copies are
-- discarded. Password reauthentication returns to the previous behavior.

ALTER TABLE "User" ADD COLUMN "hasChosenPassword" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "MfaRecoveryReveal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "iv" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MfaRecoveryReveal_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MfaGoogleReauth" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "nonceHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MfaGoogleReauth_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MfaGoogleReauthProof" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MfaGoogleReauthProof_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MfaRecoveryReveal_userId_sessionId_idx" ON "MfaRecoveryReveal"("userId", "sessionId");
CREATE INDEX "MfaRecoveryReveal_expiresAt_idx" ON "MfaRecoveryReveal"("expiresAt");
CREATE UNIQUE INDEX "MfaGoogleReauth_nonceHash_key" ON "MfaGoogleReauth"("nonceHash");
CREATE INDEX "MfaGoogleReauth_userId_expiresAt_idx" ON "MfaGoogleReauth"("userId", "expiresAt");
CREATE UNIQUE INDEX "MfaGoogleReauthProof_tokenHash_key" ON "MfaGoogleReauthProof"("tokenHash");
CREATE INDEX "MfaGoogleReauthProof_userId_expiresAt_idx" ON "MfaGoogleReauthProof"("userId", "expiresAt");

ALTER TABLE "MfaRecoveryReveal" ADD CONSTRAINT "MfaRecoveryReveal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MfaGoogleReauth" ADD CONSTRAINT "MfaGoogleReauth_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MfaGoogleReauthProof" ADD CONSTRAINT "MfaGoogleReauthProof_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
