import * as nodemailer from 'nodemailer';
import { sendEmail } from './mail-service';
import { buildOtpEmailHtml } from './base-email.template';
import { buildInvoiceEmail } from 'src/survey/invoice-email.template';
import { SURVEYGEEK_LOGO_CID } from './surveygeek-logo';

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(),
}));

describe('mail-service & base email templates', () => {
  const sendMailMock = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    sendMailMock.mockResolvedValue({ messageId: 'test-id' });
    (nodemailer.createTransport as jest.Mock).mockReturnValue({
      sendMail: sendMailMock,
    });
  });

  it('wraps plain-text emails in the SurveyGeek base template and attaches the inline logo', async () => {
    await sendEmail({
      to: 'user@example.com',
      subject: 'Survey Published',
      text: 'Your survey "Customer Pulse" has been approved and published.',
    });

    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const mailArg = sendMailMock.mock.calls[0][0];
    expect(mailArg.to).toBe('user@example.com');
    expect(mailArg.subject).toBe('Survey Published');
    expect(mailArg.html).toContain('... Where Data Meets Precision!');
    expect(mailArg.html).toContain(`cid:${SURVEYGEEK_LOGO_CID}`);
    expect(mailArg.html).toContain('SurveyGeek Ltd.');
    expect(mailArg.html).toContain('Customer Pulse');
    expect(mailArg.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filename: 'surveygeek-logo.png',
          cid: SURVEYGEEK_LOGO_CID,
          contentDisposition: 'inline',
          contentType: 'image/png',
        }),
      ]),
    );
  });

  it('renders OTP emails using the shared base layout', () => {
    const html = buildOtpEmailHtml({
      title: 'Verify your SurveyGeek account',
      greeting: 'Hi, Ada.',
      intro: 'Use the code below.',
      otp: '123456',
      expiresInText: '30 minutes',
    });

    expect(html).toContain('Hi, Ada.');
    expect(html).toContain('123456');
    expect(html).toContain('30 minutes');
    expect(html).toContain(`cid:${SURVEYGEEK_LOGO_CID}`);
    expect(html).toContain('... Where Data Meets Precision!');
  });

  it('renders survey invoice emails using the shared base layout', () => {
    const html = buildInvoiceEmail({
      surveyTitle: 'Q4 Feedback',
      surveyId: 42,
      userEmail: 'owner@example.com',
      lineItems: [{ label: 'Timeline', detail: '1 week', amount: 500 }],
      total: 500,
    });

    expect(html).toContain('Q4 Feedback');
    expect(html).toContain('500');
    expect(html).toContain(`cid:${SURVEYGEEK_LOGO_CID}`);
    expect(html).toContain('... Where Data Meets Precision!');
    expect(html).toContain('#000034');
  });

  it('omits replyTo when it matches the recipient address and fails fast on SMTP error', async () => {
    await sendEmail({
      to: 'user@example.com',
      replyTo: 'USER@example.com',
      subject: 'Self Reply-To Check',
      text: 'Hello there.',
    });

    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock.mock.calls[0][0].replyTo).toBeUndefined();

    sendMailMock.mockRejectedValueOnce(new Error('Unexpected socket close'));
    await expect(
      sendEmail({
        to: 'user@example.com',
        subject: 'Fail Fast Check',
        text: 'Should not retry silently.',
      }),
    ).rejects.toThrow('Unexpected socket close');
    expect(sendMailMock).toHaveBeenCalledTimes(2);
  });
});
