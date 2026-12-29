-- Add conditional CTA logic rules for automated confirmation emails
ALTER TABLE "Survey"
ADD COLUMN IF NOT EXISTS "autoEmailCtaRules" JSONB;
