-- Add free survey support fields to Survey
ALTER TABLE "Survey"
ADD COLUMN IF NOT EXISTS "isFree" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "requireAuth" BOOLEAN NOT NULL DEFAULT true;

-- Allow anonymous guest responses while preserving authenticated user responses
ALTER TABLE "Response"
ALTER COLUMN "userId" DROP NOT NULL,
ADD COLUMN IF NOT EXISTS "guestSessionId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Response_guestSessionId_questionId_key"
ON "Response"("guestSessionId", "questionId");

CREATE INDEX IF NOT EXISTS "Response_surveyId_guestSessionId_idx"
ON "Response"("surveyId", "guestSessionId");
