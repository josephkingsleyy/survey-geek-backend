import { buildBaseEmailHtml } from './base-email.template';

export interface WelcomeEmailParams {
  firstName?: string | null;
  dashboardUrl?: string;
}

export const buildWelcomeEmail = ({
  firstName,
  dashboardUrl,
}: WelcomeEmailParams): { subject: string; text: string; html: string } => {
  const trimmedName = firstName?.trim();
  const greeting = trimmedName ? `Hi, ${trimmedName}.` : 'Hi there.';
  const appUrl = (
    dashboardUrl ||
    process.env.FRONTEND_URL ||
    'https://surveygeek.com.ng'
  ).replace(/\/+$/, '');

  const subject = trimmedName
    ? `Welcome to SurveyGeek, ${trimmedName}!`
    : 'Welcome to SurveyGeek!';

  const text = [
    greeting,
    '',
    'Welcome to SurveyGeek! Your onboarding is complete and your account is ready to go.',
    '',
    'Here is what you can do next:',
    '- Take surveys tailored to your preferences and earn points.',
    '- Create and launch your own surveys to gather insights.',
    '- Track your responses, points, and earnings from your dashboard.',
    '',
    `Go to your dashboard: ${appUrl}`,
    '',
    'Best regards,',
    'The SurveyGeek Team',
  ].join('\n');

  const bodyHtml = `<p style="margin:0 0 18px;font-size:16px;line-height:1.6;">Welcome to SurveyGeek! Your onboarding is complete and your account is ready to go.</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F5F7F9;border-radius:6px;margin:0 0 22px;">
                <tr>
                  <td style="padding:18px 20px;">
                    <p style="margin:0 0 10px;font-size:15px;font-weight:700;color:#262626;">Here&rsquo;s what you can do next:</p>
                    <ul style="margin:0;padding-left:18px;font-size:15px;line-height:1.7;color:#666666;">
                      <li>Take surveys tailored to your preferences and earn points.</li>
                      <li>Create and publish your own surveys to reach respondents.</li>
                      <li>Track your responses, points, and earnings from your dashboard.</li>
                    </ul>
                  </td>
                </tr>
              </table>`;

  const html = buildBaseEmailHtml({
    title: subject,
    greeting,
    bodyHtml,
    cta: {
      label: 'Go to Dashboard',
      url: appUrl,
      fallbackText:
        "However, if the button doesn't work, kindly copy the link below and paste it into your browser to open your dashboard.",
    },
  });

  return { subject, text, html };
};
