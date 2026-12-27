import {
  buildSurveyAutoEmail,
  DEFAULT_AUTO_EMAIL_BODY,
  DEFAULT_AUTO_EMAIL_SUBJECT,
  extractEmailFromResponseAnswer,
  interpolateAutoEmailTemplate,
  isSafeHttpUrl,
  isValidEmailAddress,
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

  it('interpolates survey_title and respondent_name tokens', () => {
    expect(
      interpolateAutoEmailTemplate('Hi {{respondent_name}}, thanks for {{survey_title}}!', {
        surveyTitle: 'Customer Pulse',
        respondentName: 'Ada',
      }),
    ).toBe('Hi Ada, thanks for Customer Pulse!');
  });

  it('builds automated confirmation email with defaults, CTA, Reply-To fallback, and test banner', () => {
    const built = buildSurveyAutoEmail({
      surveyTitle: 'Q4 Feedback',
      respondentName: 'Chidi',
      ctaLabel: 'Download Report',
      ctaUrl: 'https://example.com/report',
      creatorEmail: 'owner@example.com',
      isTest: true,
    });

    expect(built.subject).toBe(
      `[Test] ${DEFAULT_AUTO_EMAIL_SUBJECT.replace('{{survey_title}}', 'Q4 Feedback')}`,
    );
    expect(built.greeting).toBe('Hello Chidi,');
    expect(built.text).toBe(
      DEFAULT_AUTO_EMAIL_BODY.replace('{{survey_title}}', 'Q4 Feedback'),
    );
    expect(built.cta).toEqual({
      label: 'Download Report',
      url: 'https://example.com/report',
    });
    expect(built.replyTo).toBe('owner@example.com');
    expect(built.note?.label).toBe('Test Preview');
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
});
