import * as nodemailer from 'nodemailer';

export const sendEmail = async ({
  to,
  subject,
  text,
  html,
}: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}) => {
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

  try {
    await transporter.sendMail({
      from: `"${process.env.MAIL_FROM_NAME || 'SurveyGeek'}" <${fromAddress}>`,
      to,
      subject,
      text,
      html,
    });
    // console.log(`✅ Email sent to ${to}`);
  } catch (error) {
    console.error('❌ Error sending email:', error);
    throw error;
  }
};
