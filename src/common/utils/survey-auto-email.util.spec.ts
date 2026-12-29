import {
  buildSurveyAutoEmail,
  DEFAULT_AUTO_EMAIL_BODY,
  DEFAULT_AUTO_EMAIL_SUBJECT,
  extractEmailFromResponseAnswer,
  extractLeadingSalutation,
  extractSelectedOptionLabels,
  formatRespondentFirstName,
  interpolateAutoEmailTemplate,
  isLikelyRespondentNameQuestion,
  isSafeHttpUrl,
  isValidEmailAddress,
  resolveSurveyAutoEmailCta,
  sanitizeAutoEmailCtaConfig,
} from './survey-auto-email.util';

describe('survey-auto-email.util', () => {
  it('validates email addresses and rejects header injection', () => {
    expect(isValidEmailAddress('ada@example.com')).toBe(true);
    expect(isValidEmailAddress('  ada+survey@sub.example.co.uk  ')).toBe(true);
    expect(isValidEmailAddress('not-an-email')).toBe(false);
    expect(isValidEmailAddress('ada@example.com\r\nBcc:evil@test.com')).toBe(
      false,
    );
    expect(isValidEmailAddress(null)).toBe(false);
  });

  it('allows only http and https CTA URLs', () => {
    expect(isSafeHttpUrl('https://surveygeek.com.ng/guide')).toBe(true);
    expect(isSafeHttpUrl('http://example.com')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,hi')).toBe(false);
    expect(isSafeHttpUrl('not a url')).toBe(false);
  });

  it('extracts valid email addresses from string, JSON, and object answers', () => {
    expect(extractEmailFromResponseAnswer('guest@example.com')).toBe(
      'guest@example.com',
    );
    expect(extractEmailFromResponseAnswer('"guest2@example.com"')).toBe(
      'guest2@example.com',
    );
    expect(
      extractEmailFromResponseAnswer(JSON.stringify({ value: 'a@b.com' })),
    ).toBe('a@b.com');
    expect(extractEmailFromResponseAnswer('hello world')).toBeNull();
  });

  it('interpolates survey_title and respondent_name tokens (including natural blank-name handling)', () => {
    expect(
      interpolateAutoEmailTemplate('Hi {{respondent_name}}, thanks for {{survey_title}}!', {
        surveyTitle: 'Customer Pulse',
        respondentName: 'Ada',
      }),
    ).toBe('Hi Ada, thanks for Customer Pulse!');

    // Missing name after salutation falls back to "there"
    expect(
      interpolateAutoEmailTemplate('Hi {{respondent_name}}, welcome!', {
        surveyTitle: 'Customer Pulse',
        respondentName: '',
      }),
    ).toBe('Hi there, welcome!');

    // Missing name mid-sentence omits cleanly without leaving "there" or double spaces
    expect(
      interpolateAutoEmailTemplate(
        'Thank you  {{respondent_name}} for taking the time to complete {{survey_title}}.',
        {
          surveyTitle: 'Momently Sign Up Form',
          respondentName: '',
        },
      ),
    ).toBe('Thank you for taking the time to complete Momently Sign Up Form.');
  });

  it('builds automated confirmation email with defaults, CTA, omitted default Reply-To, and preview banner', () => {
    const built = buildSurveyAutoEmail({
      surveyTitle: 'Q4 Feedback',
      respondentName: 'Chidi',
      ctaLabel: 'Download Report',
      ctaUrl: 'https://example.com/report',
      creatorEmail: 'owner@example.com',
      isTest: true,
    });

    expect(built.subject).toBe(
      `Preview: ${DEFAULT_AUTO_EMAIL_SUBJECT.replace('{{survey_title}}', 'Q4 Feedback')}`,
    );
    expect(built.greeting).toBe('Hi Chidi,');
    expect(built.text).toBe(
      'Thank you for taking the time to complete Q4 Feedback. Your response has been recorded successfully.\n\nWe truly appreciate your feedback.',
    );
    expect(built.cta).toEqual({
      label: 'Download Report',
      url: 'https://example.com/report',
    });
    expect(built.replyTo).toBeUndefined();
    expect(built.note?.label).toBe('Preview');
    expect(built.footerNote).toContain('Q4 Feedback');
  });

  it('prefers custom Reply-To over creator email and omits unsafe CTA URLs', () => {
    const built = buildSurveyAutoEmail({
      surveyTitle: 'Product Survey',
      subject: 'Thanks!',
      body: 'We got your answers.',
      ctaLabel: 'Click',
      ctaUrl: 'javascript:alert(1)',
      replyTo: 'support@brand.com',
      creatorEmail: 'owner@example.com',
    });

    expect(built.replyTo).toBe('support@brand.com');
    expect(built.cta).toBeUndefined();
    expect(built.note).toBeUndefined();
  });

  it('sanitizes conditional CTA rules and rejects incomplete or unsafe URLs', () => {
    const valid = sanitizeAutoEmailCtaConfig({
      mode: 'conditional',
      questionId: 42,
      rules: [
        { optionText: 'Option A', label: 'Go A', url: 'https://a.example.com' },
        { optionText: 'Option B', label: '', url: '' }, // unmapped skipped cleanly
      ],
    });
    expect(valid.error).toBeUndefined();
    expect(valid.config).toEqual({
      mode: 'conditional',
      questionId: 42,
      rules: [
        { optionText: 'Option A', label: 'Go A', url: 'https://a.example.com' },
      ],
    });

    const unsafe = sanitizeAutoEmailCtaConfig({
      mode: 'conditional',
      questionId: 42,
      rules: [
        { optionText: 'Option A', label: 'Bad', url: 'javascript:alert(1)' },
      ],
    });
    expect(unsafe.error).toContain('http:// or https://');

    const missingUrl = sanitizeAutoEmailCtaConfig({
      mode: 'conditional',
      questionId: 42,
      rules: [{ optionText: 'Option A', label: 'Only Label', url: '' }],
    });
    expect(missingUrl.error).toContain('button URL');
  });

  it('extracts selected option labels from Single Choice and Multiple Choice responses', () => {
    expect(
      extractSelectedOptionLabels({
        answerOption: { id: 1, text: 'Starter Plan' },
      }),
    ).toEqual(['Starter Plan']);

    expect(
      extractSelectedOptionLabels({
        answerOptions: [
          { id: 1, text: 'Design' },
          { id: 2, text: 'Engineering' },
        ],
      }),
    ).toEqual(['Design', 'Engineering']);
  });

  it('resolves conditional CTA with first-match-wins and optional fallback', () => {
    const ctaRules = {
      mode: 'conditional' as const,
      questionId: 10,
      rules: [
        { optionText: 'Starter', label: 'Starter Guide', url: 'https://example.com/starter' },
        { optionText: 'Pro', label: 'Pro Onboarding', url: 'https://example.com/pro' },
      ],
    };

    // Single choice case-insensitive match
    expect(
      resolveSurveyAutoEmailCta({
        ctaRules,
        selectedOptions: ['  pro  '],
        fallbackLabel: 'Default',
        fallbackUrl: 'https://example.com/default',
      }),
    ).toEqual({
      cta: { label: 'Pro Onboarding', url: 'https://example.com/pro' },
      matchedOption: 'Pro',
    });

    // Multiple choice: first selected option with a configured rule wins
    expect(
      resolveSurveyAutoEmailCta({
        ctaRules,
        selectedOptions: ['Unmapped', 'Starter', 'Pro'],
      }),
    ).toEqual({
      cta: { label: 'Starter Guide', url: 'https://example.com/starter' },
      matchedOption: 'Starter',
    });

    // Unmatched with fallback configured -> uses fallback
    expect(
      resolveSurveyAutoEmailCta({
        ctaRules,
        selectedOptions: ['Enterprise'],
        fallbackLabel: 'Contact Sales',
        fallbackUrl: 'https://example.com/sales',
      }),
    ).toEqual({
      cta: { label: 'Contact Sales', url: 'https://example.com/sales' },
    });

    // Unmatched without fallback -> omits CTA cleanly
    expect(
      resolveSurveyAutoEmailCta({
        ctaRules,
        selectedOptions: ['Enterprise'],
      }),
    ).toEqual({ cta: undefined });
  });

  it('supports optional per-option custom email message override with or without CTA', () => {
    const sanitized = sanitizeAutoEmailCtaConfig({
      mode: 'conditional',
      questionId: 15,
      rules: [
        {
          optionText: 'Self-serve',
          label: 'Open Guide',
          url: 'https://example.com/guide',
          body: 'Here is your quickstart guide for {{survey_title}}.',
        },
        {
          optionText: 'Just browsing',
          label: '',
          url: '',
          body: 'Thanks for stopping by!',
        },
      ],
    });
    expect(sanitized.error).toBeUndefined();
    expect(sanitized.config?.rules).toHaveLength(2);

    // Option with both CTA + custom body
    expect(
      resolveSurveyAutoEmailCta({
        ctaRules: sanitized.config,
        selectedOptions: ['Self-serve'],
      }),
    ).toEqual({
      cta: { label: 'Open Guide', url: 'https://example.com/guide' },
      bodyOverride: 'Here is your quickstart guide for {{survey_title}}.',
      matchedOption: 'Self-serve',
    });

    // Option with custom body only (no CTA, no fallback)
    expect(
      resolveSurveyAutoEmailCta({
        ctaRules: sanitized.config,
        selectedOptions: ['Just browsing'],
      }),
    ).toEqual({
      cta: undefined,
      bodyOverride: 'Thanks for stopping by!',
      matchedOption: 'Just browsing',
    });
  });

  it('promotes leading salutation lines to bold greeting and detects respondent name questions', () => {
    expect(
      extractLeadingSalutation('Hi Tom Cruise,\n\nThanks for filling this out!'),
    ).toEqual({
      greeting: 'Hi Tom Cruise,',
      body: 'Thanks for filling this out!',
    });

    expect(
      extractLeadingSalutation('Thank you for filling this out!\n\nSee you soon.'),
    ).toEqual({
      greeting: '',
      body: 'Thank you for filling this out!\n\nSee you soon.',
    });

    expect(isLikelyRespondentNameQuestion('Your Name')).toBe(true);
    expect(isLikelyRespondentNameQuestion('What is your full name?')).toBe(true);
    expect(isLikelyRespondentNameQuestion('First Name')).toBe(true);
    expect(isLikelyRespondentNameQuestion('Company Name')).toBe(false);
    expect(isLikelyRespondentNameQuestion('Business Name')).toBe(false);
    expect(isLikelyRespondentNameQuestion('Email Address')).toBe(false);

    expect(formatRespondentFirstName('Tom Cruise')).toBe('Tom');
    expect(formatRespondentFirstName('  joseph uzochukwu  ')).toBe('Joseph');
    expect(formatRespondentFirstName('ADA LOVELACE')).toBe('Ada');
    expect(formatRespondentFirstName('McDonald Smith')).toBe('McDonald');
    expect(formatRespondentFirstName('   ')).toBe('');
  });
});
