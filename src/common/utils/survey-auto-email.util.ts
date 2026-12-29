import { EmailCta, EmailNote } from './base-email.template';

export const DEFAULT_AUTO_EMAIL_SUBJECT =
  'Thank you for completing {{survey_title}}';

export const DEFAULT_AUTO_EMAIL_BODY =
  'Hi {{respondent_name}},\n\nThank you for taking the time to complete {{survey_title}}. Your response has been recorded successfully.\n\nWe truly appreciate your feedback.';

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

export const extractTextFromResponseAnswer = (
  answer: unknown,
): string | null => {
  if (answer == null) return null;

  if (typeof answer === 'string') {
    const trimmed = answer.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith('{') || trimmed.startsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed);
        return extractTextFromResponseAnswer(parsed);
      } catch {
        // Plain text
      }
    }
    return trimmed.replace(/[\r\n]+/g, ' ').trim() || null;
  }

  if (typeof answer === 'object') {
    const candidate =
      (answer as any).value ?? (answer as any).text ?? (answer as any).name;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.replace(/[\r\n]+/g, ' ').trim() || null;
    }
  }

  return null;
};

export const interpolateAutoEmailTemplate = (
  template: string,
  vars: { surveyTitle: string; respondentName?: string },
): string => {
  const safeSurveyTitle = (vars.surveyTitle || 'this survey').trim();
  const safeRespondentName = (vars.respondentName || '').trim();

  let result = template.replace(/\{\{\s*survey_title\s*\}\}/gi, safeSurveyTitle);

  if (safeRespondentName) {
    result = result.replace(
      /\{\{\s*respondent_name\s*\}\}/gi,
      safeRespondentName,
    );
  } else {
    // After a salutation (Hi/Hello/Hey/Dear), fall back naturally to "there"
    result = result.replace(
      /\b(hi|hello|hey|dear)(\s+)\{\{\s*respondent_name\s*\}\}/gi,
      '$1$2there',
    );
    // Everywhere else (e.g. "Thank you {{respondent_name}} for..."), omit cleanly without extra spaces
    result = result
      .replace(/[ \t]*\{\{\s*respondent_name\s*\}\}[ \t]*/gi, (match, offset, str) => {
        const before = offset > 0 ? str[offset - 1] : '';
        const after = str[offset + match.length] || '';
        const needsSpace =
          before &&
          after &&
          !/[\s(\["']/.test(before) &&
          !/[\s,.;:!?\])"']/.test(after);
        return needsSpace ? ' ' : '';
      });
  }

  return result;
};

export interface AutoEmailCtaRule {
  optionText: string;
  label?: string;
  url?: string;
  body?: string;
}

export interface AutoEmailCtaConfig {
  mode: 'static' | 'conditional';
  questionId?: number | null;
  rules?: AutoEmailCtaRule[];
}

export const sanitizeAutoEmailCtaConfig = (
  raw: unknown,
): { config: AutoEmailCtaConfig | null; error?: string } => {
  if (raw === null || raw === undefined) {
    return { config: null };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { config: null, error: 'Invalid CTA rules configuration.' };
  }

  const obj = raw as Record<string, any>;
  const mode = obj.mode === 'conditional' ? 'conditional' : 'static';

  if (mode === 'static') {
    return { config: { mode: 'static', questionId: null, rules: [] } };
  }

  const questionId =
    obj.questionId !== null && obj.questionId !== undefined && obj.questionId !== ''
      ? Number(obj.questionId)
      : null;

  if (questionId !== null && (!Number.isInteger(questionId) || questionId <= 0)) {
    return { config: null, error: 'Invalid CTA trigger question ID.' };
  }

  const rawRules = Array.isArray(obj.rules) ? obj.rules : [];
  const sanitizedRules: AutoEmailCtaRule[] = [];

  for (const item of rawRules) {
    if (!item || typeof item !== 'object') continue;
    const optionText = String((item as any).optionText ?? '').trim();
    const label = String((item as any).label ?? '').trim();
    const url = String((item as any).url ?? '').trim();
    const body = String((item as any).body ?? '').trim();

    if (!optionText) continue;
    if (!label && !url && !body) continue; // unmapped option — omit CTA or fall back

    if (label && !url) {
      return {
        config: null,
        error: `Please provide a button URL for option "${optionText}", or clear its button label.`,
      };
    }
    if (url && !label) {
      return {
        config: null,
        error: `Please provide a button label for option "${optionText}", or clear its button URL.`,
      };
    }
    if (url && !isSafeHttpUrl(url)) {
      return {
        config: null,
        error: `CTA URL for option "${optionText}" must be a valid http:// or https:// link.`,
      };
    }

    sanitizedRules.push({
      optionText,
      ...(label && url ? { label, url } : {}),
      ...(body ? { body } : {}),
    });
  }

  return {
    config: {
      mode: 'conditional',
      questionId,
      rules: sanitizedRules,
    },
  };
};

const extractLabelFromOptionValue = (val: unknown): string | null => {
  if (val == null) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{') || trimmed.startsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed);
        return extractLabelFromOptionValue(parsed);
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }
  if (typeof val === 'object') {
    const candidate =
      (val as any).text ?? (val as any).label ?? (val as any).value;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
};

export const extractSelectedOptionLabels = (
  response:
    | {
        answerOption?: unknown;
        answerOptions?: unknown;
        answerText?: unknown;
      }
    | null
    | undefined,
): string[] => {
  if (!response) return [];
  const results: string[] = [];

  // Multiple choice (array of strings or { id, text } objects)
  if (Array.isArray(response.answerOptions)) {
    for (const entry of response.answerOptions) {
      const label = extractLabelFromOptionValue(entry);
      if (label) results.push(label);
    }
  } else if (typeof response.answerOptions === 'string') {
    try {
      const parsed = JSON.parse(response.answerOptions);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          const label = extractLabelFromOptionValue(entry);
          if (label) results.push(label);
        }
      }
    } catch {
      const label = extractLabelFromOptionValue(response.answerOptions);
      if (label) results.push(label);
    }
  }

  // Single choice ({ id, text } or string)
  if (results.length === 0 && response.answerOption != null) {
    const label = extractLabelFromOptionValue(response.answerOption);
    if (label) results.push(label);
  }

  // Fallback to answerText
  if (results.length === 0 && response.answerText != null) {
    const label = extractLabelFromOptionValue(response.answerText);
    if (label) results.push(label);
  }

  return results;
};

export const resolveSurveyAutoEmailCta = ({
  ctaRules,
  selectedOptions,
  fallbackLabel,
  fallbackUrl,
}: {
  ctaRules?: AutoEmailCtaConfig | null;
  selectedOptions?: string[];
  fallbackLabel?: string | null;
  fallbackUrl?: string | null;
}): { cta?: EmailCta; bodyOverride?: string; matchedOption?: string } => {
  const buildValidCta = (
    label?: string | null,
    url?: string | null,
  ): EmailCta | undefined => {
    const l = (label || '').trim();
    const u = (url || '').trim();
    if (l && isSafeHttpUrl(u)) {
      return { label: l, url: u };
    }
    return undefined;
  };

  if (ctaRules?.mode === 'conditional' && Array.isArray(ctaRules.rules)) {
    const ruleMap = new Map<string, AutoEmailCtaRule>();
    for (const rule of ctaRules.rules) {
      const key = (rule.optionText || '').trim().toLowerCase();
      if (key && !ruleMap.has(key)) {
        ruleMap.set(key, rule);
      }
    }

    // Match the respondent's selected option to its configured CTA and/or custom body
    for (const selected of selectedOptions || []) {
      const key = selected.trim().toLowerCase();
      const matched = ruleMap.get(key);
      if (matched) {
        const resolvedCta = buildValidCta(matched.label, matched.url);
        const bodyOverride = (matched.body || '').trim() || undefined;
        if (resolvedCta || bodyOverride) {
          return {
            cta: resolvedCta ?? buildValidCta(fallbackLabel, fallbackUrl),
            ...(bodyOverride ? { bodyOverride } : {}),
            matchedOption: matched.optionText,
          };
        }
      }
    }

    // Optional fallback CTA if no selected option matched a configured rule
    return { cta: buildValidCta(fallbackLabel, fallbackUrl) };
  }

  // Static mode (default)
  return { cta: buildValidCta(fallbackLabel, fallbackUrl) };
};

export interface BuildSurveyAutoEmailParams {
  surveyTitle: string;
  respondentName?: string | null;
  subject?: string | null;
  body?: string | null;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  ctaOverride?: EmailCta;
  replyTo?: string | null;
  creatorEmail?: string | null;
  isTest?: boolean;
  previewNoteText?: string;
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
  ctaOverride,
  replyTo,
  creatorEmail,
  isTest = false,
  previewNoteText,
}: BuildSurveyAutoEmailParams): BuiltSurveyAutoEmail => {
  const resolvedSurveyTitle = (surveyTitle || 'Survey').trim();
  const cleanName = (respondentName || '').trim();
  const vars = {
    surveyTitle: resolvedSurveyTitle,
    respondentName: cleanName,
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

  // Empty string omits the hardcoded template greeting so creators control the full opening in the body
  const greeting = '';

  const trimmedCtaLabel = (ctaLabel || '').trim();
  const trimmedCtaUrl = (ctaUrl || '').trim();
  const cta: EmailCta | undefined =
    ctaOverride ??
    (trimmedCtaLabel && isSafeHttpUrl(trimmedCtaUrl)
      ? {
          label: trimmedCtaLabel,
          url: trimmedCtaUrl,
        }
      : undefined);

  // Only set Reply-To when explicitly configured by the creator; auto-setting a personal
  // @gmail.com Reply-To on a custom-domain From address triggers MailChannels [CS] blocks.
  const resolvedReplyTo = isValidEmailAddress(replyTo)
    ? replyTo.trim()
    : undefined;

  const note: EmailNote | undefined = isTest
    ? {
        label: 'Preview',
        text:
          previewNoteText ||
          'This is a preview of your automated confirmation email. Respondents will receive this message automatically after submitting your survey.',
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
