import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { SurveyStatus, QuestionType } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { ResponseService } from './response.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { NotificationService } from 'src/notification/notification.service';
import { SurveyPointService } from 'src/survey/survey-point.service';
import * as mailService from 'src/common/utils/mail-service';

jest.mock('src/common/utils/mail-service', () => ({
  sendEmail: jest.fn().mockResolvedValue(undefined),
}));

describe('ResponseService', () => {
  let service: ResponseService;
  let prisma: any;
  let notificationService: any;
  let surveyPointService: any;

  beforeEach(async () => {
    jest.clearAllMocks();

    prisma = {
      survey: { findFirst: jest.fn(), findUnique: jest.fn() },
      user: { findUnique: jest.fn() },
      response: {
        upsert: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      surveyRewardLog: { findUnique: jest.fn() },
      surveySubmission: { findUnique: jest.fn(), upsert: jest.fn() },
    };

    notificationService = {
      create: jest.fn().mockResolvedValue(undefined),
    };

    surveyPointService = {
      awardPointsOnCompletion: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ResponseService,
        { provide: PrismaService, useValue: prisma },
        { provide: NotificationService, useValue: notificationService },
        { provide: SurveyPointService, useValue: surveyPointService },
      ],
    }).compile();

    service = module.get<ResponseService>(ResponseService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('accepts anonymous guest responses on published free surveys without awarding incentives', async () => {
    const now = new Date();
    prisma.survey.findFirst.mockResolvedValue({
      id: 10,
      userId: 1,
      title: 'Free Poll',
      status: SurveyStatus.PUBLISHED,
      isFree: true,
      requireAuth: false,
      calculatedPoints: 0,
      endDate: null,
      sections: [{ questions: [{ id: 101, required: true }] }],
    });
    prisma.response.upsert.mockResolvedValue({
      id: 50,
      questionId: 101,
      guestSessionId: 'guest-uuid-123',
      userId: null,
      createdAt: now,
      updatedAt: now,
    });
    prisma.response.findMany.mockResolvedValue([{ questionId: 101 }]);

    const result = await service.create(
      { slug: 'free-poll', questionId: 101, answerText: 'Great!', guestSessionId: 'guest-uuid-123' },
      undefined,
    );

    expect(prisma.response.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          guestSessionId_questionId: {
            guestSessionId: 'guest-uuid-123',
            questionId: 101,
          },
        },
      }),
    );
    expect(result.surveyCompleted).toBe(true);
    expect(result.reward).toBeNull();
    expect(surveyPointService.awardPointsOnCompletion).not.toHaveBeenCalled();
  });

  it('does not award points when a signed-in user completes a free survey', async () => {
    const now = new Date();
    prisma.survey.findFirst.mockResolvedValue({
      id: 10,
      userId: 1,
      title: 'Free Poll',
      status: SurveyStatus.PUBLISHED,
      isFree: true,
      requireAuth: false,
      calculatedPoints: 0,
      endDate: null,
      sections: [{ questions: [{ id: 101, required: true }] }],
    });
    prisma.response.upsert.mockResolvedValue({
      id: 51,
      questionId: 101,
      userId: 7,
      createdAt: now,
      updatedAt: now,
    });
    prisma.response.findMany.mockResolvedValue([{ questionId: 101 }]);

    const result = await service.create(
      { slug: 'free-poll', questionId: 101, answerText: 'Hello' },
      7,
    );

    expect(result.surveyCompleted).toBe(true);
    expect(result.reward).toBeNull();
    expect(surveyPointService.awardPointsOnCompletion).not.toHaveBeenCalled();
  });

  it('rejects anonymous responses to paid surveys requiring auth', async () => {
    prisma.survey.findFirst.mockResolvedValue({
      id: 11,
      userId: 1,
      title: 'Paid Survey',
      status: SurveyStatus.PUBLISHED,
      isFree: false,
      requireAuth: true,
      sections: [],
    });

    await expect(
      service.create(
        { slug: 'paid-survey', questionId: 201, answerText: 'Hi', guestSessionId: 'guest-1' },
        undefined,
      ),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('requires a valid guestSessionId for anonymous submissions', async () => {
    prisma.survey.findFirst.mockResolvedValue({
      id: 10,
      userId: 1,
      title: 'Free Poll',
      status: SurveyStatus.PUBLISHED,
      isFree: true,
      requireAuth: false,
      endDate: null,
      sections: [],
    });

    await expect(
      service.create({ slug: 'free-poll', questionId: 101, answerText: 'Hi' }, undefined),
    ).rejects.toThrow(BadRequestException);
  });

  it('prevents a guest from modifying another guest’s response', async () => {
    prisma.response.findUnique.mockResolvedValue({
      id: 50,
      userId: null,
      guestSessionId: 'guest-owner',
      survey: { requireAuth: false, isFree: true },
    });

    await expect(
      service.update(50, { answerText: 'Tampered' }, undefined, 'guest-other'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects submissions when a free survey is paused', async () => {
    prisma.survey.findFirst.mockResolvedValue({
      id: 10,
      userId: 1,
      title: 'Paused Poll',
      status: SurveyStatus.PAUSED,
      isFree: true,
      requireAuth: false,
      endDate: null,
      sections: [],
    });

    await expect(
      service.create(
        { slug: 'paused-poll', questionId: 101, answerText: 'Late answer', guestSessionId: 'guest-1' },
        undefined,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('hydrates guest responses for a public free survey via x-guest-session-id', async () => {
    prisma.survey.findUnique.mockResolvedValue({ id: 10, requireAuth: false });
    prisma.response.findMany.mockResolvedValue([
      { id: 50, surveyId: 10, questionId: 101, guestSessionId: 'guest-1', answerText: 'Saved' },
    ]);

    const result = await service.findMySurvey(10, undefined, 'guest-1');

    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { surveyId: 10, guestSessionId: 'guest-1' },
      }),
    );
    expect(result.data).toHaveLength(1);
  });

  it('rejects unauthenticated findMySurvey on paid surveys requiring auth', async () => {
    prisma.survey.findUnique.mockResolvedValue({ id: 11, requireAuth: true });

    await expect(service.findMySurvey(11, undefined, 'guest-1')).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('records a SurveySubmission on submitSurvey and rejects repeat submissions when requireAuth=true', async () => {
    const now = new Date();
    prisma.survey.findUnique.mockResolvedValue({
      id: 10,
      status: SurveyStatus.PUBLISHED,
      isFree: true,
      requireAuth: true,
      endDate: null,
    });
    prisma.surveySubmission.findUnique.mockResolvedValueOnce(null);
    prisma.surveySubmission.upsert.mockResolvedValue({
      id: 1,
      userId: 42,
      surveyId: 10,
      submittedAt: now,
    });

    const first = await service.submitSurvey(10, 42);
    expect(first.hasSubmitted).toBe(true);
    expect(prisma.surveySubmission.upsert).toHaveBeenCalled();

    prisma.surveySubmission.findUnique.mockResolvedValueOnce({ id: 1 });
    await expect(service.submitSurvey(10, 42)).rejects.toThrow(ConflictException);
  });

  it('rejects creating new answers when user has already submitted a requireAuth=true survey', async () => {
    prisma.survey.findFirst.mockResolvedValue({
      id: 10,
      userId: 1,
      title: 'Limited Free Poll',
      status: SurveyStatus.PUBLISHED,
      isFree: true,
      requireAuth: true,
      calculatedPoints: 0,
      endDate: null,
      sections: [{ questions: [{ id: 101, required: true }] }],
    });
    prisma.surveySubmission.findUnique.mockResolvedValue({ id: 1 });

    await expect(
      service.create({ slug: 'limited-free', questionId: 101, answerText: 'Again' }, 42),
    ).rejects.toThrow(ConflictException);
  });

  it('stores signed-in repeat submissions on open free surveys under guestSessionId so previous answers are not overwritten', async () => {
    const now = new Date();
    prisma.survey.findFirst.mockResolvedValue({
      id: 10,
      userId: 1,
      title: 'Open Free Poll',
      status: SurveyStatus.PUBLISHED,
      isFree: true,
      requireAuth: false,
      calculatedPoints: 0,
      endDate: null,
      sections: [{ questions: [{ id: 101, required: true }] }],
    });
    prisma.response.upsert.mockResolvedValue({
      id: 99,
      questionId: 101,
      guestSessionId: 'repeat-session-123',
      userId: null,
      createdAt: now,
      updatedAt: now,
    });
    prisma.response.findMany.mockResolvedValue([{ questionId: 101 }]);

    await service.create(
      {
        slug: 'open-free-poll',
        questionId: 101,
        answerText: 'Second submission',
        guestSessionId: 'repeat-session-123',
      },
      42,
    );

    expect(prisma.response.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          guestSessionId_questionId: {
            guestSessionId: 'repeat-session-123',
            questionId: 101,
          },
        },
      }),
    );
  });

  describe('exportSurveyResponses', () => {
    const mockSurveyForExport = {
      id: 10,
      userId: 1,
      title: 'Customer Feedback',
      description: 'Annual survey',
      slug: 'customer-feedback',
      status: SurveyStatus.PUBLISHED,
      isFree: true,
      requireAuth: false,
      sections: [
        {
          id: 1,
          title: 'Personal Info & Feedback',
          order: 1,
          questions: [
            { id: 101, text: 'Your Full Name', type: QuestionType.TEXT, order: 1 },
            { id: 102, text: 'Satisfaction', type: QuestionType.RATING, order: 2 },
            {
              id: 103,
              text: 'Preferences',
              type: QuestionType.LIKERT,
              order: 3,
              statements: ['I love to travel', 'FCT is bigger than Lagos'],
            },
            {
              id: 104,
              text: 'Breakdown',
              type: QuestionType.MATRIX,
              order: 4,
              matrix: { operator: 'add', rows: ['Males'], cols: ['Below 30', 'Above 30'] },
            },
            { id: 105, text: 'Rank priorities', type: QuestionType.RANKING, order: 5 },
          ],
        },
      ],
      responses: [
        {
          id: 1,
          userId: 99,
          guestSessionId: null,
          questionId: 101,
          answerText: '=HYPERLINK("http://evil.test")',
          createdAt: new Date('2026-12-20T10:00:00Z'),
          updatedAt: new Date('2026-12-20T10:00:00Z'),
        },
        {
          id: 2,
          userId: 99,
          guestSessionId: null,
          questionId: 102,
          rating: 5,
          createdAt: new Date('2026-12-20T10:01:00Z'),
          updatedAt: new Date('2026-12-20T10:01:00Z'),
        },
        {
          id: 3,
          userId: 99,
          guestSessionId: null,
          questionId: 103,
          matrixAnswer: { 'I love to travel': 'Yes', 'FCT is bigger than Lagos': 'No' },
          createdAt: new Date('2026-12-20T10:02:00Z'),
          updatedAt: new Date('2026-12-20T10:02:00Z'),
        },
        {
          id: 4,
          userId: 99,
          guestSessionId: null,
          questionId: 104,
          matrixAnswer: { 'Males:Below 30': 4, 'Males:Above 30': 6 },
          createdAt: new Date('2026-12-20T10:03:00Z'),
          updatedAt: new Date('2026-12-20T10:03:00Z'),
        },
        {
          id: 5,
          userId: 99,
          guestSessionId: null,
          questionId: 105,
          matrixAnswer: { Speed: '2', Quality: '1' },
          createdAt: new Date('2026-12-20T10:04:00Z'),
          updatedAt: new Date('2026-12-20T10:04:00Z'),
        },
        {
          id: 6,
          userId: null,
          guestSessionId: 'secret-guest-uuid-xyz',
          questionId: 101,
          answerText: 'Ada Lovelace',
          createdAt: new Date('2026-12-20T11:00:00Z'),
          updatedAt: new Date('2026-12-20T11:00:00Z'),
        },
      ],
      submissions: [{ userId: 99, submittedAt: new Date('2026-12-20T10:05:00Z') }],
    };

    it('rejects export by non-owner non-admin users', async () => {
      prisma.survey.findUnique.mockResolvedValue(mockSurveyForExport);

      await expect(
        service.exportSurveyResponses(10, 'csv', 777, 'user'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('exports anonymized CSV with UTF-8 BOM, formula protection, Likert/Matrix expansion, and personal-info question answers', async () => {
      prisma.survey.findUnique.mockResolvedValue(mockSurveyForExport);

      const result = await service.exportSurveyResponses(10, 'csv', 1, 'user');
      expect(result.filename).toBe('customer-feedback-responses.csv');
      expect(result.contentType).toBe('text/csv; charset=utf-8');

      const csv = result.buffer.toString('utf8');
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv).toContain('Respondent #1');
      expect(csv).toContain('Respondent #2');
      // Account / session identifiers must never leak
      expect(csv).not.toContain('secret-guest-uuid-xyz');
      // Formula injection neutralized
      expect(csv).toContain("'=HYPERLINK(");
      // Personal info asked explicitly as a question IS exported
      expect(csv).toContain('Ada Lovelace');
      // Likert sub-columns, Matrix computed result (4+6=10), and Ranking order
      expect(csv).toContain('Q3. Preferences — I love to travel');
      expect(csv).toContain('Q4. Breakdown — Males [Result]');
      expect(csv).toContain(',4,6,10,');
      expect(csv).toContain('1. Quality; 2. Speed');
    });

    it('exports a valid multi-sheet Excel (.xlsx) workbook for owner or admin', async () => {
      prisma.survey.findUnique.mockResolvedValue(mockSurveyForExport);

      const result = await service.exportSurveyResponses(10, 'xlsx', 555, 'Admin');
      expect(result.filename).toBe('customer-feedback-responses.xlsx');
      expect(result.contentType).toContain('spreadsheetml.sheet');

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(result.buffer as any);

      const responsesSheet = wb.getWorksheet('Responses');
      const summarySheet = wb.getWorksheet('Summary');
      expect(responsesSheet).toBeDefined();
      expect(summarySheet).toBeDefined();
      expect(responsesSheet?.rowCount).toBe(3); // header + 2 anonymized respondents
      expect(responsesSheet?.getRow(2).getCell(2).value).toBe('Respondent #1');
      expect(responsesSheet?.getRow(3).getCell(2).value).toBe('Respondent #2');
    });
  });

  describe('automated confirmation emails on submitSurvey', () => {
    it('sends automated email to guest answer from mapped Short Text question', async () => {
      prisma.survey.findUnique.mockResolvedValue({
        id: 25,
        title: 'Event Feedback',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: false,
        endDate: null,
        autoEmailEnabled: true,
        autoEmailQuestionId: 901,
        autoEmailSubject: 'Thanks for {{survey_title}}',
        autoEmailBody: 'We received your feedback!',
        autoEmailCtaLabel: 'Visit Site',
        autoEmailCtaUrl: 'https://example.com',
        autoEmailReplyTo: null,
        user: { email: 'creator@example.com' },
      });
      prisma.response.findFirst.mockResolvedValue({
        answerText: 'guest.user@example.com',
      });

      const res = await service.submitSurvey(25, undefined, 'guest_session_abc');
      expect(res.status).toBe('success');

      // Allow fire-and-forget async email promise to flush
      await new Promise((resolve) => setImmediate(resolve));

      expect(mailService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'guest.user@example.com',
          subject: 'Thanks for Event Feedback',
          text: 'We received your feedback!',
          replyTo: undefined,
          cta: { label: 'Visit Site', url: 'https://example.com' },
        }),
      );
    });

    it('falls back to signed-in respondent account email when no email question is mapped', async () => {
      const now = new Date();
      prisma.survey.findUnique.mockResolvedValue({
        id: 26,
        title: 'Employee Pulse',
        status: SurveyStatus.PUBLISHED,
        isFree: false,
        requireAuth: true,
        endDate: null,
        autoEmailEnabled: true,
        autoEmailQuestionId: null,
        autoEmailSubject: 'Received {{survey_title}}',
        autoEmailBody: 'Hello {{respondent_name}}, thank you!',
        autoEmailCtaLabel: null,
        autoEmailCtaUrl: null,
        autoEmailReplyTo: 'hr@company.com',
        user: { email: 'owner@company.com' },
      });
      prisma.surveySubmission.findUnique.mockResolvedValue(null);
      prisma.surveySubmission.upsert.mockResolvedValue({ submittedAt: now });
      prisma.user.findUnique.mockResolvedValue({
        email: 'ada@company.com',
        firstName: 'Ada',
      });

      await service.submitSurvey(26, 42);
      await new Promise((resolve) => setImmediate(resolve));

      expect(mailService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'ada@company.com',
          greeting: '',
          subject: 'Received Employee Pulse',
          text: 'Hello Ada, thank you!',
          replyTo: 'hr@company.com',
        }),
      );
    });

    it('does not send an email when autoEmailEnabled is false', async () => {
      prisma.survey.findUnique.mockResolvedValue({
        id: 27,
        title: 'Quiet Survey',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: false,
        endDate: null,
        autoEmailEnabled: false,
        autoEmailQuestionId: null,
        user: { email: 'owner@company.com' },
      });

      await service.submitSurvey(27, undefined, 'guest_session_xyz');
      await new Promise((resolve) => setImmediate(resolve));

      expect(mailService.sendEmail).not.toHaveBeenCalled();
    });

    it('sends the matching conditional CTA button based on the respondent choice answer', async () => {
      prisma.survey.findUnique.mockResolvedValue({
        id: 28,
        title: 'Onboarding Survey',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: false,
        endDate: null,
        autoEmailEnabled: true,
        autoEmailQuestionId: 901,
        autoEmailNameQuestionId: 903,
        autoEmailSubject: 'Welcome to {{survey_title}}',
        autoEmailBody: 'Here is your personalized next step.',
        autoEmailCtaLabel: 'General Portal',
        autoEmailCtaUrl: 'https://example.com/general',
        autoEmailCtaRules: {
          mode: 'conditional',
          questionId: 902,
          rules: [
            {
              optionText: 'Creator',
              label: 'Open Creator Kit',
              url: 'https://example.com/creator-kit',
            },
            {
              optionText: 'Business',
              label: 'Book Demo',
              url: 'https://example.com/demo',
              body: 'Thanks {{respondent_name}} for telling us about your business in {{survey_title}}!',
            },
          ],
        },
        autoEmailReplyTo: null,
        user: { email: 'owner@example.com' },
      });

      prisma.response.findFirst
        .mockResolvedValueOnce({ answerText: 'biz@example.com' })
        .mockResolvedValueOnce({ answerText: 'Joseph' })
        .mockResolvedValueOnce({ answerOption: { id: 2, text: 'Business' } });

      await service.submitSurvey(28, undefined, 'guest_cond_1');
      await new Promise((resolve) => setImmediate(resolve));

      expect(mailService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'biz@example.com',
          greeting: '',
          text: 'Thanks Joseph for telling us about your business in Onboarding Survey!',
          cta: { label: 'Book Demo', url: 'https://example.com/demo' },
        }),
      );
    });

    it('uses the optional fallback CTA when the chosen option has no mapped rule', async () => {
      prisma.survey.findUnique.mockResolvedValue({
        id: 29,
        title: 'Onboarding Survey',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: false,
        endDate: null,
        autoEmailEnabled: true,
        autoEmailQuestionId: 901,
        autoEmailSubject: 'Welcome',
        autoEmailBody: 'Hi {{respondent_name}},\n\nThanks!',
        autoEmailCtaLabel: 'Explore Home',
        autoEmailCtaUrl: 'https://example.com/home',
        autoEmailCtaRules: {
          mode: 'conditional',
          questionId: 902,
          rules: [
            {
              optionText: 'Creator',
              label: 'Open Creator Kit',
              url: 'https://example.com/creator-kit',
            },
          ],
        },
        autoEmailReplyTo: null,
        user: { email: 'owner@example.com' },
      });

      prisma.response.findFirst
        .mockResolvedValueOnce({ answerText: 'other@example.com' })
        .mockResolvedValueOnce({
          answerOptions: [{ id: 3, text: 'Just Browsing' }],
        });
      prisma.response.findMany.mockResolvedValueOnce([
        {
          answerText: 'tom cruise',
          question: { text: 'Your Name' },
        },
      ]);

      await service.submitSurvey(29, undefined, 'guest_cond_2');
      await new Promise((resolve) => setImmediate(resolve));

      expect(mailService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'other@example.com',
          greeting: 'Hi Tom,',
          text: 'Thanks!',
          cta: { label: 'Explore Home', url: 'https://example.com/home' },
        }),
      );
    });
  });
});
