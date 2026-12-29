-- Add optional mapped Short Text question ID for respondent name in automated emails
ALTER TABLE "Survey"
ADD COLUMN IF NOT EXISTS "autoEmailNameQuestionId" INTEGER;
