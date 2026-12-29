import { randomBytes, randomUUID } from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateSurveyDto } from './dto/create-survey.dto';
import { TestAutoEmailDto, UpdateSurveyDto } from './dto/update-survey.dto';
import { NotificationService } from 'src/notification/notification.service';
import { Limit } from 'src/common/utils/app';
import { sendEmail } from 'src/common/utils/mail-service';
import {
  AutoEmailCtaConfig,
  buildSurveyAutoEmail,
  isSafeHttpUrl,
  isValidEmailAddress,
  resolveSurveyAutoEmailCta,
  sanitizeAutoEmailCtaConfig,
} from 'src/common/utils/survey-auto-email.util';
import { SurveyStatus } from '@prisma/client';
import { PricingService } from './pricing.service';
import { SurveyPointService } from './survey-point.service';
import { buildInvoiceEmail, buildInvoiceLineItems } from './invoice-email.template';

@Injectable()
export class SurveyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationService: NotificationService,
    private readonly pricingService: PricingService,
    private readonly surveyPointService: SurveyPointService,
  ) { }

  private async validateAndProcessAudienceAndInterests(
    dto: any
  ) {
    if (dto.targetAudience === 'specific') {
      // Specific audience:
      // - Clear interests
      dto.surveyInterestIds = [];

      // - Validate that audienceOccupation, audienceState, timeline, modeOfCollection, questionNumber are present
      if (!dto.audienceOccupation || (Array.isArray(dto.audienceOccupation) && dto.audienceOccupation.length === 0) || dto.audienceOccupation === "") {
        throw new BadRequestException('Occupation is required for specific audience');
      }
      if (!dto.audienceState || (Array.isArray(dto.audienceState) && dto.audienceState.length === 0) || dto.audienceState === "") {
        throw new BadRequestException('State is required for specific audience');
      }
      if (!dto.timeline) {
        throw new BadRequestException('Timeline is required for specific audience');
      }
      if (!dto.modeOfCollection) {
        throw new BadRequestException('Mode of collection is required for specific audience');
      }
      if (!dto.questionNumber) {
        throw new BadRequestException('Question count is required for specific audience');
      }
    } else {
      // General audience (or general is default)
      // Clear target specific fields
      dto.audienceOccupation = null;
      dto.audienceState = null;
      dto.timeline = null;
      dto.modeOfCollection = null;
      dto.questionNumber = null;
      dto.support = null;
    }
  }

  private countUniqueRespondents(
    responses: Array<{
      id?: number;
      userId?: number | null;
      guestSessionId?: string | null;
    }> = [],
  ): number {
    const keys = new Set<string>();
    for (const resp of responses) {
      if (resp.userId != null) {
        keys.add(`user:${resp.userId}`);
      } else if (resp.guestSessionId) {
        keys.add(`guest:${resp.guestSessionId}`);
      } else if (resp.id != null) {
        keys.add(`anon:${resp.id}`);
      }
    }
    return keys.size;
  }

  async create(createSurveyDto: CreateSurveyDto, userId: number) {
    const isFree = Boolean(createSurveyDto.isFree);
    const requireAuth = isFree ? false : (createSurveyDto.requireAuth ?? true);

    if (isFree) {
      createSurveyDto.targetAudience = 'public';
      createSurveyDto.audienceOccupation = undefined;
      createSurveyDto.audienceState = undefined;
      createSurveyDto.timeline = undefined;
      createSurveyDto.modeOfCollection = undefined;
      createSurveyDto.questionNumber = undefined;
      createSurveyDto.support = undefined;
      createSurveyDto.minResponse = 0;
    } else {
      await this.validateAndProcessAudienceAndInterests(createSurveyDto);
    }

    const { questions, surveyInterestIds, audienceOccupation, audienceState, ...surveyData } = createSurveyDto;

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const slug = randomBytes(9).toString('base64url');

    const calculatedPrice = isFree ? 0 : this.pricingService.calculatePrice(createSurveyDto);
    const pointCalculation = isFree
      ? { level: 0, points: 0 }
      : await this.surveyPointService.calculateSurveyPoints(createSurveyDto);

    // ── Transaction: only fast DB writes in here ─────────────────────────────
    const result = await this.prisma.$transaction(async (tx) => {
      let wallet: { id: number; balance: number } | null = null;
      if (!isFree) {
        wallet = await tx.wallet.findUnique({ where: { userId } });
        if (!wallet) throw new NotFoundException('Wallet not found');
        if (wallet.balance < calculatedPrice) throw new BadRequestException('Insufficient points');

        await tx.wallet.update({
          where: { userId },
          data: { balance: { decrement: calculatedPrice } },
        });
      }

      const survey = await tx.survey.create({
        data: {
          ...surveyData,
          slug,
          userId,
          isFree,
          requireAuth,
          price: calculatedPrice,
          calculatedLevel: pointCalculation.level,
          calculatedPoints: pointCalculation.points,
          audienceOccupation: audienceOccupation ? JSON.stringify(audienceOccupation) : null,
          audienceState: audienceState ? JSON.stringify(audienceState) : null,
          surveyInterests: surveyInterestIds?.length
            ? { connect: surveyInterestIds.map((id) => ({ id })) }
            : undefined,
        },
        include: { surveyInterests: true },
      });

      if (!isFree && wallet) {
        await tx.walletTransaction.create({
          data: {
            walletId: wallet.id,
            amount: -calculatedPrice,
            type: 'debit',
            description: `Survey creation with id:${survey.id} and title: ${survey.title}, ${calculatedPrice}`,
          },
        });
      }

      const section = await tx.section.create({
        data: {
          title: `Section 1 for ${survey.title}`,
          description: 'Default section created with survey',
          surveyId: survey.id,
          order: 1,
        },
      });

      if (questions?.length) {
        await Promise.all(
          questions.map((q) =>
            tx.question.create({
              data: {
                text: q.text,
                type: q.type,
                options: q.options ?? [],
                scaleMin: q.scaleMin ?? null,
                scaleMax: q.scaleMax ?? null,
                allowUpload: q.allowUpload ?? false,
                allowTime: q.allowTime ?? false,
                allowedRange: q.allowedRange ?? null,
                timeFormat: q.timeFormat ?? '24_HOUR',
                multipleChoiceOptionSelectionRule: q.multipleChoiceOptionSelectionRule ?? null,
                multipleChoiceOptionSelectionCount: q.multipleChoiceOptionSelectionCount ?? null,
                levels: q.levels ?? 5,
                symbol: q.symbol ?? 'star',
                statements: q.statements ?? [],
                required: q.required ?? false,
                description: q.description ?? null,
                maxFiles: q.maxFiles ?? 1,
                maxSize: q.maxSize ?? 2048,
                uploadedFiles: q.uploadedFiles ?? [],
                order: q.order ?? 1,
                branchCondition: q.branchCondition ?? null,
                sectionId: section.id,
                userId,
              },
            }),
          ),
        );
      }

      return {
        ...survey,
        sections: [{ ...section, questions: questions ?? [] }],
      };
    }, {
      timeout: 15000,
      maxWait: 5000
    }).catch((error) => {
      console.error('❌ Failed to create survey:', error);
      throw new InternalServerErrorException(`Failed to create survey: ${error.message}`);
    });

    if (!result) throw new NotFoundException('Survey not found after creation');

    // ── Side-effects: run after transaction commits, don't block the response ─
    // Fire-and-forget — failures here won't roll back the survey
    if (!isFree) {
      const lineItems = buildInvoiceLineItems(createSurveyDto);
      const htmlBody = buildInvoiceEmail({
        surveyTitle: result?.title ?? "untitle survey",
        surveyId: result?.id,
        userEmail: user?.email,
        lineItems,
        total: calculatedPrice,
      });
      sendEmail({
        to: user.email,
        subject: `Invoice – ${result.title} (${calculatedPrice.toLocaleString()} pts deducted)`,
        text: `Your survey "${result.title}" was created successfully. Your wallet was debited ${calculatedPrice} points.`,
        html: htmlBody,
      }).catch((err) => console.error('❌ Email failed:', err));

      this.notificationService.create({
        title: 'Debit Notification',
        message: `Your survey "${result.title}" was created successfully. Your wallet was debited ${calculatedPrice} points.`,
        userId,
        type: 'debit',
      }).catch((err) => console.error('❌ Notification failed:', err));
    }

    return result;
  }

  async findAll(
    page = 1,
    limit = Limit,
    filters: {
      date?: string;
      status?: string;
      search?: string;
      category?: string;
      published?: any;
      completed?: any;
      trash?: any;
      pending?: any;
      draft?: any;
    } = {},
    user?: any,
  ) {
    const skip = (page - 1) * limit;
    const {
      date,
      status,
      search,
      category,
      published,
      completed,
      trash,
      pending,
      draft,
    } = filters;

    const baseWhere: any = {};

    if (date) {
      const startDate = new Date(date);
      startDate.setHours(0, 0, 0, 0);

      const endDate = new Date(date);
      endDate.setHours(23, 59, 59, 999);

      baseWhere.createdAt = {
        gte: startDate,
        lte: endDate,
      };
    }

    if (search) {
      baseWhere.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (category) {
      baseWhere.surveyInterests = {
        some: {
          name: { contains: category, mode: 'insensitive' },
        },
      };
    }

    const currentUserId = user?.userId || user?.sub || user?.id;
    const whereClause: any = { ...baseWhere };

    if (status) {
      whereClause.status = status;
      if (status === SurveyStatus.DRAFT && currentUserId) {
        whereClause.userId = currentUserId;
      } else if (status === SurveyStatus.TRASH && currentUserId) {
        whereClause.userId = currentUserId;
      }
    } else if (published === 'true' || published === true) {
      whereClause.status = SurveyStatus.PUBLISHED;
    } else if (completed === 'true' || completed === true) {
      whereClause.status = SurveyStatus.COMPLETED;
    } else if (trash === 'true' || trash === true) {
      whereClause.status = SurveyStatus.TRASH;
      if (currentUserId) whereClause.userId = currentUserId;
    } else if (pending === 'true' || pending === true) {
      whereClause.status = SurveyStatus.PENDING;
    } else if (draft === 'true' || draft === true) {
      whereClause.status = SurveyStatus.DRAFT;
      if (currentUserId) whereClause.userId = currentUserId;
    } else {
      // "All Surveys" tab: exclude TRASH, and exclude other users' DRAFTs
      whereClause.status = { not: SurveyStatus.TRASH };
      whereClause.AND = [
        {
          OR: [
            { status: { not: SurveyStatus.DRAFT } },
            ...(currentUserId ? [{ userId: currentUserId, status: SurveyStatus.DRAFT }] : []),
          ],
        },
      ];
    }


    const [surveys, total, statusCounts] = await Promise.all([
      this.prisma.survey.findMany({
        where: whereClause,
        skip,
        take: limit,
        include: {
          sections: {
            orderBy: { order: 'asc' },
            include: {
              questions: {
                orderBy: { order: 'asc' },
              },
            },
          },
          responses: true,
          user: { select: { id: true, email: true, firstName: true, lastName: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.survey.count({ where: whereClause }),

      this.prisma.survey.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: {
          status: true,
        },
      }),
    ]);


    const countMap = {
      draftCount: 0,
      publishedCount: 0,
      pausedCount: 0,
      completedCount: 0,
      pendingCount: 0,
      trashedCount: 0,
    };

    const statusKeyMap = {
      DRAFT: 'draftCount',
      PUBLISHED: 'publishedCount',
      PAUSED: 'pausedCount',
      COMPLETED: 'completedCount',
      PENDING: 'pendingCount',
      TRASH: 'trashedCount',
    };

    statusCounts.forEach((item) => {
      const key = statusKeyMap[item.status];
      if (key) {
        countMap[key] = item._count.status;
      }
    });

    return {
      data: surveys.map((s) => ({
        ...s,
        respondentCount: this.countUniqueRespondents(s.responses),
      })),
      total,
      page,
      lastPage: Math.ceil(total / limit),
      count: countMap,
    };
  }

  async findAllByUser(
    userId: number,
    page = 1,
    limit = Limit,
    filters: {
      date?: string;
      status?: string;
      search?: string;
      category?: string;
      published?: any;
      completed?: any;
      trash?: any;
      pending?: any;
      draft?: any;
    } = {},
  ) {
    const skip = (page - 1) * limit;
    const {
      date,
      status,
      search,
      category,
      published,
      completed,
      trash,
      pending,
      draft,
    } = filters;

    const baseWhere: any = { userId };

    if (date) {
      const startDate = new Date(date);
      startDate.setHours(0, 0, 0, 0);

      const endDate = new Date(date);
      endDate.setHours(23, 59, 59, 999);

      baseWhere.createdAt = {
        gte: startDate,
        lte: endDate,
      };
    }

    if (search) {
      baseWhere.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (category) {
      baseWhere.surveyInterests = {
        some: {
          name: { contains: category, mode: 'insensitive' },
        },
      };
    }

    const whereClause = { ...baseWhere };

    if (status) {
      whereClause.status = status;
    } else {
      if (published === 'true' || published === true)
        whereClause.status = SurveyStatus.PUBLISHED;
      if (completed === 'true' || completed === true)
        whereClause.status = SurveyStatus.COMPLETED;
      if (trash === 'true' || trash === true) whereClause.status = SurveyStatus.TRASH;
      if (pending === 'true' || pending === true)
        whereClause.status = SurveyStatus.PENDING;
      if (draft === 'true' || draft === true) whereClause.status = 'DRAFT';
    }

    const [surveys, total, statusCounts] = await Promise.all([
      this.prisma.survey.findMany({
        where: whereClause,
        skip,
        take: limit,
        include: {
          sections: {
            orderBy: { order: 'asc' },
            include: {
              questions: {
                orderBy: { order: 'asc' },
              },
            },
          },
          responses: true,
          user: {
            select: {
              id: true,
              email: true,
              username: true,
              firstName: true,
              lastName: true,
            },
          },
          surveyInterests: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.survey.count({ where: whereClause }),

      this.prisma.survey.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: {
          status: true,
        },
      }),
    ]);

    const countMap = {
      draftCount: 0,
      publishedCount: 0,
      pausedCount: 0,
      completedCount: 0,
      pendingCount: 0,
      trashedCount: 0,
    };

    const statusKeyMap = {
      DRAFT: 'draftCount',
      PUBLISHED: 'publishedCount',
      PAUSED: 'pausedCount',
      COMPLETED: 'completedCount',
      PENDING: 'pendingCount',
      TRASH: 'trashedCount',
    };

    statusCounts.forEach((item) => {
      const key = statusKeyMap[item.status];
      if (key) {
        countMap[key] = item._count.status;
      }
    });

    return {
      data: surveys.map((s) => ({
        ...s,
        respondentCount: this.countUniqueRespondents(s.responses),
      })),
      total,
      page,
      lastPage: Math.ceil(total / limit),
      count: countMap,
    };
  }

  // 🔹 Get lightweight public metadata for link previews (Open Graph / Twitter Cards)
  async getPublicMetadata(slug: string) {
    if (!slug || !/^[A-Za-z0-9_-]{1,64}$/.test(slug)) {
      throw new NotFoundException(`Survey with slug ${slug} not found`);
    }

    const survey = await this.prisma.survey.findFirst({
      where: {
        slug,
        status: {
          in: [SurveyStatus.PUBLISHED, SurveyStatus.PAUSED, SurveyStatus.COMPLETED],
        },
      },
      select: {
        title: true,
        description: true,
      },
    });

    if (!survey) {
      throw new NotFoundException(`Survey with slug ${slug} not found`);
    }

    return survey;
  }

  // 🔹 Get one survey
  async findOne(slug: string, user?: any) {
    const survey = await this.prisma.survey.findFirst({
      where: { slug },
      include: {
        sections: {
          orderBy: { order: 'asc' },
          include: {
            questions: {
              orderBy: { order: 'asc' },
              include: {
                matrix: true,
              },
            },
          },
        },
        user: {
          select: { id: true, email: true },
        },
      },
    });

    if (!survey) {
      throw new NotFoundException(`Survey with slug ${slug} not found`);
    }

    const isPublicAccessible =
      !survey.requireAuth &&
      (survey.status === SurveyStatus.PUBLISHED ||
        survey.status === SurveyStatus.PAUSED ||
        survey.status === SurveyStatus.COMPLETED);

    if (!isPublicAccessible && !user) {
      throw new UnauthorizedException(
        'Authentication required to access this survey',
      );
    }

    const isExpired = Boolean(
      survey.endDate && new Date(survey.endDate).getTime() < Date.now(),
    );
    const isClosed =
      survey.status === SurveyStatus.PAUSED ||
      survey.status === SurveyStatus.COMPLETED;

    const currentUserId = user?.userId || user?.sub || user?.id;
    let hasSubmitted = false;
    if (currentUserId && survey.requireAuth && this.prisma.surveySubmission) {
      const existingSubmission = await this.prisma.surveySubmission.findUnique({
        where: {
          userId_surveyId: {
            userId: Number(currentUserId),
            surveyId: survey.id,
          },
        },
        select: { id: true },
      });
      hasSubmitted = Boolean(existingSubmission);
    }

    return {
      ...survey,
      user: user ? survey.user : undefined,
      isExpired,
      isClosed,
      hasSubmitted,
    };
  }
  // survey.service.ts

  async getSurveyCounts(user: any) {
    const currentUserId = user?.userId || user?.sub || user?.id;

    if (user?.role === 'Admin') {
      const [allStatusCounts, adminDraftCount, adminTrashCount] = await Promise.all([
        this.prisma.survey.groupBy({
          by: ['status'],
          where: {
            status: { in: [SurveyStatus.PUBLISHED, SurveyStatus.COMPLETED, SurveyStatus.PENDING, SurveyStatus.REJECTED] },
          },
          _count: { status: true },
        }),
        this.prisma.survey.count({
          where: { status: SurveyStatus.DRAFT, userId: currentUserId },
        }),
        this.prisma.survey.count({
          where: { status: SurveyStatus.TRASH, userId: currentUserId },
        }),
      ]);

      const countMap = {
        draftCount: adminDraftCount,
        publishedCount: 0,
        pausedCount: 0,
        completedCount: 0,
        pendingCount: 0,
        trashedCount: adminTrashCount,
      };

      const statusKeyMap = {
        PUBLISHED: 'publishedCount',
        COMPLETED: 'completedCount',
        PENDING: 'pendingCount',
      };

      allStatusCounts.forEach((item) => {
        const key = statusKeyMap[item.status];
        if (key) {
          countMap[key] = item._count.status;
        }
      });

      const rejectedCount = allStatusCounts.find((s) => s.status === SurveyStatus.REJECTED)?._count?.status || 0;
      const total = countMap.publishedCount + countMap.completedCount + countMap.pendingCount + rejectedCount + countMap.draftCount;

      return {
        total,
        ...countMap,
      };
    }

    const whereClause = {
      userId: currentUserId,
    };

    const statusCounts = await this.prisma.survey.groupBy({
      by: ['status'],
      where: whereClause,
      _count: {
        status: true,
      },
    });

    const countMap = {
      draftCount: 0,
      publishedCount: 0,
      pausedCount: 0,
      completedCount: 0,
      pendingCount: 0,
      trashedCount: 0,
    };

    const statusKeyMap = {
      DRAFT: 'draftCount',
      PUBLISHED: 'publishedCount',
      PAUSED: 'pausedCount',
      COMPLETED: 'completedCount',
      PENDING: 'pendingCount',
      TRASH: 'trashedCount',
    };

    statusCounts.forEach((item) => {
      const key = statusKeyMap[item.status];

      if (key) {
        countMap[key] = item._count.status;
      }
    });

    const total = Object.values(countMap).reduce(
      (acc, curr) => acc + curr,
      0,
    );

    return {
      total,
      ...countMap,
    };
  }


  async getDistinctOccupationAndStates() {
    const users = await this.prisma.user.findMany({
      where: {
        hasOnboarded: true,
        stateOfResidence: { not: null },
        occupation: { not: null },
      },
      select: {
        stateOfResidence: true,
        occupation: true,
      },
    });

    const stateSet = new Set<string>();
    const occupationSet = new Set<string>();

    for (const user of users) {
      const state = user.stateOfResidence?.toLowerCase().trim();
      const occupation = user.occupation?.toLowerCase().trim();

      if (state) stateSet.add(state);
      if (occupation) occupationSet.add(occupation);
    }

    return {
      states: Array.from(stateSet),
      occupations: Array.from(occupationSet),
    };
  }

  // 🔹 Get full survey details for dashboard
  async getSurveyDetails(slug: string) {
    const survey = await this.prisma.survey.findUnique({
      where: { slug },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            profilePhoto: true,
            email: true,
          },
        },
        surveyInterests: {
          select: { id: true, name: true },
        },
        sections: {
          orderBy: { order: 'asc' },
          include: {
            questions: {
              orderBy: { order: 'asc' },
              include: {
                matrix: true,
              },
            },
          },
        },
        responses: {
          include: {
            user: {
              select: { id: true, firstName: true, lastName: true, profilePhoto: true },
            },
          },
        },
      },
    });

    if (!survey) {
      throw new NotFoundException(`Survey with slug ${slug} not found`);
    }

    const totalQuestions = survey.sections.reduce(
      (acc, section) => acc + section.questions.length,
      0,
    );

    const respondentsMap = new Map<string, any>();
    let guestCounter = 0;
    survey.responses.forEach((resp) => {
      const key =
        resp.userId != null
          ? `user:${resp.userId}`
          : resp.guestSessionId
            ? `guest:${resp.guestSessionId}`
            : `anon:${resp.id}`;

      if (!respondentsMap.has(key)) {
        let name: string;
        if (resp.userId != null) {
          name =
            `${resp.user?.firstName || ''} ${resp.user?.lastName || ''}`.trim() ||
            'Anonymous';
        } else {
          guestCounter += 1;
          name = `Guest #${guestCounter}`;
        }

        respondentsMap.set(key, {
          userId: resp.userId,
          guestSessionId: resp.guestSessionId,
          isGuest: resp.userId == null,
          name,
          profilePhoto: resp.user?.profilePhoto,
          responseCount: 0,
          lastResponseDate: resp.updatedAt,
        });
      }
      const entry = respondentsMap.get(key);
      entry.responseCount++;
      if (resp.updatedAt > entry.lastResponseDate) {
        entry.lastResponseDate = resp.updatedAt;
      }
    });

    const respondents = Array.from(respondentsMap.values()).map((r, index) => ({
      sn: index + 1,
      name: r.name,
      isGuest: r.isGuest,
      progress: totalQuestions > 0 ? Math.min(100, Math.round((r.responseCount / totalQuestions) * 100)) : 0,
      profilePhoto: r.profilePhoto,
      lastActive: r.lastResponseDate,
    }));

    const otherSurveys = await this.prisma.survey.findMany({
      where: {
        userId: survey.userId,
        id: { not: survey.id },
      },
      take: 5,
      select: {
        id: true,
        title: true,
        slug: true,
        status: true,
        createdAt: true,
      },
    });

    const attachments = survey.responses
      .filter(r => r.uploadUrl)
      .map(r => ({
        id: r.id,
        url: r.uploadUrl,
        name: r?.uploadUrl?.split('/').pop(),
        uploadedBy:
          `${r?.user?.firstName || ''} ${r?.user?.lastName || ''}`.trim() ||
          'Guest Respondent',
        date: r.createdAt
      }));

    const activities: any = [];

    // Created activity
    activities.push({
      title: survey.createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      subtitle: `Created on ${survey.createdAt.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`,
      textcolor: 'primary',
      boldtext: false,
      line: true,
    });

    if (survey.status === 'PUBLISHED') {
      activities.push({
        title: survey.updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        subtitle: survey.isFree
          ? `Published on ${survey.updatedAt.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`
          : `Approved and published on ${survey.updatedAt.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`,
        textcolor: 'warning',
        boldtext: true,
        line: true,
      });
    }

    if (respondents.length > 0) {
      activities.push({
        title: 'Recent',
        subtitle: survey.isFree
          ? `${respondents.length} response${respondents.length === 1 ? '' : 's'} received`
          : `${respondents.length}/${survey.minResponse || 100} responses received`,
        textcolor: 'secondary',
        boldtext: true,
        line: false,
      });
    }

    return {
      ...survey,
      stats: {
        totalResponses: respondents.length,
        attachmentsCount: attachments.length,
        completionRate: respondents.length > 0 ? Math.round(respondents.reduce((acc, r) => acc + r.progress, 0) / respondents.length) : 0,
      },
      respondents,
      attachments,
      otherSurveys,
      activities,
    };
  }

  // async update(id: string, updateSurveyDto: UpdateSurveyDto, userId: number) {
  //   await this.validateAndProcessAudienceAndInterests(updateSurveyDto);
  //   const { sections, audienceOccupation, audienceState, surveyInterestIds, maxResponse, price, ...surveyData } = updateSurveyDto;
  //   try {
  //     const existingSurvey = await this.prisma.survey.findUnique({
  //       where: isNaN(Number(id)) ? { slug: id } : { id: Number(id) },
  //       include: { surveyInterests: true },
  //     });
  //     if (!existingSurvey) throw new NotFoundException('Survey not found');

  //     const updatedSurvey = await this.prisma.survey.update({
  //       where: { id: existingSurvey.id },
  //       data: {
  //         ...surveyData,
  //         ...(audienceOccupation !== undefined && {
  //           audienceOccupation: audienceOccupation ? JSON.stringify(audienceOccupation) : null,
  //         }),
  //         ...(audienceState !== undefined && {
  //           audienceState: audienceState ? JSON.stringify(audienceState) : null,
  //         }),
  //         ...(price !== undefined && {
  //           price: parseFloat(price as string),
  //         }),
  //       },
  //       include: {
  //         user: true,
  //         surveyInterests: true,
  //       }
  //     });

  //     if (surveyInterestIds) {
  //       const existingIds = existingSurvey.surveyInterests.map((i) => i.id);
  //       const toConnect = surveyInterestIds.filter((x) => !existingIds.includes(x)).map((id) => ({ id }));
  //       const toDisconnect = existingIds.filter((x) => !surveyInterestIds.includes(x)).map((id) => ({ id }));
  //       const reUpdatedSurvey = await this.prisma.survey.update({
  //         where: { id: existingSurvey.id },
  //         data: {
  //           surveyInterests: {
  //             connect: toConnect,
  //             disconnect: toDisconnect,
  //           },
  //         },
  //         include: {
  //           user: true,
  //           surveyInterests: true,
  //         }
  //       });
  //       Object.assign(updatedSurvey, reUpdatedSurvey);
  //     }
  //     if (updateSurveyDto.status === "PUBLISHED") {
  //       if (updatedSurvey?.user?.email) {
  //         sendEmail({
  //           to: updatedSurvey.user.email,
  //           subject: 'Survey Published',
  //           text: `Your survey "${updatedSurvey.title}" has been approved and published.`,
  //         }).catch((err) => console.error('❌ Email failed:', err));
  //       }

  //       let userIds: number[] = [];

  //       if (updatedSurvey.targetAudience === 'specific') {
  //         // Specific Audience: matches occupation and stateOfResidence
  //         let targetedStates: string[] = [];
  //         let targetedOccupations: string[] = [];

  //         try {
  //           if (updatedSurvey.audienceState) {
  //             const parsed = JSON.parse(updatedSurvey.audienceState);
  //             targetedStates = Array.isArray(parsed) ? parsed.map(s => s.toLowerCase().trim()) : [parsed.toLowerCase().trim()];
  //           }
  //         } catch {
  //           if (updatedSurvey.audienceState) {
  //             targetedStates = [updatedSurvey.audienceState.toLowerCase().trim()];
  //           }
  //         }

  //         try {
  //           if (updatedSurvey.audienceOccupation) {
  //             const parsed = JSON.parse(updatedSurvey.audienceOccupation);
  //             targetedOccupations = Array.isArray(parsed) ? parsed.map(o => o.toLowerCase().trim()) : [parsed.toLowerCase().trim()];
  //           }
  //         } catch {
  //           if (updatedSurvey.audienceOccupation) {
  //             targetedOccupations = [updatedSurvey.audienceOccupation.toLowerCase().trim()];
  //           }
  //         }

  //         const allUsers = await this.prisma.user.findMany({
  //           select: {
  //             id: true,
  //             stateOfResidence: true,
  //             occupation: true,
  //           }
  //         });

  //         userIds = allUsers.filter(u => {
  //           const userState = u.stateOfResidence?.toLowerCase().trim();
  //           const userOcc = u.occupation?.toLowerCase().trim();

  //           const stateMatches = targetedStates.length === 0 || (userState && targetedStates.includes(userState));
  //           const occMatches = targetedOccupations.length === 0 || (userOcc && targetedOccupations.includes(userOcc));

  //           return stateMatches && occMatches;
  //         }).map(u => u.id);

  //       } else {
  //         // General Audience: send/broadcast to all users
  //         const users = await this.prisma.user.findMany({
  //           select: { id: true }
  //         });
  //         userIds = users.map((u) => u.id);
  //       }

  //       if (userIds.length > 0) {
  //         this.notificationService.broadcast(userIds, {
  //           title: 'New Survey Available',
  //           message: `A new survey "${updatedSurvey.title}" was just published.`,
  //           type: 'survey',
  //         }).catch((err) => console.error('❌ Broadcast failed:', err));
  //       }
  //     };

  //     if (updateSurveyDto.status === "REJECTED") {
  //       // Get all admins
  //       const admins = await this.prisma.user.findMany({
  //         where: { role: "Admin" },
  //         select: { id: true, email: true },
  //       });

  //       // 📧 Notify survey owner
  //       if (updatedSurvey.user?.email) {
  //         sendEmail({
  //           to: updatedSurvey.user.email,
  //           subject: "Survey Rejected",
  //           text: `Your survey "${updatedSurvey.title}" has been rejected. Please review the survey and make the necessary changes before resubmitting.`,
  //         }).catch((err) =>
  //           console.error("❌ Survey rejection email to owner failed:", err),
  //         );
  //       }

  //       // 📧 Notify admins
  //       admins
  //         .filter((admin) => admin.email)
  //         .forEach((admin) => {
  //           sendEmail({
  //             to: admin.email!,
  //             subject: "Survey Rejection Notification",
  //             text: `The survey "${updatedSurvey.title}" (ID: ${updatedSurvey.id}) has been marked as REJECTED by ${updatedSurvey.user?.rejectedBy}`,
  //           }).catch((err) =>
  //             console.error(
  //               `❌ Survey rejection email to admin ${admin.email} failed:`,
  //               err,
  //             ),
  //           );
  //         });
  //     }

  //     if (updateSurveyDto.status === "PENDING") {
  //       const admins = await this.prisma.user.findMany({
  //         where: { role: 'Admin' },
  //         select: { id: true, email: true },
  //       });

  //       const adminIds = admins.map((a) => a.id);

  //       // 🔔 Send in-app notification
  //       if (adminIds.length) {
  //         this.notificationService.broadcast(adminIds, {
  //           title: 'Survey Pending Approval',
  //           message: `A survey "${updatedSurvey.title}" is awaiting approval.`,
  //           type: 'survey',
  //         }).catch((err) => console.error('❌ Admin broadcast failed:', err));
  //       }

  //       // 📧 Send email to admins (non-blocking)
  //       admins
  //         .filter((a) => a.email)
  //         .forEach((admin) => {
  //           sendEmail({
  //             to: admin.email!,
  //             subject: 'Survey Pending Approval',
  //             text: `A survey "${updatedSurvey.title}" has been submitted and is awaiting your approval.`,
  //           }).catch((err) => console.error(`❌ Admin email failed for ${admin.email}:`, err));
  //         });
  //     }
  //     return updatedSurvey;
  //   } catch (error) {
  //     console.error(`Failed to update survey with ID ${id}:`, error);
  //     if (error instanceof HttpException) throw error;
  //     throw new Error(`Could not update survey with ID ${id}: ${error?.message || error}`);
  //   }
  // }


  async update(
    id: string,
    updateSurveyDto: UpdateSurveyDto,
    sub?: number,
  ) {
    await this.validateAndProcessAudienceAndInterests(updateSurveyDto);

    const {
      sections,
      audienceOccupation,
      audienceState,
      surveyInterestIds,
      maxResponse,
      price,
      ...surveyData
    } = updateSurveyDto;

    try {
      const existingSurvey = await this.prisma.survey.findUnique({
        where: isNaN(Number(id)) ? { slug: id } : { id: Number(id) },
        include: {
          surveyInterests: true,
        },
      });

      if (!existingSurvey) {
        throw new NotFoundException('Survey not found');
      }

      // Free surveys skip admin review — automatically publish if PENDING is requested
      const requestedStatus =
        existingSurvey.isFree && updateSurveyDto.status === 'PENDING'
          ? SurveyStatus.PUBLISHED
          : updateSurveyDto.status;

      if (existingSurvey.isFree) {
        surveyData.status = requestedStatus;
        surveyData.isFree = true;
        if (typeof updateSurveyDto.requireAuth === 'boolean') {
          surveyData.requireAuth = updateSurveyDto.requireAuth;
        } else {
          delete surveyData.requireAuth;
        }
      } else if (updateSurveyDto.requireAuth === false) {
        surveyData.requireAuth = true;
      }

      // Sanitize & validate mail automation fields when provided
      if (updateSurveyDto.autoEmailReplyTo !== undefined) {
        const trimmedReplyTo = (updateSurveyDto.autoEmailReplyTo || '').trim();
        if (trimmedReplyTo && !isValidEmailAddress(trimmedReplyTo)) {
          throw new BadRequestException('Reply-To must be a valid email address.');
        }
        surveyData.autoEmailReplyTo = trimmedReplyTo || null;
      }

      if (updateSurveyDto.autoEmailCtaUrl !== undefined) {
        const trimmedCtaUrl = (updateSurveyDto.autoEmailCtaUrl || '').trim();
        if (trimmedCtaUrl && !isSafeHttpUrl(trimmedCtaUrl)) {
          throw new BadRequestException(
            'CTA URL must be a valid http:// or https:// link.',
          );
        }
        surveyData.autoEmailCtaUrl = trimmedCtaUrl || null;
      }

      if (updateSurveyDto.autoEmailCtaLabel !== undefined) {
        const trimmedLabel = (updateSurveyDto.autoEmailCtaLabel || '').trim();
        surveyData.autoEmailCtaLabel = trimmedLabel || null;
      }

      if (updateSurveyDto.autoEmailSubject !== undefined) {
        const trimmedSubject = (updateSurveyDto.autoEmailSubject || '').trim();
        surveyData.autoEmailSubject = trimmedSubject || null;
      }

      if (updateSurveyDto.autoEmailBody !== undefined) {
        const trimmedBody = (updateSurveyDto.autoEmailBody || '').trim();
        surveyData.autoEmailBody = trimmedBody || null;
      }

      if (updateSurveyDto.autoEmailQuestionId !== undefined) {
        if (
          updateSurveyDto.autoEmailQuestionId === null ||
          Number(updateSurveyDto.autoEmailQuestionId) <= 0
        ) {
          surveyData.autoEmailQuestionId = null;
        } else {
          const parsedQId = Number(updateSurveyDto.autoEmailQuestionId);
          if (!Number.isInteger(parsedQId)) {
            throw new BadRequestException('Invalid recipient email question ID.');
          }
          const matchedQuestion = await this.prisma.question.findFirst({
            where: {
              id: parsedQId,
              section: { surveyId: existingSurvey.id },
            },
            select: { id: true },
          });
          if (!matchedQuestion) {
            throw new BadRequestException(
              'Selected recipient email question does not belong to this survey.',
            );
          }
          surveyData.autoEmailQuestionId = matchedQuestion.id;
        }
      }

      if (updateSurveyDto.autoEmailNameQuestionId !== undefined) {
        if (
          updateSurveyDto.autoEmailNameQuestionId === null ||
          Number(updateSurveyDto.autoEmailNameQuestionId) <= 0
        ) {
          surveyData.autoEmailNameQuestionId = null;
        } else {
          const parsedNameQId = Number(updateSurveyDto.autoEmailNameQuestionId);
          if (!Number.isInteger(parsedNameQId)) {
            throw new BadRequestException('Invalid recipient name question ID.');
          }
          const matchedNameQuestion = await this.prisma.question.findFirst({
            where: {
              id: parsedNameQId,
              section: { surveyId: existingSurvey.id },
            },
            select: { id: true },
          });
          if (!matchedNameQuestion) {
            throw new BadRequestException(
              'Selected recipient name question does not belong to this survey.',
            );
          }
          surveyData.autoEmailNameQuestionId = matchedNameQuestion.id;
        }
      }

      if (updateSurveyDto.autoEmailCtaRules !== undefined) {
        const { config, error } = sanitizeAutoEmailCtaConfig(
          updateSurveyDto.autoEmailCtaRules,
        );
        if (error) {
          throw new BadRequestException(error);
        }
        if (config?.mode === 'conditional' && config.questionId) {
          const triggerQ = await this.prisma.question.findFirst({
            where: {
              id: config.questionId,
              section: { surveyId: existingSurvey.id },
            },
            select: { id: true, type: true },
          });
          if (!triggerQ) {
            throw new BadRequestException(
              'Selected CTA trigger question does not belong to this survey.',
            );
          }
          if (triggerQ.type !== 'SINGLE_CHOICE') {
            throw new BadRequestException(
              'CTA trigger question must be a Single Choice question.',
            );
          }
        }
        surveyData.autoEmailCtaRules = config ?? null;
      }

      const statusChanged =
        requestedStatus !== undefined &&
        existingSurvey.status !== requestedStatus;

      const isPublishing =
        requestedStatus === 'PUBLISHED' && statusChanged;

      const isRejecting =
        requestedStatus === 'REJECTED' && statusChanged;

      const isPending =
        requestedStatus === 'PENDING' && statusChanged;

      // Require the authenticated user's ID for approval/rejection.
      if ((isPublishing || isRejecting) && sub == null) {
        throw new BadRequestException(
          'The authenticated user ID is required to approve or reject a survey.',
        );
      }

      const updatedSurvey = await this.prisma.survey.update({
        where: { id: existingSurvey.id },
        data: {
          ...surveyData,

          ...(audienceOccupation !== undefined && {
            audienceOccupation: audienceOccupation
              ? JSON.stringify(audienceOccupation)
              : null,
          }),

          ...(audienceState !== undefined && {
            audienceState: audienceState
              ? JSON.stringify(audienceState)
              : null,
          }),

          ...(!existingSurvey.isFree &&
            price !== undefined && {
              price: parseFloat(price as string),
            }),

          // Record review decision metadata (paid surveys only).
          ...(!existingSurvey.isFree &&
            (isPublishing || isRejecting) && {
              reviewerId: sub!,
              reviewedAt: new Date(),
              ...(isPublishing && { rejectionReason: null }),
              ...(isRejecting && {
                rejectionHistory: [
                  ...((Array.isArray((existingSurvey as any).rejectionHistory)
                    ? ((existingSurvey as any).rejectionHistory as any[])
                    : [])),
                  {
                    id: randomUUID(),
                    reason:
                      surveyData.rejectionReason ||
                      'Survey rejected due to not meeting required standards!',
                    reviewerId: sub,
                    createdAt: new Date().toISOString(),
                  },
                ],
              }),
            }),
        },
        include: {
          user: true,
          reviewer: true,
          surveyInterests: true,
        },
      });

      // Update survey interests if provided.
      if (surveyInterestIds !== undefined) {
        const existingIds = existingSurvey.surveyInterests.map(
          (interest) => interest.id,
        );

        const toConnect = surveyInterestIds
          .filter((interestId) => !existingIds.includes(interestId))
          .map((interestId) => ({ id: interestId }));

        const toDisconnect = existingIds
          .filter((interestId) => !surveyInterestIds.includes(interestId))
          .map((interestId) => ({ id: interestId }));

        const reUpdatedSurvey = await this.prisma.survey.update({
          where: { id: existingSurvey.id },
          data: {
            surveyInterests: {
              connect: toConnect,
              disconnect: toDisconnect,
            },
          },
          include: {
            user: true,
            reviewer: true,
            surveyInterests: true,
          },
        });

        Object.assign(updatedSurvey, reUpdatedSurvey);
      }

      // ==========================================
      // PUBLISHED: Notify owner and target audience
      // ==========================================
      if (isPublishing) {
        const isResumingFromPause =
          existingSurvey.status === SurveyStatus.PAUSED;

        if (updatedSurvey.user?.email && !isResumingFromPause) {
          sendEmail({
            to: updatedSurvey.user.email,
            subject: 'Survey Published',
            text: updatedSurvey.isFree
              ? `Your free survey "${updatedSurvey.title}" is now published and ready to share via link.`
              : `Your survey "${updatedSurvey.title}" has been approved and published.`,
          }).catch((err) =>
            console.error('❌ Email failed:', err),
          );
        }

        // Free surveys are shared manually via link — do not route/broadcast to community members
        if (!updatedSurvey.isFree) {
        let userIds: number[] = [];

        if (updatedSurvey.targetAudience === 'specific') {
          let targetedStates: string[] = [];
          let targetedOccupations: string[] = [];

          try {
            if (updatedSurvey.audienceState) {
              const parsed = JSON.parse(updatedSurvey.audienceState);

              targetedStates = Array.isArray(parsed)
                ? parsed.map((state) =>
                  String(state).toLowerCase().trim(),
                )
                : [String(parsed).toLowerCase().trim()];
            }
          } catch {
            if (updatedSurvey.audienceState) {
              targetedStates = [
                updatedSurvey.audienceState.toLowerCase().trim(),
              ];
            }
          }

          try {
            if (updatedSurvey.audienceOccupation) {
              const parsed = JSON.parse(
                updatedSurvey.audienceOccupation,
              );

              targetedOccupations = Array.isArray(parsed)
                ? parsed.map((occupation) =>
                  String(occupation).toLowerCase().trim(),
                )
                : [String(parsed).toLowerCase().trim()];
            }
          } catch {
            if (updatedSurvey.audienceOccupation) {
              targetedOccupations = [
                updatedSurvey.audienceOccupation.toLowerCase().trim(),
              ];
            }
          }

          const allUsers = await this.prisma.user.findMany({
            select: {
              id: true,
              stateOfResidence: true,
              occupation: true,
            },
          });

          userIds = allUsers
            .filter((user) => {
              const userState = user.stateOfResidence
                ?.toLowerCase()
                .trim();

              const userOccupation = user.occupation
                ?.toLowerCase()
                .trim();

              const stateMatches =
                targetedStates.length === 0 ||
                (!!userState && targetedStates.includes(userState));

              const occupationMatches =
                targetedOccupations.length === 0 ||
                (!!userOccupation &&
                  targetedOccupations.includes(userOccupation));

              return stateMatches && occupationMatches;
            })
            .map((user) => user.id);
        } else {
          const users = await this.prisma.user.findMany({
            select: { id: true },
          });

          userIds = users.map((user) => user.id);
        }

        if (userIds.length > 0) {
          this.notificationService
            .broadcast(userIds, {
              title: 'New Survey Available',
              message: `A new survey "${updatedSurvey.title}" was just published.`,
              type: 'survey',
            })
            .catch((err) =>
              console.error('❌ Broadcast failed:', err),
            );
        }
        }
      }

      // ==========================================
      // REJECTED: Notify owner and admins
      // ==========================================
      if (isRejecting) {
        const rejectorName =
          [
            updatedSurvey.reviewer?.firstName,
            updatedSurvey.reviewer?.lastName,
          ]
            .filter(Boolean)
            .join(' ') ||
          updatedSurvey.reviewer?.username ||
          updatedSurvey.reviewer?.email ||
          'An administrator';

        const reason = updatedSurvey.rejectionReason
          ? `\n\nReason for rejection: ${updatedSurvey.rejectionReason}`
          : '';

        // Notify survey owner.
        if (updatedSurvey.user?.email) {
          sendEmail({
            to: updatedSurvey.user.email,
            subject: 'Survey Rejected',
            text: `Your survey "${updatedSurvey.title}" has been rejected by ${rejectorName}.${reason}\n\nPlease review the feedback and make the necessary changes before resubmitting.`,
          }).catch((err) =>
            console.error(
              '❌ Survey rejection email to owner failed:',
              err,
            ),
          );
        }

        // Notify administrators.
        const admins = await this.prisma.user.findMany({
          where: { role: 'Admin' },
          select: {
            id: true,
            email: true,
          },
        });

        admins
          .filter((admin) => admin.email)
          .forEach((admin) => {
            sendEmail({
              to: admin.email!,
              subject: 'Survey Rejection Notification',
              text: `The survey "${updatedSurvey.title}" (ID: ${updatedSurvey.id}) was rejected by ${rejectorName}.${reason}`,
            }).catch((err) =>
              console.error(
                `❌ Survey rejection email to admin ${admin.email} failed:`,
                err,
              ),
            );
          });
      }

      // ==========================================
      // PENDING: Notify administrators
      // ==========================================
      if (isPending) {
        const admins = await this.prisma.user.findMany({
          where: { role: 'Admin' },
          select: {
            id: true,
            email: true,
          },
        });

        const adminIds = admins.map((admin) => admin.id);

        if (adminIds.length > 0) {
          this.notificationService
            .broadcast(adminIds, {
              title: 'Survey Pending Approval',
              message: `A survey "${updatedSurvey.title}" is awaiting your approval.`,
              type: 'survey',
            })
            .catch((err) =>
              console.error('❌ Admin broadcast failed:', err),
            );
        }

        admins
          .filter((admin) => admin.email)
          .forEach((admin) => {
            sendEmail({
              to: admin.email!,
              subject: 'Survey Pending Approval',
              text: `A survey "${updatedSurvey.title}" has been submitted and is awaiting your approval.`,
            }).catch((err) =>
              console.error(
                `❌ Admin email failed for ${admin.email}:`,
                err,
              ),
            );
          });
      }

      return updatedSurvey;
    } catch (error) {
      console.error(
        `Failed to update survey with ID ${id}:`,
        error,
      );

      if (error instanceof HttpException) {
        throw error;
      }

      throw new Error(
        `Could not update survey with ID ${id}: ${error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }


  async updateWithQuestionOld(id: number, dto: UpdateSurveyDto) {
    await this.validateAndProcessAudienceAndInterests(dto);
    const { sections, surveyInterestIds, audienceOccupation, audienceState, maxResponse, price, ...surveyData } = dto;

    // 1️⃣ Ensure survey exists
    const existingSurvey = await this.prisma.survey.findUnique({
      where: { id },
      include: { surveyInterests: true },
    });

    if (!existingSurvey) {
      throw new NotFoundException('Survey not found');
    }

    // 2️⃣ Update simple survey fields first
    await this.prisma.survey.update({
      where: { id },
      data: {
        ...surveyData,
        audienceOccupation: audienceOccupation ? JSON.stringify(audienceOccupation) : null,
        audienceState: audienceState ? JSON.stringify(audienceState) : null,
        price: price !== undefined ? parseFloat(price as string) : undefined,
      },
    });

    // 3️⃣ Update survey interests (Many-to-Many)
    if (surveyInterestIds) {
      const existingIds = existingSurvey.surveyInterests.map((i) => i.id);

      const toConnect = surveyInterestIds
        .filter((x) => !existingIds.includes(x))
        .map((id) => ({ id }));

      const toDisconnect = existingIds
        .filter((x) => !surveyInterestIds.includes(x))
        .map((id) => ({ id }));

      await this.prisma.survey.update({
        where: { id },
        data: {
          surveyInterests: {
            connect: toConnect,
            disconnect: toDisconnect,
          },
        },
      });
    }

    // 4️⃣ Handle sections + questions
    if (sections?.length) {
      for (const section of sections) {
        let sectionId = section.id;

        if (!sectionId) {
          // CREATE new section
          const created = await this.prisma.section.create({
            data: {
              surveyId: id,
              title: section.title,
              description: section.description,
              order: section.order,
            },
          });

          sectionId = created.id;
        } else {
          // UPDATE existing section
          await this.prisma.section.update({
            where: { id: sectionId },
            data: {
              title: section.title,
              description: section.description,
              order: section.order,
            },
          });
        }

        // 🔹 Handle questions inside this section
        if (section.questions?.length) {
          for (const q of section.questions) {
            if (!q.id) {
              // CREATE question
              await this.prisma.question.create({
                data: {
                  sectionId,
                  text: q.text || '',
                  type: q.type || ('TEXT' as any),
                  options: q.options ?? [],
                  required: q.required ?? false,
                  scaleMin: q.scaleMin,
                  scaleMax: q.scaleMax,
                  allowTime: q.allowTime ?? false,
                  allowedRange: q.allowedRange ?? null,
                  timeFormat: q.timeFormat ?? '24_HOUR',
                  multipleChoiceOptionSelectionRule: q.multipleChoiceOptionSelectionRule ?? null,
                  multipleChoiceOptionSelectionCount: q.multipleChoiceOptionSelectionCount ?? null,
                  levels: q.levels ?? 5,
                  symbol: q.symbol ?? 'star',
                  statements: q.statements ?? [],
                  description: q.description ?? null,
                  maxFiles: q.maxFiles ?? 1,
                  maxSize: q.maxSize ?? 2048,
                  uploadedFiles: q.uploadedFiles ?? [],
                  order: q.order ?? 1,
                  branchCondition: q.branchCondition ?? null,
                },
              });
            } else {
              // UPDATE existing question
              await this.prisma.question.update({
                where: { id: q.id },
                data: {
                  text: q.text || '',
                  type: q.type || ('TEXT' as any),
                  options: q.options ?? [],
                  required: q.required ?? false,
                  scaleMin: q.scaleMin,
                  scaleMax: q.scaleMax,
                  allowTime: q.allowTime ?? false,
                  allowedRange: q.allowedRange ?? null,
                  timeFormat: q.timeFormat ?? '24_HOUR',
                  multipleChoiceOptionSelectionRule: q.multipleChoiceOptionSelectionRule ?? null,
                  multipleChoiceOptionSelectionCount: q.multipleChoiceOptionSelectionCount ?? null,
                  levels: q.levels ?? 5,
                  symbol: q.symbol ?? 'star',
                  statements: q.statements ?? [],
                  description: q.description ?? null,
                  maxFiles: q.maxFiles ?? 1,
                  maxSize: q.maxSize ?? 2048,
                  uploadedFiles: q.uploadedFiles ?? [],
                  order: q.order ?? 1,
                  branchCondition: q.branchCondition ?? null,
                },
              });
            }
          }
        }
      }
    }

    // 5️⃣ Return updated survey with nested objects
    return this.prisma.survey.findUnique({
      where: { id },
      include: {
        surveyInterests: true,
        sections: {
          include: { questions: true },
        },
      },
    });
  }

  async updateWithQuestion(id: number, dto: UpdateSurveyDto) {
    await this.validateAndProcessAudienceAndInterests(dto);
    const { sections, surveyInterestIds, audienceOccupation, audienceState, maxResponse, price, ...surveyData } = dto;

    // 1️⃣ Ensure survey exists
    const existingSurvey = await this.prisma.survey.findUnique({
      where: { id },
      include: { surveyInterests: true },
    });

    if (!existingSurvey) throw new NotFoundException('Survey not found');

    // 2️⃣ Update survey fields
    await this.prisma.survey.update({
      where: { id },
      data: {
        ...surveyData,
        audienceOccupation: audienceOccupation ? JSON.stringify(audienceOccupation) : null,
        audienceState: audienceState ? JSON.stringify(audienceState) : null,
        price: price !== undefined ? parseFloat(price as string) : undefined,
      },
    });

    // 3️⃣ Update survey interests (many-to-many)
    if (surveyInterestIds) {
      const existingIds = existingSurvey.surveyInterests.map((i) => i.id);

      const toConnect = surveyInterestIds
        .filter((x) => !existingIds.includes(x))
        .map((id) => ({ id }));

      const toDisconnect = existingIds
        .filter((x) => !surveyInterestIds.includes(x))
        .map((id) => ({ id }));

      await this.prisma.survey.update({
        where: { id },
        data: {
          surveyInterests: {
            connect: toConnect,
            disconnect: toDisconnect,
          },
        },
      });
    }

    // 4️⃣ Handle sections + questions
    if (sections?.length) {
      for (const section of sections) {
        let sectionId = section.id;

        // CREATE or UPDATE section
        if (!sectionId) {
          const createdSection = await this.prisma.section.create({
            data: {
              surveyId: id,
              title: section.title,
              description: section.description,
              order: section.order,
            },
          });
          sectionId = createdSection.id;
        } else {
          await this.prisma.section.update({
            where: { id: sectionId },
            data: {
              title: section.title,
              description: section.description,
              order: section.order,
            },
          });
        }

        // CREATE or UPDATE questions
        if (section.questions?.length) {
          for (const q of section.questions) {
            const questionData = {
              sectionId,
              text: q.text || '',
              type: q.type || ('TEXT' as any),
              options: q.options ?? [],
              required: q.required ?? false,
              scaleMin: q.scaleMin,
              scaleMax: q.scaleMax,
              multipleChoiceOptionSelectionRule: q.multipleChoiceOptionSelectionRule ?? null,
              multipleChoiceOptionSelectionCount: q.multipleChoiceOptionSelectionCount ?? null,
            };

            if (q.id && q.id < 2147483647) {
              // ✅ Update existing question
              await this.prisma.question.update({
                where: { id: q.id },
                data: questionData,
              });
            } else {
              // ✅ Create new question, let Prisma generate id
              await this.prisma.question.create({
                data: questionData,
              });
            }
          }
        }
      }
    }

    // 5️⃣ Return updated survey
    return this.prisma.survey.findUnique({
      where: { id },
      include: {
        surveyInterests: true,
        sections: {
          orderBy: { order: 'asc' },
          include: {
            questions: {
              orderBy: { order: 'asc' },
            },
          },
        },
      },
    });
  }

  async updateSection(
    surveyId: number,
    sections: { id: number; order: number }[],
  ) {
    await Promise.all(
      sections.map((s) =>
        this.prisma.section.update({
          where: { id: s.id },
          data: { order: s.order },
        }),
      ),
    );

    return this.prisma.survey.findUnique({
      where: { id: surveyId },
      include: {
        sections: {
          orderBy: { order: 'asc' },
          include: {
            questions: {
              orderBy: { order: 'asc' },
            },
          },
        },
      },
    });
  }

  async softDelete(id: number) {
    const survey = await this.prisma.survey.findUnique({ where: { id } });
    if (!survey) {
      throw new NotFoundException(`Survey with ID ${id} not found`);
    }

    if (survey.status === SurveyStatus.PUBLISHED) {
      throw new BadRequestException(
        "Published surveys cannot be moved to trash",
      );
    }

    if (survey.status === SurveyStatus.PENDING) {
      throw new BadRequestException(
        "Surveys pending review cannot be moved to trash",
      );
    }

    if (survey.status === SurveyStatus.TRASH) {
      // Restore survey to its original status before trashing (or DRAFT if none recorded)
      const restoredStatus = survey.previousStatus || SurveyStatus.DRAFT;
      return this.prisma.survey.update({
        where: { id },
        data: {
          status: restoredStatus,
          previousStatus: null,
          updatedAt: new Date(),
        },
      });
    } else {
      // Move to trash and record the current status in previousStatus
      return this.prisma.survey.update({
        where: { id },
        data: {
          status: SurveyStatus.TRASH,
          previousStatus: survey.status,
          updatedAt: new Date(),
        },
      });
    }
  }

  async bulkSoftDelete(ids: number[]) {
    if (!ids || ids.length === 0) {
      return { success: true, count: 0 };
    }

    const surveys = await this.prisma.survey.findMany({
      where: { id: { in: ids } },
      select: { id: true, status: true, previousStatus: true },
    });

    const toTrash = surveys.filter(
      (s) =>
        s.status !== SurveyStatus.PUBLISHED &&
        s.status !== SurveyStatus.PENDING &&
        s.status !== SurveyStatus.TRASH,
    );

    const toRestore = surveys.filter((s) => s.status === SurveyStatus.TRASH);

    return this.prisma.$transaction(async (tx) => {
      // 1. Move to trash and record their current status
      for (const item of toTrash) {
        await tx.survey.update({
          where: { id: item.id },
          data: {
            status: SurveyStatus.TRASH,
            previousStatus: item.status,
            updatedAt: new Date(),
          },
        });
      }

      // 2. Restore to their previous status (or DRAFT if none recorded)
      for (const item of toRestore) {
        const restoredStatus = item.previousStatus || SurveyStatus.DRAFT;
        await tx.survey.update({
          where: { id: item.id },
          data: {
            status: restoredStatus,
            previousStatus: null,
            updatedAt: new Date(),
          },
        });
      }

      const lockedCount = surveys.filter(
        (s) =>
          s.status === SurveyStatus.PUBLISHED ||
          s.status === SurveyStatus.PENDING,
      ).length;

      return {
        success: true,
        trashedCount: toTrash.length,
        restoredCount: toRestore.length,
        ignoredLockedCount: lockedCount,
      };
    });
  }

  async remove(id: number) {
    const survey = await this.prisma.survey.findUnique({ where: { id } });
    if (!survey) {
      throw new NotFoundException(`Survey with ID ${id} not found`);
    }

    return this.prisma.$transaction(async (tx) => {
      // 1. Delete responses belonging to this survey
      await tx.response.deleteMany({ where: { surveyId: id } });

      // 2. Find sections
      const sections = await tx.section.findMany({
        where: { surveyId: id },
        select: { id: true },
      });
      const sectionIds = sections.map((s) => s.id);

      if (sectionIds.length > 0) {
        // 3. Find questions and matrix fields
        const questions = await tx.question.findMany({
          where: { sectionId: { in: sectionIds } },
          select: { id: true, matrixId: true },
        });

        const matrixIds = questions
          .map((q) => q.matrixId)
          .filter((m) => m !== null && m !== undefined);

        // 4. Delete questions first (child of section, parent of matrixId)
        await tx.question.deleteMany({
          where: { sectionId: { in: sectionIds } },
        });

        // 5. Delete matrix fields
        if (matrixIds.length > 0) {
          await tx.matrixField.deleteMany({
            where: { id: { in: matrixIds } },
          });
        }

        // 6. Delete sections (child of survey)
        await tx.section.deleteMany({
          where: { surveyId: id },
        });
      }

      // 7. Delete reward logs
      await tx.surveyRewardLog.deleteMany({
        where: { surveyId: id },
      });

      // 8. Finally delete survey
      return tx.survey.delete({ where: { id } });
    });
  }

  async bulkRemove(ids: number[]) {
    if (!ids || ids.length === 0) {
      return { success: true, count: 0 };
    }

    return this.prisma.$transaction(async (tx) => {
      // 1. Delete all responses for these surveys
      await tx.response.deleteMany({
        where: { surveyId: { in: ids } },
      });

      // 2. Find all sections for these surveys
      const sections = await tx.section.findMany({
        where: { surveyId: { in: ids } },
        select: { id: true },
      });
      const sectionIds = sections.map((s) => s.id);

      if (sectionIds.length > 0) {
        // 3. Find questions and their matrix fields
        const questions = await tx.question.findMany({
          where: { sectionId: { in: sectionIds } },
          select: { id: true, matrixId: true },
        });

        const matrixIds = questions
          .map((q) => q.matrixId)
          .filter((m) => m !== null && m !== undefined);

        // 4. Delete questions first (references sections)
        await tx.question.deleteMany({
          where: { sectionId: { in: sectionIds } },
        });

        // 5. Delete matrix fields
        if (matrixIds.length > 0) {
          await tx.matrixField.deleteMany({
            where: { id: { in: matrixIds } },
          });
        }

        // 6. Delete sections (references surveys)
        await tx.section.deleteMany({
          where: { id: { in: sectionIds } },
        });
      }

      // 7. Delete reward logs
      await tx.surveyRewardLog.deleteMany({
        where: { surveyId: { in: ids } },
      });

      // 8. Delete surveys
      const result = await tx.survey.deleteMany({
        where: { id: { in: ids } },
      });

      return { success: true, count: result.count };
    });
  }

  async publishSurvey(id: number, userId: number) {
    return this.prisma.$transaction(async (tx) => {
      const survey = await tx.survey.findUnique({
        where: { id },
      });

      if (!survey || survey.userId !== userId) {
        throw new HttpException('Survey not found', HttpStatus.NOT_FOUND);
      }

      if (survey.isFree) {
        return tx.survey.update({
          where: { id },
          data: { status: 'PUBLISHED' },
        });
      }

      const wallet = await tx.wallet.findUnique({
        where: { userId },
      });

      if (!wallet || wallet.points < 20) {
        throw new HttpException(
          'Insufficient points to publish survey',
          HttpStatus.BAD_REQUEST,
        );
      }

      await tx.wallet.update({
        where: { id: wallet.id },
        data: { points: { decrement: 20 } },
      });

      await tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          type: 'points_spend',
          points: 20,
          description: 'Survey published',
        },
      });

      return tx.survey.update({
        where: { id },
        data: { status: 'PUBLISHED' },
      });
    });
  }

  async sendTestAutoEmail(
    idOrSlug: string,
    userId: number,
    userRole: string | undefined,
    dto: TestAutoEmailDto,
  ) {
    const survey = await this.prisma.survey.findUnique({
      where: isNaN(Number(idOrSlug))
        ? { slug: idOrSlug }
        : { id: Number(idOrSlug) },
      select: {
        id: true,
        userId: true,
        title: true,
        autoEmailSubject: true,
        autoEmailBody: true,
        autoEmailCtaLabel: true,
        autoEmailCtaUrl: true,
        autoEmailCtaRules: true,
        autoEmailReplyTo: true,
        user: {
          select: {
            email: true,
            firstName: true,
            username: true,
          },
        },
      },
    });

    if (!survey) {
      throw new NotFoundException('Survey not found');
    }

    const isAdmin = String(userRole || '').toLowerCase() === 'admin';
    if (!isAdmin && survey.userId !== userId) {
      throw new ForbiddenException(
        'Only the survey owner or an admin can send a test confirmation email.',
      );
    }

    const caller = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, firstName: true, username: true },
    });

    const recipientEmail = caller?.email || survey.user?.email;
    if (!isValidEmailAddress(recipientEmail)) {
      throw new BadRequestException(
        'No valid account email found to receive the test email.',
      );
    }

    const replyTo =
      dto.autoEmailReplyTo !== undefined
        ? dto.autoEmailReplyTo.trim()
        : survey.autoEmailReplyTo;
    if (replyTo && !isValidEmailAddress(replyTo)) {
      throw new BadRequestException('Reply-To must be a valid email address.');
    }

    const ctaUrl =
      dto.autoEmailCtaUrl !== undefined
        ? dto.autoEmailCtaUrl.trim()
        : survey.autoEmailCtaUrl;
    if (ctaUrl && !isSafeHttpUrl(ctaUrl)) {
      throw new BadRequestException(
        'CTA URL must be a valid http:// or https:// link.',
      );
    }

    const ctaLabel =
      dto.autoEmailCtaLabel !== undefined
        ? dto.autoEmailCtaLabel
        : survey.autoEmailCtaLabel;

    const rawCtaRules =
      dto.autoEmailCtaRules !== undefined
        ? dto.autoEmailCtaRules
        : survey.autoEmailCtaRules;
    const { config: ctaConfig, error: ctaRulesError } =
      sanitizeAutoEmailCtaConfig(rawCtaRules);
    if (ctaRulesError) {
      throw new BadRequestException(ctaRulesError);
    }

    let resolvedCtaOverride: { label: string; url: string } | undefined;
    let resolvedBodyOverride: string | undefined;
    let previewNoteText: string | undefined;

    if (ctaConfig?.mode === 'conditional') {
      const configuredRules = (ctaConfig.rules || []).filter(
        (r) =>
          r.optionText &&
          ((r.label && isSafeHttpUrl(r.url)) || Boolean((r.body || '').trim())),
      );
      const selectedPreviewOption =
        (dto.previewCtaOption || '').trim() || configuredRules[0]?.optionText;

      const { cta, bodyOverride, matchedOption } = resolveSurveyAutoEmailCta({
        ctaRules: ctaConfig as AutoEmailCtaConfig,
        selectedOptions: selectedPreviewOption ? [selectedPreviewOption] : [],
        fallbackLabel: ctaLabel,
        fallbackUrl: ctaUrl,
      });

      resolvedCtaOverride = cta;
      resolvedBodyOverride = bodyOverride;
      previewNoteText = matchedOption
        ? `This is a preview of your automated confirmation email for respondents who select "${matchedOption}".`
        : cta
          ? 'This is a preview of your automated confirmation email showing the fallback button.'
          : 'This is a preview of your automated confirmation email. No conditional rule or fallback button matched for this preview.';
    }

    const baseBody =
      dto.autoEmailBody !== undefined
        ? dto.autoEmailBody
        : survey.autoEmailBody;

    const payload = buildSurveyAutoEmail({
      surveyTitle: survey.title || 'Survey',
      respondentName:
        caller?.firstName ||
        caller?.username ||
        survey.user?.firstName ||
        survey.user?.username ||
        'Respondent',
      subject:
        dto.autoEmailSubject !== undefined
          ? dto.autoEmailSubject
          : survey.autoEmailSubject,
      body: resolvedBodyOverride ?? baseBody,
      ctaLabel: ctaConfig?.mode === 'conditional' ? undefined : ctaLabel,
      ctaUrl: ctaConfig?.mode === 'conditional' ? undefined : ctaUrl,
      ctaOverride: resolvedCtaOverride,
      replyTo,
      creatorEmail: survey.user?.email,
      isTest: true,
      previewNoteText,
    });

    await sendEmail({
      to: recipientEmail,
      subject: payload.subject,
      greeting: payload.greeting,
      text: payload.text,
      cta: payload.cta,
      note: payload.note,
      replyTo: payload.replyTo,
      footerNote: payload.footerNote,
    });

    return {
      status: 'success',
      message: `Test email sent to ${recipientEmail}.`,
      sentTo: recipientEmail,
    };
  }
}
