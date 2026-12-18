export interface WelcomeEmailParams {
  firstName?: string | null;
  dashboardUrl?: string;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const buildWelcomeEmail = ({
  firstName,
  dashboardUrl,
}: WelcomeEmailParams): { subject: string; text: string; html: string } => {
  const trimmedName = firstName?.trim();
  const safeName = trimmedName ? escapeHtml(trimmedName) : null;
  const greetingText = trimmedName ? `Hi ${trimmedName},` : 'Hi there,';
  const greetingHtml = safeName ? `Hi ${safeName},` : 'Hi there,';
  const appUrl = (dashboardUrl || process.env.FRONTEND_URL || 'http://localhost:3000').replace(
    /\/+$/,
    '',
  );
  const safeAppUrl = escapeHtml(appUrl);
  const year = new Date().getFullYear();

  const subject = trimmedName
    ? `Welcome to SurveyGeek, ${trimmedName}!`
    : 'Welcome to SurveyGeek!';

  const text = [
    greetingText,
    '',
    'Welcome to SurveyGeek! Your onboarding is complete and your account is ready to go.',
    '',
    'Here is what you can do next:',
    '- Explore surveys matched to your interests and start earning rewards.',
    '- Create and launch your own surveys to gather insights.',
    '- Track your points, earnings, and activity from your dashboard.',
    '',
    `Go to your dashboard: ${appUrl}`,
    '',
    'If you ever need help, feel free to reach out to our support team.',
    '',
    'Best regards,',
    'The SurveyGeek Team',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f7fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#2a3547;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4f7fb;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e0e6eb;">
            <tr>
              <td style="background:linear-gradient(135deg,#000035 0%,#0a2540 65%,#16cdc7 100%);padding:36px 32px;text-align:center;">
                <p style="margin:0 0 8px 0;font-size:12px;letter-spacing:1.6px;text-transform:uppercase;color:#16cdc7;font-weight:700;">
                  SurveyGeek
                </p>
                <h1 style="margin:0;font-size:26px;line-height:1.3;color:#ffffff;font-weight:700;">
                  Welcome aboard!
                </h1>
              </td>
            </tr>
            <tr>
              <td style="padding:32px;">
                <p style="margin:0 0 16px 0;font-size:16px;line-height:1.6;color:#2a3547;font-weight:600;">
                  ${greetingHtml}
                </p>
                <p style="margin:0 0 20px 0;font-size:15px;line-height:1.65;color:#4b5563;">
                  Your onboarding is complete and your SurveyGeek account is all set. We&rsquo;re excited to have you in the community.
                </p>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4f7fb;border-radius:12px;margin:0 0 24px 0;">
                  <tr>
                    <td style="padding:20px 24px;">
                      <p style="margin:0 0 12px 0;font-size:14px;font-weight:700;color:#000035;">
                        Here&rsquo;s what you can do next:
                      </p>
                      <ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.7;color:#4b5563;">
                        <li>Take surveys tailored to your preferences and earn points.</li>
                        <li>Create and publish your own surveys to reach respondents.</li>
                        <li>Track your responses, points, and earnings right from your dashboard.</li>
                      </ul>
                    </td>
                  </tr>
                </table>
                <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 auto 24px auto;">
                  <tr>
                    <td align="center" style="border-radius:8px;background-color:#0a2540;">
                      <a href="${safeAppUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 28px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">
                        Go to Dashboard
                      </a>
                    </td>
                  </tr>
                </table>
                <p style="margin:0;font-size:14px;line-height:1.6;color:#6b7280;">
                  Need a hand getting started? Simply reply to this email or open a support ticket from your dashboard.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:20px 32px;background-color:#f9fafb;border-top:1px solid #e0e6eb;text-align:center;">
                <p style="margin:0;font-size:12px;line-height:1.5;color:#98a4ae;">
                  &copy; ${year} SurveyGeek. All rights reserved.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, text, html };
};
