import { PRICING_CONFIG } from 'pricing.config';
import { CreateSurveyDto } from './dto/create-survey.dto';
import {
  buildBaseEmailHtml,
  escapeHtml,
} from 'src/common/utils/base-email.template';

export interface InvoiceLineItem {
  label: string;
  detail: string;
  amount: number;
}

export function buildInvoiceLineItems(data: CreateSurveyDto): InvoiceLineItem[] {
  const items: InvoiceLineItem[] = [];

  // 1. Target Audience — normalize to lowercase so "General" matches "general" in config
  const responses = Number(data.minResponse || 0);
  const audienceKey = (data.targetAudience?.toLowerCase().trim() || 'general') as keyof typeof PRICING_CONFIG.targetResponse;
  const audienceConfig = PRICING_CONFIG.targetResponse[audienceKey];

  if (audienceConfig) {
    const tier = audienceConfig.rates.find((r) => responses <= r.max);
    const audienceCost = (tier?.rate || 0) * responses;
    if (audienceCost > 0) {
      items.push({
        label: 'Target Audience',
        detail: `${data.targetAudience} × ${responses} responses @ ${tier?.rate ?? 0} /response`,
        amount: audienceCost,
      });
    }
  }

  // 2. Timeline
  const timelineCost =
    PRICING_CONFIG.timeline[data.timeline as keyof typeof PRICING_CONFIG.timeline] ?? 0;
  if (timelineCost > 0) {
    items.push({
      label: 'Timeline',
      detail: `${data.timeline}`,
      amount: timelineCost,
    });
  }

  // 3. Mode of Collection
  const modeCost =
    PRICING_CONFIG.modeOfCollection[data.modeOfCollection as keyof typeof PRICING_CONFIG.modeOfCollection] ?? 0;
  if (modeCost > 0) {
    items.push({
      label: 'Mode of Collection',
      detail: `${data.modeOfCollection}`,
      amount: modeCost,
    });
  }

  // 4. Questions — flat tier fee based on count
  const parseQuestionCount = (value: string | number): number => {
    if (!value) return 0;
    if (typeof value === "number") return value;
    if (value.includes("+")) return Number(value.replace("+", ""));
    if (value.includes("-")) {
      const [, max] = value.split("-");
      return Number(max);
    }
    return Number(value);
  };
  const questionCount = parseQuestionCount(data.questionNumber as any);
  const questionTier = PRICING_CONFIG.questionBase.tiers.find((t) => questionCount <= t.max);
  const questionTotal = questionTier?.fee || 0;
  if (questionTotal > 0) {
    items.push({
      label: 'Questions',
      detail: `${questionCount} question${questionCount !== 1 ? 's' : ''} (${questionCount <= 10 ? '1–10' : questionCount <= 20 ? '11–20' : questionCount <= 40 ? '21–40' : '40+'} tier)`,
      amount: questionTotal,
    });
  }

  // 5. Support Package
  const supportCost =
    PRICING_CONFIG.support[data.support as keyof typeof PRICING_CONFIG.support] ?? 0;
  if (supportCost > 0) {
    items.push({
      label: 'Support Package',
      detail: `${data.support}`,
      amount: supportCost,
    });
  }

  return items;
}

export function buildInvoiceEmail(params: {
  surveyTitle: string;
  surveyId: string | number;
  userEmail: string;
  lineItems: InvoiceLineItem[];
  total: number;
  date?: Date;
}): string {
  const { surveyTitle, surveyId, lineItems, total, date = new Date() } = params;

  const formattedDate = date.toLocaleDateString('en-NG', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const invoiceNumber = `INV-${Date.now()}`;

  const rows = lineItems
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #eeeeee;color:#666666;">
          <strong style="display:block;color:#262626;">${escapeHtml(item.label)}</strong>
          <span style="font-size:12px;color:#666666;">${escapeHtml(item.detail)}</span>
        </td>
        <td style="padding:10px 12px;border-bottom:1px solid #eeeeee;text-align:right;color:#262626;white-space:nowrap;">
          ${item.amount.toLocaleString()}
        </td>
      </tr>`,
    )
    .join('');

  const bodyHtml = `
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F5F7F9;border-radius:6px;margin:0 0 20px;">
                <tr>
                  <td style="padding:16px 18px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td style="padding-bottom:10px;">
                          <span style="font-size:11px;text-transform:uppercase;color:#666666;letter-spacing:0.5px;">Invoice</span><br />
                          <strong style="font-size:15px;color:#000034;">${escapeHtml(invoiceNumber)}</strong>
                        </td>
                        <td style="padding-bottom:10px;">
                          <span style="font-size:11px;text-transform:uppercase;color:#666666;letter-spacing:0.5px;">Date</span><br />
                          <span style="font-size:14px;color:#262626;">${escapeHtml(formattedDate)}</span>
                        </td>
                        <td style="padding-bottom:10px;" align="right">
                          <span style="font-size:11px;text-transform:uppercase;color:#666666;letter-spacing:0.5px;">Status</span><br />
                          <span style="display:inline-block;background:#dcfce7;color:#15803d;font-size:12px;font-weight:600;padding:2px 10px;border-radius:99px;">PAID</span>
                        </td>
                      </tr>
                      <tr>
                        <td colspan="3" style="border-top:1px solid #dddddd;padding-top:12px;">
                          <span style="font-size:11px;text-transform:uppercase;color:#666666;letter-spacing:0.5px;">Survey (#${escapeHtml(String(surveyId))})</span><br />
                          <strong style="font-size:16px;color:#262626;">${escapeHtml(surveyTitle)}</strong>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 16px;">
                <tr style="background-color:#F5F7F9;">
                  <th style="padding:10px 12px;text-align:left;font-size:11px;text-transform:uppercase;color:#666666;letter-spacing:0.5px;font-weight:600;border-bottom:2px solid #000034;">Item</th>
                  <th style="padding:10px 12px;text-align:right;font-size:11px;text-transform:uppercase;color:#666666;letter-spacing:0.5px;font-weight:600;border-bottom:2px solid #000034;">Amount</th>
                </tr>
                ${rows}
              </table>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="right" style="padding:8px 12px 0;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td style="padding:6px 24px 6px 0;font-size:14px;color:#666666;">Subtotal</td>
                        <td style="padding:6px 0;font-size:14px;color:#262626;text-align:right;">${total.toLocaleString()}</td>
                      </tr>
                      <tr>
                        <td colspan="2" style="border-top:2px solid #000034;padding-top:6px;"></td>
                      </tr>
                      <tr>
                        <td style="padding:6px 24px 0 0;font-size:16px;font-weight:700;color:#262626;">Total Deducted</td>
                        <td style="padding:6px 0 0;font-size:16px;font-weight:700;color:#000034;text-align:right;">${total.toLocaleString()}</td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>`;

  return buildBaseEmailHtml({
    title: `Invoice – ${invoiceNumber}`,
    greeting: 'Survey Invoice',
    bodyHtml,
    note: {
      text: 'This is an automated invoice from SurveyGeek. Points are non-refundable once a survey is created.',
    },
  });
}