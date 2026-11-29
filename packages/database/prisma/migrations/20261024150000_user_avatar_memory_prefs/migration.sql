-- AlterTable
ALTER TABLE "User" ADD COLUMN "avatarStorageKey" TEXT;
ALTER TABLE "User" ADD COLUMN "avatarContentType" TEXT;
ALTER TABLE "User" ADD COLUMN "generateMemoryFromChats" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "includeSensitiveTopicsInMemory" BOOLEAN NOT NULL DEFAULT false;
