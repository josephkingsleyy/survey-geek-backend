import * as nodemailer from 'nodemailer';
import type { Attachment } from 'nodemailer/lib/mailer';
import {
  buildSimpleEmailHtml,
  EmailCta,
  EmailNote,
} from './base-email.template';
import {
  SURVEYGEEK_LOGO_BASE64,
  SURVEYGEEK_LOGO_CID,
} from './surveygeek-logo';

const LOGO_BUFFER = Buffer.from(SURVEYGEEK_LOGO_BASE64, 'base64');

export interface SendEmailOptions {
  to: string;
  subject: string;
  text: string;
  html?: string;
  greeting?: string;
  cta?: EmailCta;
  note?: EmailNote;
  replyTo?: string;
  footerNote?: string;
  attachments?: Attachment[];
}

const createSmtpTransporter = (host: string, port: number, secure: boolean) =>
  nodemailer.createTransport({
    host,
    port,
    secure,
    auth: {
      user: process.env.MAIL_USERNAME,
      pass: process.env.MAIL_PASSWORD,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

export const sendEmail = async ({
  to,
  subject,
  text,
  html,
  greeting,
  cta,
  note,
  replyTo,
  footerNote,
  attachments = [],
}: SendEmailOptions) => {
  const host = process.env.MAIL_HOST || 'smtp.titan.email';
  const port = Number(process.env.MAIL_PORT) || 465; // 465 (SSL) or 587 (STARTTLS)
  const encryption = (process.env.MAIL_ENCRYPTION || '').toLowerCase();
  const secure = port === 465 || encryption === 'ssl';

  const fromAddress = process.env.MAIL_FROM_ADDRESS || process.env.MAIL_USERNAME;
  const resolvedHtml =
    html ??
    buildSimpleEmailHtml({
      title: subject,
      greeting,
      message: text,
      cta,
      note,
      footerNote,
    });

  const finalAttachments: Attachment[] = [...attachments];
  if (
    resolvedHtml.includes(`cid:${SURVEYGEEK_LOGO_CID}`) &&
    !finalAttachments.some((att) => att.cid === SURVEYGEEK_LOGO_CID)
  ) {
    finalAttachments.push({
      filename: 'surveygeek-logo.png',
      content: LOGO_BUFFER,
      cid: SURVEYGEEK_LOGO_CID,
      contentDisposition: 'inline',
      contentType: 'image/png',
    });
  }

  const normalizedReplyTo =
    replyTo && replyTo.trim().toLowerCase() !== to.trim().toLowerCase()
      ? replyTo.trim()
      : undefined;

  const mailOptions = {
    from: `"${process.env.MAIL_FROM_NAME || 'SurveyGeek'}" <${fromAddress}>`,
    to,
    ...(normalizedReplyTo ? { replyTo: normalizedReplyTo } : {}),
    subject,
    text,
    html: resolvedHtml,
    attachments: finalAttachments,
  };

  try {
    const transporter = createSmtpTransporter(host, port, secure);
    const info = await transporter.sendMail(mailOptions);
    if (info?.rejected?.length && (!info?.accepted || !info.accepted.length)) {
      throw new Error(
        `SMTP rejected recipient(s): ${info.rejected.join(', ')} (${info.response || 'no response'})`,
      );
    }
    console.log(
      `✅ [MailService] Sent to ${to} | messageId=${info?.messageId || 'n/a'} | response=${info?.response || 'ok'}`,
    );
    return info;
  } catch (error) {
    console.error(`❌ Error sending email via ${host}:${port}:`, error);
    throw error;
  }
};
