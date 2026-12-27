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
  const port = Number(process.env.MAIL_PORT) || 587; // 465 (SSL) or 587 (TLS)
  const transporter = nodemailer.createTransport({
    host: process.env.MAIL_HOST || 'smtp.titan.email', // Hostinger SMTP server
    port,
    secure: port === 465, // true for 465, false for 587
    auth: {
      user: process.env.MAIL_USERNAME,
      pass: process.env.MAIL_PASSWORD,
    },
  });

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

  try {
    await transporter.sendMail({
      from: `"${process.env.MAIL_FROM_NAME || 'SurveyGeek'}" <${fromAddress}>`,
      to,
      ...(replyTo ? { replyTo } : {}),
      subject,
      text,
      html: resolvedHtml,
      attachments: finalAttachments,
    });
    // console.log(`✅ Email sent to ${to}`);
  } catch (error) {
    console.error('❌ Error sending email:', error);
    throw error;
  }
};
