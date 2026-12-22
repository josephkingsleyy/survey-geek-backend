import * as ExcelJS from 'exceljs';
import { QuestionType } from '@prisma/client';

export type ExportFormat = 'csv' | 'xlsx';

export interface ExportableQuestion {
  id: number;
  text: string;
  type: QuestionType | string;
  order?: number | null;
  allowTime?: boolean | null;
  options?: any;
  statements?: any;
  matrix?: {
    operator?: string;
    rows?: string[];
    cols?: string[];
  } | null;
}

export interface ExportableSection {
  id: number;
  title: string;
  order?: number | null;
  questions: ExportableQuestion[];
}

export interface ExportableResponse {
  id: number;
  userId?: number | null;
  guestSessionId?: string | null;
  questionId: number;
  answerText?: string | null;
  answerOption?: any;
  answerOptions?: any;
  rating?: number | null;
  uploadUrl?: string | null;
  matrixAnswer?: any;
  matrixRow?: string | null;
  matrixCol?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface ExportableSurvey {
  id: number;
  title?: string | null;
  description?: string | null;
  slug?: string | null;
  status: string;
  isFree?: boolean;
  requireAuth?: boolean;
  sections: ExportableSection[];
  responses: ExportableResponse[];
  submissions?: Array<{ userId: number; submittedAt: Date | string }>;
}

interface ExportColumn {
  key: string;
  header: string;
  getValue: (ctx: RespondentRowContext) => string | number;
}

interface RespondentRowContext {
  sn: number;
  respondentLabel: string;
  status: 'Submitted' | 'In Progress';
  completionPct: number;
  lastUpdated: string;
  answersByQuestionId: Map<number, ExportableResponse>;
}

function cleanText(value?: string | null): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatTimestamp(dateValue?: Date | string | null): string {
  if (!dateValue) return '';
  const d = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function formatDateAnswer(raw?: string | null, allowTime?: boolean | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  if (allowTime) {
    return parsed.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  }
  return parsed.toISOString().slice(0, 10);
}

function extractOptionLabel(opt: any): string {
  if (opt == null) return '';
  if (typeof opt === 'string') return opt.trim();
  if (typeof opt === 'object') {
    return String(opt.text ?? opt.label ?? opt.value ?? '').trim();
  }
  return String(opt).trim();
}

function computeMatrixResult(
  values: Array<string | number | null | undefined>,
  operator = 'add',
): number | string {
  const validValues = values
    .map((v) => (v === '' || v === null || v === undefined ? NaN : Number(v)))
    .filter((v) => !Number.isNaN(v));

  if (validValues.length === 0) return '';

  let raw: number;
  switch (operator) {
    case 'add':
      raw = validValues.reduce((a, b) => a + b, 0);
      break;
    case 'subtract':
      raw = validValues.slice(1).reduce((a, b) => a - b, validValues[0]);
      break;
    case 'multiply':
      raw = validValues.reduce((a, b) => a * b, 1);
      break;
    case 'divide':
      raw = validValues
        .slice(1)
        .reduce((a, b) => (b === 0 ? NaN : a / b), validValues[0]);
      break;
    case 'average':
      raw = validValues.reduce((a, b) => a + b, 0) / validValues.length;
      break;
    default:
      return '';
  }

  if (!Number.isFinite(raw)) return '';
  return Math.round(raw * 100) / 100;
}

function formatRankingAnswer(resp?: ExportableResponse): string {
  if (!resp) return '';
  if (
    resp.matrixAnswer &&
    typeof resp.matrixAnswer === 'object' &&
    !Array.isArray(resp.matrixAnswer)
  ) {
    const entries = Object.entries(resp.matrixAnswer as Record<string, any>)
      .map(([item, rank]) => ({
        item: cleanText(item),
        rank: Number(rank),
      }))
      .filter((e) => e.item && !Number.isNaN(e.rank))
      .sort((a, b) => a.rank - b.rank);

    if (entries.length > 0) {
      return entries.map((e) => `${e.rank}. ${e.item}`).join('; ');
    }
  }

  if (Array.isArray(resp.answerOptions) && resp.answerOptions.length > 0) {
    return resp.answerOptions
      .map((opt: any, idx: number) => `${idx + 1}. ${extractOptionLabel(opt)}`)
      .filter((label) => !label.endsWith('. '))
      .join('; ');
  }

  return '';
}

function formatUploadAnswer(resp?: ExportableResponse): string {
  if (!resp?.uploadUrl) return '';
  const raw = resp.uploadUrl.trim();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((u) => String(u).trim()).filter(Boolean).join('; ');
      }
    } catch {
      // fall through
    }
  }
  return raw;
}

