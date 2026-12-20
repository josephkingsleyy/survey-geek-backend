import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { SurveyStatus } from '@prisma/client';
import { ResponseService } from './response.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { NotificationService } from 'src/notification/notification.service';
import { SurveyPointService } from 'src/survey/survey-point.service';

describe('ResponseService', () => {
  let service: ResponseService;
  let prisma: any;
  let notificationService: any;
  let surveyPointService: any;

  beforeEach(async () => {
    jest.clearAllMocks();

    prisma = {
      survey: { findFirst: jest.fn(), findUnique: jest.fn() },
      response: {
        upsert: jest.fn(),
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
});
