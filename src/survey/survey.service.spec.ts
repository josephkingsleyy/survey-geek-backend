import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { SurveyStatus } from '@prisma/client';
import { SurveyService } from './survey.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { NotificationService } from 'src/notification/notification.service';
import { PricingService } from './pricing.service';
import { SurveyPointService } from './survey-point.service';
import { sendEmail } from 'src/common/utils/mail-service';

jest.mock('src/common/utils/mail-service', () => ({
  sendEmail: jest.fn().mockResolvedValue(undefined),
}));

describe('SurveyService', () => {
  let service: SurveyService;
  let prisma: any;
  let notificationService: any;
  let pricingService: any;
  let surveyPointService: any;

  beforeEach(async () => {
    jest.clearAllMocks();

    prisma = {
      user: { findUnique: jest.fn(), findMany: jest.fn() },
      wallet: { findUnique: jest.fn(), update: jest.fn() },
      walletTransaction: { create: jest.fn() },
      survey: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
      },
      section: { create: jest.fn() },
      question: { create: jest.fn() },
      surveySubmission: { findUnique: jest.fn() },
      $transaction: jest.fn((cb: any) => cb(prisma)),
    };

    notificationService = {
      create: jest.fn().mockResolvedValue(undefined),
      broadcast: jest.fn().mockResolvedValue(undefined),
    };

    pricingService = {
      calculatePrice: jest.fn().mockReturnValue(25000),
    };

    surveyPointService = {
      calculateSurveyPoints: jest.fn().mockResolvedValue({ level: 2, points: 150 }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SurveyService,
        { provide: PrismaService, useValue: prisma },
        { provide: NotificationService, useValue: notificationService },
        { provide: PricingService, useValue: pricingService },
        { provide: SurveyPointService, useValue: surveyPointService },
      ],
    }).compile();

    service = module.get<SurveyService>(SurveyService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('free surveys', () => {
    it('creates a free survey with 0 cost, no wallet debit, no invoice, and requireAuth=false', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 1,
        email: 'creator@example.com',
      });
      prisma.survey.create.mockResolvedValue({
        id: 10,
        title: 'Community Feedback',
        slug: 'free-slug-123',
        isFree: true,
        requireAuth: false,
        price: 0,
        calculatedPoints: 0,
      });
      prisma.section.create.mockResolvedValue({
        id: 100,
        title: 'Section 1',
        surveyId: 10,
      });

      const result = await service.create(
        { title: 'Community Feedback', description: 'Quick poll', isFree: true },
        1,
      );

      expect(result.isFree).toBe(true);
      expect(result.requireAuth).toBe(false);
      expect(pricingService.calculatePrice).not.toHaveBeenCalled();
      expect(surveyPointService.calculateSurveyPoints).not.toHaveBeenCalled();
      expect(prisma.wallet.findUnique).not.toHaveBeenCalled();
      expect(prisma.wallet.update).not.toHaveBeenCalled();
      expect(prisma.walletTransaction.create).not.toHaveBeenCalled();
      expect(sendEmail).not.toHaveBeenCalled();
      expect(notificationService.create).not.toHaveBeenCalled();
    });

    it('allows unauthenticated access to published free surveys and redacts creator email', async () => {
      prisma.survey.findFirst.mockResolvedValue({
        id: 10,
        slug: 'free-slug-123',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: false,
        endDate: null,
        user: { id: 1, email: 'creator@example.com' },
        sections: [],
      });

      const result = await service.findOne('free-slug-123', null);

      expect(result.slug).toBe('free-slug-123');
      expect(result.user).toBeUndefined();
      expect(result.isExpired).toBe(false);
    });

    it('blocks unauthenticated access to paid or unpublished surveys', async () => {
      prisma.survey.findFirst.mockResolvedValue({
        id: 11,
        slug: 'paid-slug',
        status: SurveyStatus.PUBLISHED,
        isFree: false,
        requireAuth: true,
        endDate: null,
        user: { id: 1, email: 'creator@example.com' },
        sections: [],
      });

      await expect(service.findOne('paid-slug', null)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('tracks distinct anonymous guest respondents alongside signed-in users in getSurveyDetails', async () => {
      const now = new Date();
      prisma.survey.findUnique.mockResolvedValue({
        id: 10,
        slug: 'free-slug-123',
        title: 'Open Poll',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: false,
        userId: 1,
        minResponse: 0,
        createdAt: now,
        updatedAt: now,
        user: { id: 1, firstName: 'Host', lastName: 'User', email: 'host@example.com' },
        surveyInterests: [],
        sections: [{ questions: [{ id: 1 }, { id: 2 }] }],
        responses: [
          { id: 1, userId: null, guestSessionId: 'guest-a', updatedAt: now, createdAt: now, user: null },
          { id: 2, userId: null, guestSessionId: 'guest-a', updatedAt: now, createdAt: now, user: null },
          { id: 3, userId: null, guestSessionId: 'guest-b', updatedAt: now, createdAt: now, user: null },
          {
            id: 4,
            userId: 9,
            guestSessionId: null,
            updatedAt: now,
            createdAt: now,
            user: { id: 9, firstName: 'Ada', lastName: 'Lovelace', profilePhoto: null },
          },
        ],
      });
      prisma.survey.findMany.mockResolvedValue([]);

      const details = await service.getSurveyDetails('free-slug-123');

      expect(details.stats.totalResponses).toBe(3);
      expect(details.respondents).toHaveLength(3);
      expect(details.respondents.map((r: any) => r.name)).toEqual([
        'Guest #1',
        'Guest #2',
        'Ada Lovelace',
      ]);
      expect(details.respondents[0].progress).toBe(100);
      expect(details.respondents[1].progress).toBe(50);
    });

    it('auto-publishes free surveys without admin review or community broadcasts', async () => {
      prisma.survey.findUnique.mockResolvedValue({
        id: 10,
        slug: 'free-slug-123',
        status: SurveyStatus.DRAFT,
        isFree: true,
        requireAuth: false,
        surveyInterests: [],
      });
      prisma.survey.update.mockResolvedValue({
        id: 10,
        title: 'Open Poll',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: false,
        user: { id: 1, email: 'creator@example.com' },
        reviewer: null,
        surveyInterests: [],
      });

      const updated = await service.update(
        '10',
        { status: SurveyStatus.PENDING },
        1,
      );

      expect(updated.status).toBe(SurveyStatus.PUBLISHED);
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: SurveyStatus.PUBLISHED }),
        }),
      );
      expect(notificationService.broadcast).not.toHaveBeenCalled();
    });

    it('returns isClosed=true for guests opening a paused free survey instead of 401', async () => {
      prisma.survey.findFirst.mockResolvedValue({
        id: 10,
        slug: 'paused-free',
        status: SurveyStatus.PAUSED,
        isFree: true,
        requireAuth: false,
        endDate: null,
        user: { id: 1, email: 'creator@example.com' },
        sections: [],
      });

      const result = await service.findOne('paused-free', null);

      expect(result.isClosed).toBe(true);
      expect(result.user).toBeUndefined();
    });

    it('does not re-send the published email when resuming a paused free survey', async () => {
      prisma.survey.findUnique.mockResolvedValue({
        id: 10,
        slug: 'paused-free',
        status: SurveyStatus.PAUSED,
        isFree: true,
        requireAuth: false,
        surveyInterests: [],
      });
      prisma.survey.update.mockResolvedValue({
        id: 10,
        title: 'Open Poll',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: false,
        user: { id: 1, email: 'creator@example.com' },
        reviewer: null,
        surveyInterests: [],
      });

      const updated = await service.update(
        '10',
        { status: SurveyStatus.PUBLISHED },
        1,
      );

      expect(updated.status).toBe(SurveyStatus.PUBLISHED);
      expect(sendEmail).not.toHaveBeenCalled();
      expect(notificationService.broadcast).not.toHaveBeenCalled();
    });

    it('allows enabling and disabling requireAuth (limit 1 response per user) on a free survey', async () => {
      prisma.survey.findUnique.mockResolvedValue({
        id: 10,
        slug: 'free-poll',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: false,
        surveyInterests: [],
      });
      prisma.survey.update.mockResolvedValue({
        id: 10,
        title: 'Free Poll',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: true,
        user: { id: 1, email: 'creator@example.com' },
        reviewer: null,
        surveyInterests: [],
      });

      const updated = await service.update('10', { requireAuth: true }, 1);

      expect(updated.requireAuth).toBe(true);
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ requireAuth: true }),
        }),
      );
    });

    it('returns hasSubmitted=true when signed-in user already submitted a requireAuth survey', async () => {
      prisma.survey.findFirst.mockResolvedValue({
        id: 10,
        slug: 'limited-free',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: true,
        endDate: null,
        user: { id: 1, email: 'creator@example.com' },
        sections: [],
      });
      prisma.surveySubmission.findUnique.mockResolvedValue({ id: 99 });

      const result = await service.findOne('limited-free', { sub: 42 });

      expect(result.hasSubmitted).toBe(true);
      expect(prisma.surveySubmission.findUnique).toHaveBeenCalledWith({
        where: { userId_surveyId: { userId: 42, surveyId: 10 } },
        select: { id: true },
      });
    });

    it('rejects unauthenticated guests when a free survey has requireAuth=true', async () => {
      prisma.survey.findFirst.mockResolvedValue({
        id: 10,
        slug: 'limited-free',
        status: SurveyStatus.PUBLISHED,
        isFree: true,
        requireAuth: true,
        endDate: null,
        user: { id: 1, email: 'creator@example.com' },
        sections: [],
      });

      await expect(service.findOne('limited-free', null)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('returns lightweight public metadata via getPublicMetadata for published surveys without exposing questions', async () => {
      prisma.survey.findFirst.mockResolvedValue({
        title: 'Customer Satisfaction',
        description: 'Tell us how we did',
        status: SurveyStatus.PUBLISHED,
        isFree: false,
        requireAuth: true,
      });

      const meta = await service.getPublicMetadata('customer-sat');

      expect(meta).toEqual({
        title: 'Customer Satisfaction',
        description: 'Tell us how we did',
        status: SurveyStatus.PUBLISHED,
        isFree: false,
        requireAuth: true,
      });
      expect(prisma.survey.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            slug: 'customer-sat',
            status: {
              in: [
                SurveyStatus.PUBLISHED,
                SurveyStatus.PAUSED,
                SurveyStatus.COMPLETED,
              ],
            },
          },
        }),
      );
    });
  });
});