function normalizeStatementList(statements: any): string[] {
  if (!Array.isArray(statements)) return [];
  return statements
    .map((s) => (typeof s === 'string' ? s.trim() : String(s?.text ?? '').trim()))
    .filter(Boolean);
}

/**
 * Neutralize CSV formula injection (Excel / Calc DDE / formula execution)
 * while preserving ordinary negative numbers like -42 or -3.14.
 */
export function sanitizeCsvCell(value: string | number): string {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  let str = String(value ?? '');
  if (!str) return '';

  const isNegativeNumber = /^-\d+(\.\d+)?$/.test(str.trim());
  if (!isNegativeNumber && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }

  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildSafeExportFilename(
  slug?: string | null,
  format: ExportFormat = 'csv',
): string {
  const base = (slug || 'survey')
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 64);
  return `${base || 'survey'}-responses.${format}`;
}

export function buildExportDataset(survey: ExportableSurvey) {
  const orderedSections = [...(survey.sections || [])].sort(
    (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || a.id - b.id,
  );

  const orderedQuestions: ExportableQuestion[] = [];
  for (const section of orderedSections) {
    const qs = [...(section.questions || [])].sort(
      (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || a.id - b.id,
    );
    orderedQuestions.push(...qs);
  }

  const totalQuestions = orderedQuestions.length;

  // Group responses into anonymized respondents ordered by earliest activity
  const submissionByUserId = new Map<number, Date>();
  for (const sub of survey.submissions || []) {
    const dt = sub.submittedAt instanceof Date ? sub.submittedAt : new Date(sub.submittedAt);
    if (!Number.isNaN(dt.getTime())) {
      submissionByUserId.set(sub.userId, dt);
    }
  }

  interface RespondentBucket {
    key: string;
    userId: number | null;
    isGuest: boolean;
    firstAt: number;
    lastAt: number;
    answersByQuestionId: Map<number, ExportableResponse>;
  }

  const buckets = new Map<string, RespondentBucket>();
  for (const resp of survey.responses || []) {
    const isGuest = resp.userId == null;
    const key = isGuest
      ? `guest:${resp.guestSessionId || resp.id}`
      : `user:${resp.userId}`;
    const createdMs = new Date(resp.createdAt).getTime() || 0;
    const updatedMs = new Date(resp.updatedAt || resp.createdAt).getTime() || createdMs;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        userId: resp.userId ?? null,
        isGuest,
        firstAt: createdMs,
        lastAt: updatedMs,
        answersByQuestionId: new Map(),
      };
      buckets.set(key, bucket);
    } else {
      if (createdMs && (bucket.firstAt === 0 || createdMs < bucket.firstAt)) {
        bucket.firstAt = createdMs;
      }
      if (updatedMs > bucket.lastAt) {
        bucket.lastAt = updatedMs;
      }
    }

    bucket.answersByQuestionId.set(resp.questionId, resp);
  }

  const sortedBuckets = Array.from(buckets.values()).sort(
    (a, b) => a.firstAt - b.firstAt,
  );

  // Build anonymized respondent rows
  const rowContexts: RespondentRowContext[] = sortedBuckets.map((bucket, idx) => {
    const answeredCount = orderedQuestions.filter((q) =>
      bucket.answersByQuestionId.has(q.id),
    ).length;
    const completionPct =
      totalQuestions > 0
        ? Math.min(100, Math.round((answeredCount / totalQuestions) * 100))
        : 0;

    const submissionDate =
      bucket.userId != null ? submissionByUserId.get(bucket.userId) : undefined;
    const isSubmitted = Boolean(
      submissionDate || bucket.isGuest || (totalQuestions > 0 && completionPct >= 100),
    );
    const effectiveLastMs = submissionDate
      ? Math.max(bucket.lastAt, submissionDate.getTime())
      : bucket.lastAt;

    return {
      sn: idx + 1,
      respondentLabel: `Respondent #${idx + 1}`,
      status: isSubmitted ? 'Submitted' : 'In Progress',
      completionPct,
      lastUpdated: effectiveLastMs ? formatTimestamp(new Date(effectiveLastMs)) : '',
      answersByQuestionId: bucket.answersByQuestionId,
    };
  });

  // Build columns: metadata + each question (expanding Likert & Matrix into sub-columns)
  const columns: ExportColumn[] = [
    { key: 'sn', header: 'S/N', getValue: (ctx) => ctx.sn },
    {
      key: 'respondent',
      header: 'Respondent ID',
      getValue: (ctx) => ctx.respondentLabel,
    },
    { key: 'status', header: 'Status', getValue: (ctx) => ctx.status },
    {
      key: 'completion',
      header: 'Completion (%)',
      getValue: (ctx) => ctx.completionPct,
    },
    {
      key: 'lastUpdated',
      header: 'Submitted / Last Updated',
      getValue: (ctx) => ctx.lastUpdated,
    },
  ];

  orderedQuestions.forEach((q, qIdx) => {
    const qPrefix = `Q${qIdx + 1}`;
    const qTitle = cleanText(q.text) || `Question ${qIdx + 1}`;

    if (q.type === QuestionType.LIKERT) {
      const statements = normalizeStatementList(q.statements);
      const discovered = new Set<string>(statements);
      for (const ctx of rowContexts) {
        const resp = ctx.answersByQuestionId.get(q.id);
        if (
          resp?.matrixAnswer &&
          typeof resp.matrixAnswer === 'object' &&
          !Array.isArray(resp.matrixAnswer)
        ) {
          Object.keys(resp.matrixAnswer).forEach((k) => {
            if (k.trim()) discovered.add(k.trim());
          });
        }
      }

      const finalStatements = Array.from(discovered);
      if (finalStatements.length === 0) {
        columns.push({
          key: `q_${q.id}`,
          header: `${qPrefix}. ${qTitle}`,
          getValue: () => '',
        });
      } else {
        finalStatements.forEach((stmt, sIdx) => {
          columns.push({
            key: `q_${q.id}_stmt_${sIdx}`,
            header: `${qPrefix}. ${qTitle} — ${cleanText(stmt)}`,
            getValue: (ctx) => {
              const resp = ctx.answersByQuestionId.get(q.id);
              const val = resp?.matrixAnswer?.[stmt];
              return val !== undefined && val !== null ? String(val) : '';
            },
          });
        });
      }
      return;
    }

    if (q.type === QuestionType.MATRIX) {
      const rows = (q.matrix?.rows || []).map((r) => cleanText(r)).filter(Boolean);
      const cols = (q.matrix?.cols || []).map((c) => cleanText(c)).filter(Boolean);
      const operator = q.matrix?.operator || 'add';

      if (rows.length === 0 || cols.length === 0) {
        columns.push({
          key: `q_${q.id}`,
          header: `${qPrefix}. ${qTitle}`,
          getValue: (ctx) => {
            const resp = ctx.answersByQuestionId.get(q.id);
            if (!resp?.matrixAnswer) return '';
            return typeof resp.matrixAnswer === 'string'
              ? resp.matrixAnswer
              : JSON.stringify(resp.matrixAnswer);
          },
        });
      } else {
        rows.forEach((rowName, rIdx) => {
          cols.forEach((colName, cIdx) => {
            const cellKey = `${rowName}:${colName}`;
            columns.push({
              key: `q_${q.id}_r${rIdx}_c${cIdx}`,
              header: `${qPrefix}. ${qTitle} — ${rowName} [${colName}]`,
              getValue: (ctx) => {
                const resp = ctx.answersByQuestionId.get(q.id);
                const rawVal = resp?.matrixAnswer?.[cellKey];
                if (rawVal === undefined || rawVal === null || rawVal === '') return '';
                const asNum = Number(rawVal);
                return Number.isNaN(asNum) ? String(rawVal) : asNum;
              },
            });
          });

          columns.push({
            key: `q_${q.id}_r${rIdx}_result`,
            header: `${qPrefix}. ${qTitle} — ${rowName} [Result]`,
            getValue: (ctx) => {
              const resp = ctx.answersByQuestionId.get(q.id);
              if (!resp?.matrixAnswer || typeof resp.matrixAnswer !== 'object') {
                return '';
              }
              const rowValues = cols.map(
                (colName) => resp.matrixAnswer?.[`${rowName}:${colName}`],
              );
              return computeMatrixResult(rowValues, operator);
            },
          });
        });
      }
      return;
    }

    columns.push({
      key: `q_${q.id}`,
      header: `${qPrefix}. ${qTitle}`,
      getValue: (ctx) => {
        const resp = ctx.answersByQuestionId.get(q.id);
        if (!resp) return '';

        switch (q.type) {
          case QuestionType.TEXT:
          case QuestionType.LONG_TEXT:
          case QuestionType.TIME:
            return resp.answerText ?? '';

          case QuestionType.DATE_TIME:
            return formatDateAnswer(resp.answerText, q.allowTime);

          case QuestionType.SINGLE_CHOICE:
            return extractOptionLabel(resp.answerOption) || resp.answerText || '';

          case QuestionType.MULTIPLE_CHOICE:
            if (Array.isArray(resp.answerOptions)) {
              return resp.answerOptions
                .map((opt: any) => extractOptionLabel(opt))
                .filter(Boolean)
                .join('; ');
            }
            return resp.answerText ?? '';

          case QuestionType.RATING:
          case QuestionType.NET_PROMOTER_SCORE:
            return resp.rating !== null && resp.rating !== undefined
              ? Number(resp.rating)
              : '';

          case QuestionType.RANKING:
            return formatRankingAnswer(resp);

          case QuestionType.UPLOAD:
            return formatUploadAnswer(resp);

          default:
            return (
              resp.answerText ??
              extractOptionLabel(resp.answerOption) ??
              ''
            );
        }
      },
    });
  });

  const headers = columns.map((c) => c.header);
  const rows = rowContexts.map((ctx) => columns.map((c) => c.getValue(ctx)));

  const submittedCount = rowContexts.filter((r) => r.status === 'Submitted').length;
  const avgCompletion =
    rowContexts.length > 0
      ? Math.round(
          rowContexts.reduce((acc, r) => acc + r.completionPct, 0) /
            rowContexts.length,
        )
      : 0;

  return {
    headers,
    rows,
    summary: {
      title: cleanText(survey.title) || 'Untitled Survey',
      description: cleanText(survey.description) || '—',
      status: survey.status,
      surveyType: survey.isFree ? 'Free Survey' : 'Paid Survey',
      totalQuestions,
      totalRespondents: rowContexts.length,
      submittedCount,
      avgCompletionPct: avgCompletion,
      exportedAt: formatTimestamp(new Date()),
    },
  };
}

