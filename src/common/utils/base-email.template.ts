import { SURVEYGEEK_LOGO_CID } from './surveygeek-logo';

export interface EmailCta {
  label: string;
  url: string;
  fallbackText?: string;
}

export interface EmailNote {
  label?: string;
  text: string;
}

export interface BaseEmailOptions {
  title: string;
  greeting?: string;
  bodyHtml: string;
  cta?: EmailCta;
  note?: EmailNote;
  footerNote?: string;
  brandUrl?: string;
  privacyPolicyUrl?: string;
}

export interface SimpleEmailOptions {
  title: string;
  greeting?: string;
  message: string;
  cta?: EmailCta;
  note?: EmailNote;
  footerNote?: string;
}

export interface OtpEmailOptions {
  title: string;
  greeting?: string;
  intro: string;
  otp: string;
  expiresInText?: string;
  noteText?: string;
}

const DEFAULT_BRAND_URL = 'https://surveygeek.com.ng';
const DEFAULT_PRIVACY_URL = 'https://surveygeek.com.ng/privacy-policy';
const DEFAULT_FOOTER_NOTE =
  'You have received this email because you have registered at SurveyGeek, to ensure the implementation of our Terms of Service and (or) for other legitimate matters.';

export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const buildBaseEmailHtml = ({
  title,
  greeting,
  bodyHtml,
  cta,
  note,
  footerNote = DEFAULT_FOOTER_NOTE,
  brandUrl = DEFAULT_BRAND_URL,
  privacyPolicyUrl = DEFAULT_PRIVACY_URL,
}: BaseEmailOptions): string => {
  const year = new Date().getFullYear();
  const safeBrandUrl = escapeHtml(brandUrl);
  const safePrivacyUrl = escapeHtml(privacyPolicyUrl);

  const greetingBlock = greeting
    ? `<h2 style="margin:48px 0 18px;font-size:18px;line-height:1.5;color:#262626;">${escapeHtml(greeting)}</h2>`
    : `<div style="height:36px;line-height:36px;font-size:1px;">&nbsp;</div>`;

  const ctaBlock = cta
    ? `
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin:24px auto 0;">
                <tr>
                  <td align="center" bgcolor="#000034" style="background-color:#000034;border-radius:4px;">
                    <a href="${escapeHtml(cta.url)}" style="display:inline-block;padding:14px 22px;color:#ffffff;text-decoration:none;font-size:14px;line-height:1.2;border-radius:4px;">${escapeHtml(cta.label)}</a>
                  </td>
                </tr>
              </table>${
                cta.fallbackText
                  ? `
              <p style="margin:20px 0 12px;text-align:center;font-size:15px;line-height:1.6;">${escapeHtml(cta.fallbackText)}</p>
              <p style="margin:0 0 24px;text-align:center;font-size:15px;line-height:1.5;word-break:break-all;overflow-wrap:anywhere;"><a href="${escapeHtml(cta.url)}" style="color:#000034;text-decoration:underline;word-break:break-all;">${escapeHtml(cta.url)}</a></p>`
                  : `<div style="height:24px;line-height:24px;font-size:1px;">&nbsp;</div>`
              }`
    : '';

  const noteBlock = note
    ? `
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:24px;">
                <tr><td style="border-top:1px solid #dddddd;padding-top:20px;font-size:15px;line-height:1.6;"><strong style="color:#262626;">${escapeHtml(note.label || 'Note')}:</strong> ${escapeHtml(note.text)}</td></tr>
              </table>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    @media only screen and (max-width: 600px) {
      .outer { padding: 20px 10px !important; }
      .content { padding: 28px 20px !important; }
      .header-cell { display: block !important; width: 100% !important; text-align: center !important; }
      .tagline { padding-top: 15px !important; }
      .footer { padding: 30px 20px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#F5F7F9;font-family:Arial,Helvetica,sans-serif;color:#666666;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
    <tr>
      <td class="outer" align="center" style="padding:50px 16px;">
        <table role="presentation" width="640" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:640px;border:1px solid #000034;border-radius:9px;background-color:#000034;">
          <tr>
            <td class="content" bgcolor="#ffffff" style="background-color:#ffffff;border-radius:8px;padding:36px 22px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td class="header-cell" width="45%" valign="middle">
                    <a href="${safeBrandUrl}" style="color:#000034;text-decoration:none;"><img src="cid:${SURVEYGEEK_LOGO_CID}" width="145" alt="SurveyGeek Logo" style="display:inline-block;width:145px;max-width:100%;height:auto;border:0;"></a>
                  </td>
                  <td class="header-cell tagline" align="right" valign="middle" style="font-size:16px;font-style:italic;color:#000034;">... Where Data Meets Precision!</td>
                </tr>
              </table>
              ${greetingBlock}
              ${bodyHtml}${ctaBlock}${noteBlock}
            </td>
          </tr>
          <tr>
            <td class="footer" align="center" style="padding:32px 22px 36px;color:#ffffff;font-size:13px;line-height:1.6;">
              <p style="margin:0 0 12px;">${escapeHtml(footerNote)}</p>
              <p style="margin:0 0 12px;"><a href="${safePrivacyUrl}" style="color:#ffffff;text-decoration:underline;">Privacy Policy</a></p>
              <p style="margin:0;">&copy; ${year} SurveyGeek Ltd.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

export const buildSimpleEmailHtml = ({
  title,
  greeting,
  message,
  cta,
  note,
  footerNote,
}: SimpleEmailOptions): string => {
  const paragraphs = message
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map(
      (block) =>
        `<p style="margin:0 0 18px;font-size:16px;line-height:1.6;">${escapeHtml(block).replace(/\n/g, '<br />')}</p>`,
    )
    .join('\n              ');

  return buildBaseEmailHtml({
    title,
    greeting: greeting ?? title,
    bodyHtml: paragraphs,
    cta,
    note,
    footerNote,
  });
};

export const buildOtpEmailHtml = ({
  title,
  greeting,
  intro,
  otp,
  expiresInText,
  noteText,
}: OtpEmailOptions): string => {
  const bodyHtml = `<p style="margin:0 0 22px;font-size:16px;line-height:1.6;">${escapeHtml(intro)}</p>
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin:0 auto 22px;">
                <tr>
                  <td align="center" bgcolor="#F5F7F9" style="background-color:#F5F7F9;border:1px solid #000034;border-radius:6px;padding:16px 32px;">
                    <span style="font-family:Arial,Helvetica,sans-serif;font-size:28px;font-weight:700;letter-spacing:8px;color:#000034;">${escapeHtml(otp)}</span>
                  </td>
                </tr>
              </table>`;

  const resolvedNote =
    noteText ||
    (expiresInText
      ? `This code will expire in ${expiresInText}. If you did not request this, you can safely ignore this email.`
      : undefined);

  return buildBaseEmailHtml({
    title,
    greeting: greeting || 'Hello,',
    bodyHtml,
    note: resolvedNote ? { text: resolvedNote } : undefined,
  });
};
