import { EmailCta, EmailNote } from './base-email.template';

export const DEFAULT_AUTO_EMAIL_SUBJECT =
  'Thank you for completing {{survey_title}}';

export const DEFAULT_AUTO_EMAIL_BODY =
  'Thank you for taking the time to complete {{survey_title}}. Your response has been recorded successfully.\n\nWe truly appreciate your feedback.';

const SIMPLE_EMAIL_REGEX =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export const isValidEmailAddress = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 254) return false;
  if (/[\r\n]/.test(trimmed)) return false;
  return SIMPLE_EMAIL_REGEX.test(trimmed);
};

export const isSafeHttpUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

export const extractEmailFromResponseAnswer = (
  answer: unknown,
): string | null => {
  if (answer == null) return null;

  if (typeof answer === 'string') {
    const trimmed = answer.trim();
    if (!trimmed) return null;
    if (isValidEmailAddress(trimmed)) return trimmed;

    // Handle JSON-encoded string answers (e.g. "\"user@example.com\"")
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string' && isValidEmailAddress(parsed)) {
        return parsed.trim();
      }
      if (parsed && typeof parsed === 'object') {
        const candidate =
          (parsed as any).value ??
          (parsed as any).text ??
          (parsed as any).email;
        if (isValidEmailAddress(candidate)) {
          return candidate.trim();
        }
      }
    } catch {
      // Not JSON — ignore
    }
    return null;
  }

  if (typeof answer === 'object') {
    const candidate =
      (answer as any).value ?? (answer as any).text ?? (answer as any).email;
    if (isValidEmailAddress(candidate)) {
      return candidate.trim();
    }
  }

  return null;
};

export const interpolateAutoEmailTemplate = (
  template: string,
  vars: { surveyTitle: string; respondentName?: string },
): string => {
  const safeSurveyTitle = (vars.surveyTitle || 'this survey').trim();
  const safeRespondentName = (vars.respondentName || 'there').trim();

  return template
    .replace(/\{\{\s*survey_title\s*\}\}/gi, safeSurveyTitle)
    .replace(/\{\{\s*respondent_name\s*\}\}/gi, safeRespondentName);
};

export interface BuildSurveyAutoEmailParams {
  surveyTitle: string;
  respondentName?: string | null;
  subject?: string | null;
  body?: string | null;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  replyTo?: string | null;
  creatorEmail?: string | null;
  isTest?: boolean;
}

export interface BuiltSurveyAutoEmail {
  subject: string;
  greeting: string;
  text: string;
  cta?: EmailCta;
  replyTo?: string;
  note?: EmailNote;
  footerNote: string;
}

export const buildSurveyAutoEmail = ({
  surveyTitle,
  respondentName,
  subject,
  body,
  ctaLabel,
  ctaUrl,
  replyTo,
  creatorEmail,
  isTest = false,
}: BuildSurveyAutoEmailParams): BuiltSurveyAutoEmail => {
  const resolvedSurveyTitle = (surveyTitle || 'Survey').trim();
  const cleanName = (respondentName || '').trim();
  const vars = {
    surveyTitle: resolvedSurveyTitle,
    respondentName: cleanName || 'there',
  };

  const rawSubject = (subject || '').trim() || DEFAULT_AUTO_EMAIL_SUBJECT;
  const interpolatedSubject = interpolateAutoEmailTemplate(rawSubject, vars)
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const finalSubject = isTest
    ? `Preview: ${interpolatedSubject}`
    : interpolatedSubject;

  const rawBody = (body || '').trim() || DEFAULT_AUTO_EMAIL_BODY;
  const finalText = interpolateAutoEmailTemplate(rawBody, vars);

  const greeting = cleanName ? `Hello ${cleanName},` : 'Hello,';

  const trimmedCtaLabel = (ctaLabel || '').trim();
  const trimmedCtaUrl = (ctaUrl || '').trim();
  const cta: EmailCta | undefined =
    trimmedCtaLabel && isSafeHttpUrl(trimmedCtaUrl)
      ? {
          label: trimmedCtaLabel,
          url: trimmedCtaUrl,
        }
      : undefined;

  // Only set Reply-To when explicitly configured by the creator; auto-setting a personal
  // @gmail.com Reply-To on a custom-domain From address triggers MailChannels [CS] blocks.
  const resolvedReplyTo = isValidEmailAddress(replyTo)
    ? replyTo.trim()
    : undefined;

  const note: EmailNote | undefined = isTest
    ? {
        label: 'Preview',
        text: 'This is a preview of your automated confirmation email. Respondents will receive this message automatically after submitting your survey.',
      }
    : undefined;

  const footerNote = `You received this email because you completed "${resolvedSurveyTitle}" on SurveyGeek.`;

  return {
    subject: finalSubject,
    greeting,
    text: finalText,
    cta,
    replyTo: resolvedReplyTo,
    note,
    footerNote,
  };
};