export function generateCsvBuffer(survey: ExportableSurvey): Buffer {
  const { headers, rows } = buildExportDataset(survey);
  const lines = [
    headers.map((h) => sanitizeCsvCell(h)).join(','),
    ...rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(',')),
  ];
  // UTF-8 BOM ensures Excel on Windows/macOS renders currency symbols & accents cleanly
  return Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8');
}

export async function generateXlsxBuffer(survey: ExportableSurvey): Promise<Buffer> {
  const { headers, rows, summary } = buildExportDataset(survey);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SurveyGeek';
  workbook.created = new Date();

  // Sheet 1: Responses
  const sheet = workbook.addWorksheet('Responses', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const headerRow = sheet.addRow(headers);
  headerRow.height = 28;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF000035' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      bottom: { style: 'thin', color: { argb: 'FF16CDC7' } },
    };
  });

  rows.forEach((rowValues, rowIdx) => {
    // Store plain primitive values (never Excel formula objects) so user text cannot execute
    const excelRow = sheet.addRow(rowValues);
    const isEven = rowIdx % 2 === 1;
    excelRow.eachCell({ includeEmpty: true }, (cell) => {
      cell.alignment = { vertical: 'top', wrapText: true };
      if (isEven) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF8FAFC' },
        };
      }
    });
  });

  if (headers.length > 0) {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: Math.max(1, rows.length + 1), column: headers.length },
    };
  }

  // Auto-size columns cleanly (clamped between 12 and 44 characters)
  headers.forEach((header, colIdx) => {
    let maxLen = header.length;
    for (const row of rows) {
      const val = row[colIdx];
      const len = val !== null && val !== undefined ? String(val).length : 0;
      if (len > maxLen) maxLen = len;
    }
    sheet.getColumn(colIdx + 1).width = Math.min(44, Math.max(12, maxLen + 4));
  });

  // Sheet 2: Summary
  const summarySheet = workbook.addWorksheet('Summary');
  summarySheet.columns = [
    { header: 'Field', key: 'field', width: 28 },
    { header: 'Value', key: 'value', width: 64 },
  ];

  const summaryHeader = summarySheet.getRow(1);
  summaryHeader.height = 26;
  summaryHeader.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF000035' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });

  const summaryRows = [
    { field: 'Survey Title', value: summary.title },
    { field: 'Description', value: summary.description },
    { field: 'Survey Type', value: summary.surveyType },
    { field: 'Status', value: summary.status },
    { field: 'Total Questions', value: summary.totalQuestions },
    { field: 'Total Respondents', value: summary.totalRespondents },
    { field: 'Completed Submissions', value: summary.submittedCount },
    { field: 'Average Completion (%)', value: `${summary.avgCompletionPct}%` },
    { field: 'Exported At', value: summary.exportedAt },
    {
      field: 'Data Privacy Notice',
      value:
        'Respondent accounts are anonymized (Respondent #1, #2, ...). Personal information appears only where explicitly asked as survey questions.',
    },
  ];

  summaryRows.forEach((item) => {
    const r = summarySheet.addRow(item);
    r.getCell(1).font = { bold: true };
    r.getCell(2).alignment = { wrapText: true };
  });

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
