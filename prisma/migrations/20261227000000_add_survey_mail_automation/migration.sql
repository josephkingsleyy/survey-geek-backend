-- Add configurable mail automation fields to Survey
ALTER TABLE "Survey"
ADD COLUMN IF NOT EXISTS "autoEmailEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "autoEmailQuestionId" INTEGER,
ADD COLUMN IF NOT EXISTS "autoEmailSubject" TEXT,
ADD COLUMN IF NOT EXISTS "autoEmailBody" TEXT,
ADD COLUMN IF NOT EXISTS "autoEmailCtaLabel" TEXT,
ADD COLUMN IF NOT EXISTS "autoEmailCtaUrl" TEXT,
ADD COLUMN IF NOT EXISTS "autoEmailReplyTo" TEXT;
