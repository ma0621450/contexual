-- Customer MFA storage and session assurance.
-- Existing organizations keep enforcement off.
-- Existing refresh tokens stay normal first-factor sessions, not MFA-verified.

CREATE TYPE "SessionAssurance" AS ENUM ('PASSWORD', 'MFA_PENDING', 'MFA_VERIFIED');

ALTER TABLE "Organization"
  ADD COLUMN "enforceMfa" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "RefreshToken"
  ADD COLUMN "assurance" "SessionAssurance" NOT NULL DEFAULT 'PASSWORD';

CREATE TABLE "UserMfa" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "totpSecretCiphertext" TEXT NOT NULL,
  "totpSecretIv" TEXT NOT NULL,
  "totpConfirmedAt" TIMESTAMP(3),
  "lastAcceptedTotpStep" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "UserMfa_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UserMfa_userId_key" ON "UserMfa"("userId");

ALTER TABLE "UserMfa"
  ADD CONSTRAINT "UserMfa_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "MfaRecoveryCode" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "codeHash" TEXT NOT NULL,
  "usedAt" TIMESTAMP(3),
  "invalidatedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MfaRecoveryCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MfaRecoveryCode_codeHash_key" ON "MfaRecoveryCode"("codeHash");
CREATE INDEX "MfaRecoveryCode_userId_createdAt_idx" ON "MfaRecoveryCode"("userId", "createdAt");

ALTER TABLE "MfaRecoveryCode"
  ADD CONSTRAINT "MfaRecoveryCode_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
