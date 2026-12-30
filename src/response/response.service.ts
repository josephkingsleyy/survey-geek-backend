import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { SurveyStatus } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateResponseDto } from './dto/create-response.dto';
import { UpdateResponseDto } from './dto/update-response.dto';
import { NotificationService } from 'src/notification/notification.service';
import { SurveyPointService } from 'src/survey/survey-point.service';
import { Limit } from 'src/common/utils/app';
import {
  buildSafeExportFilename,
  ExportFormat,
  generateCsvBuffer,
  generateXlsxBuffer,
} from './response-export.util';
import { sendEmail } from 'src/common/utils/mail-service';
import {
  AutoEmailCtaConfig,
  buildSurveyAutoEmail,
  extractEmailFromResponseAnswer,
  extractSelectedOptionLabels,
  extractTextFromResponseAnswer,
  isLikelyRespondentNameQuestion,
  isValidEmailAddress,
  resolveSurveyAutoEmailCta,
  sanitizeAutoEmailCtaConfig,
} from 'src/common/utils/survey-auto-email.util';

@Injectable()
export class ResponseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationService: NotificationService,
    private readonly surveyPointService: SurveyPointService,
  ) { }

  private resolveGuestSessionId(
    dtoGuestId?: string,
    headerGuestId?: string,
  ): string | null {
    const raw = (dtoGuestId || headerGuestId || '').trim();
    if (!raw || raw.length > 128 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
      return null;
    }
    return raw;
  }

  private async ensureNotAlreadySubmitted(
    surveyId: number,
    userId: number,
    survey: { requireAuth?: boolean },
  ) {
    if (!survey.requireAuth || !this.prisma.surveySubmission) return;

    const existingSubmission = await this.prisma.surveySubmission.findUnique({
      where: {
        userId_surveyId: { userId, surveyId },
      },
      select: { id: true },
    });

    if (existingSubmission) {
      throw new ConflictException(
        'You have already submitted a response to this survey',
      );
    }
  }

  async create(
    dto: CreateResponseDto,
    userId?: number | null,
    headerGuestSessionId?: string,
  ) {
    try {
      const normalizeJson = (value: any) =>
        value !== undefined && value !== null
          ? JSON.parse(JSON.stringify(value))
          : null;

      if (!dto.surveyId && !dto.slug) {
        throw new BadRequestException('Either surveyId or slug must be provided');
      }

      const survey = await this.prisma.survey.findFirst({
        where: dto.surveyId ? { id: dto.surveyId } : { slug: dto.slug },
        include: {
          sections: {
            include: {
              questions: {
                select: { id: true, required: true },
              },
            },
          },
        },
      });

      if (!survey) {
        throw new NotFoundException('Survey not found');
      }

      const isAuthenticated = userId != null;

      if (
        survey.status === SurveyStatus.PAUSED ||
        survey.status === SurveyStatus.COMPLETED
      ) {
        throw new BadRequestException(
          'This survey is no longer accepting responses',
        );
      }

      if (!isAuthenticated) {
        if (survey.requireAuth || survey.status !== SurveyStatus.PUBLISHED) {
          throw new UnauthorizedException(
            'Authentication required to respond to this survey',
          );
        }
      }

      if (survey.endDate && new Date(survey.endDate).getTime() < Date.now()) {
        throw new BadRequestException(
          'This survey is no longer accepting responses',
        );
      }

      if (isAuthenticated) {
        await this.ensureNotAlreadySubmitted(survey.id, userId!, survey);
      }

      const requestedGuestSessionId = this.resolveGuestSessionId(
        dto.guestSessionId,
        headerGuestSessionId,
      );
      const useSessionKey =
        !isAuthenticated ||
        (survey.isFree &&
          !survey.requireAuth &&
          Boolean(requestedGuestSessionId));
      const guestSessionId = useSessionKey ? requestedGuestSessionId : null;

      if (useSessionKey && !guestSessionId) {
        throw new BadRequestException(
          'A valid guestSessionId is required for anonymous responses',
        );
      }

      const updateFields = {
        answerText: dto.answerText ?? undefined,
        answerOption: dto.answerOption
          ? normalizeJson(dto.answerOption)
          : undefined,
        answerOptions: dto.answerOptions
          ? normalizeJson(dto.answerOptions)
          : undefined,
        rating: dto.rating ?? undefined,
        uploadUrl: dto.uploadUrl ?? undefined,
        matrixAnswer:
          dto.matrixAnswer !== undefined && dto.matrixAnswer !== null
            ? normalizeJson(dto.matrixAnswer)
            : undefined,
      };

      const createBase = {
        answerText: dto.answerText,
        answerOption: normalizeJson(dto.answerOption) ?? [],
        answerOptions: normalizeJson(dto.answerOptions) ?? [],
        rating: dto.rating,
        uploadUrl: dto.uploadUrl,
        matrixAnswer: normalizeJson(dto.matrixAnswer),
        survey: { connect: { id: survey.id } },
        question: { connect: { id: dto.questionId } },
      };

      const response = !useSessionKey
        ? await this.prisma.response.upsert({
            where: {
              userId_questionId: {
                userId: userId!,
                questionId: dto.questionId,
              },
            },
            update: updateFields,
            create: {
              ...createBase,
              user: { connect: { id: userId! } },
            },
          })
        : await this.prisma.response.upsert({
            where: {
              guestSessionId_questionId: {
                guestSessionId: guestSessionId!,
                questionId: dto.questionId,
              },
            },
            update: updateFields,
            create: {
              ...createBase,
              guestSessionId: guestSessionId!,
            },
          });

      const isNew =
        response.createdAt.getTime() === response.updatedAt.getTime();

      if (isNew) {
        // Fire notification asynchronously without blocking response submission API latency
        Promise.resolve(
          this.notificationService.create({
            userId: survey.userId,
            title: 'New Response Received',
            message: `A new response has been submitted for your survey "${survey.title}".`,
            type: 'response',
          }),
        ).catch(() => {});
      }

      // Check survey completion; free surveys never award incentives
      let rewardInfo: any = null;
      let isCompleted = false;

      const allQuestions = survey.sections.flatMap((s) => s.questions);
      const requiredQuestions = allQuestions.filter((q) => q.required);

      const respondentResponses = await this.prisma.response.findMany({
        where: !useSessionKey
          ? { userId: userId!, surveyId: survey.id }
          : { guestSessionId: guestSessionId!, surveyId: survey.id },
        select: { questionId: true },
      });

      const answeredQuestionIds = new Set(
        respondentResponses.map((r) => r.questionId),
      );

      if (requiredQuestions.length > 0) {
        isCompleted = requiredQuestions.every((q) =>
          answeredQuestionIds.has(q.id),
        );
      } else if (allQuestions.length > 0) {
        isCompleted = allQuestions.every((q) => answeredQuestionIds.has(q.id));
      } else {
        isCompleted = true;
      }

      if (!survey.isFree && isAuthenticated && (survey.calculatedPoints ?? 0) > 0) {
        const existingReward = await this.prisma.surveyRewardLog.findUnique({
          where: {
            userId_surveyId: {
              userId: userId!,
              surveyId: survey.id,
            },
          },
        });

        if (existingReward) {
          isCompleted = true;
          rewardInfo = {
            awarded: false,
            pointsAwarded: 0,
            message:
              'Points have already been awarded to this respondent for this survey.',
          };
        } else if (isCompleted) {
          rewardInfo = await this.surveyPointService.awardPointsOnCompletion(
            userId!,
            survey.id,
          );
        }
      }

      return {
        message: isNew
          ? 'Response submitted successfully.'
          : 'Response updated successfully.',
        data: response,
        surveyCompleted: isCompleted,
        reward: rewardInfo,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      console.error('❌ Failed to submit response:', error);
      throw new InternalServerErrorException(
        'Unable to save your response right now. Please try again.',
      );
    }
  }

  async findAll(page = 1, limit = Limit) {
    try {
      const skip = (page - 1) * limit;

      const [responses, total] = await Promise.all([
        this.prisma.response.findMany({
          skip,
          take: limit,
          include: { user: true, question: true },
          orderBy: { createdAt: 'desc' },
        }),
        this.prisma.response.count(),
      ]);

      return {
        data: responses,
        total,
        page,
        lastPage: Math.ceil(total / limit),
      };
    } catch (error) {
      throw new Error(`Failed to retrieve responses: ${error.message}`);
    }
  }
  async findAllMyResponses(userId: number, page = 1, limit = Limit) {
    try {
      const skip = (page - 1) * limit;

      const [responses, total] = await Promise.all([
        this.prisma.response.findMany({
          where: { userId },
          skip,
          take: limit,
          include: { user: true, question: true },
          orderBy: { createdAt: 'desc' },
        }),
        this.prisma.response.count(),
      ]);

      return {
        data: responses,
        total,
        page,
        lastPage: Math.ceil(total / limit),
      };
    } catch (error) {
      throw new Error(`Failed to retrieve responses: ${error.message}`);
    }
  }

  async findByQuestion(questionId: number) {
    return this.prisma.response.findMany({
      where: { questionId },
      include: { user: true },
    });
  }

  async findBySurvey(surveyId: number) {
    return this.prisma.response.findMany({
      where: {
        question: {
          section: {
            surveyId: surveyId,
          },
        },
      },
      include: {
        user: true,
        question: {
          include: {
            section: true,
          },
        },
      },
    });
  }

  async findMySurvey(
    surveyId: number,
    userId?: number | null,
    headerGuestSessionId?: string,
  ) {
    try {
      const isAuthenticated = userId != null;
      let guestSessionId: string | null = null;

      if (!isAuthenticated) {
        const survey = await this.prisma.survey.findUnique({
          where: { id: surveyId },
          select: { id: true, requireAuth: true },
        });
        if (!survey) {
          throw new NotFoundException('Survey not found');
        }
        if (survey.requireAuth) {
          throw new UnauthorizedException('Authentication required');
        }

        guestSessionId = this.resolveGuestSessionId(
          undefined,
          headerGuestSessionId,
        );
        if (!guestSessionId) {
          return {
            status: 'success',
            message: `No guest responses found for survey ${surveyId}.`,
            data: [],
          };
        }
      }

      const responses = await this.prisma.response.findMany({
        where: {
          surveyId,
          ...(isAuthenticated ? { userId: userId! } : { guestSessionId: guestSessionId! }),
        },
        include: {
          question: {
            include: {
              section: true,
            },
          },
        },
      });

      const message = isAuthenticated
        ? `Responses for survey ${surveyId} submitted by user ${userId} fetched successfully.`
        : `Guest responses for survey ${surveyId} fetched successfully.`;

      return {
        status: 'success',
        message,
        data: responses,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      console.error('❌ Failed to fetch responses:', error);
      throw new InternalServerErrorException(
        'Unable to load responses right now. Please try again.',
      );
    }
  }

  async findOne(id: number) {
    const response = await this.prisma.response.findUnique({
      where: { id },
      include: { user: true, question: true },
    });

    if (!response) {
      throw new NotFoundException(`Response with ID ${id} not found`);
    }

    return response;
  }

  private async verifyResponseOwnership(
    id: number,
    userId?: number | null,
    guestSessionId?: string | null,
  ) {
    const existing = await this.prisma.response.findUnique({
      where: { id },
      include: {
        survey: {
          select: { requireAuth: true, isFree: true },
        },
      },
    });

    if (!existing) {
      throw new NotFoundException(`Response with ID ${id} not found`);
    }

    if (existing.userId != null) {
      if (userId == null) {
        throw new UnauthorizedException('Authentication required');
      }
      if (existing.userId !== userId) {
        throw new ForbiddenException('You cannot modify another user’s response');
      }
      await this.ensureNotAlreadySubmitted(
        existing.surveyId,
        userId,
        existing.survey ?? {},
      );
      return existing;
    }

    if (existing.survey?.requireAuth) {
      throw new UnauthorizedException('Authentication required');
    }

    if (!guestSessionId || existing.guestSessionId !== guestSessionId) {
      throw new ForbiddenException('Invalid guest session for this response');
    }

    return existing;
  }

  async update(
    id: number,
    dto: UpdateResponseDto,
    userId?: number | null,
    headerGuestSessionId?: string,
  ) {
    try {
      const guestSessionId = this.resolveGuestSessionId(
        dto.guestSessionId,
        headerGuestSessionId,
      );
      await this.verifyResponseOwnership(id, userId, guestSessionId);

      const updated = await this.prisma.response.update({
        where: { id },
        data: {
          answerText: dto.answerText ?? undefined,
          rating: dto.rating ?? undefined,
          uploadUrl: dto.uploadUrl ?? undefined,

          // Ensure valid JSON for Prisma JSON fields
          answerOption: dto.answerOption
            ? JSON.parse(JSON.stringify(dto.answerOption))
            : undefined,

          answerOptions: dto.answerOptions
            ? JSON.parse(JSON.stringify(dto.answerOptions))
            : undefined,
          matrixAnswer: dto.matrixAnswer
            ? JSON.parse(JSON.stringify(dto.matrixAnswer))
            : undefined,
        },
      });

      return {
        message: 'Response updated successfully.',
        data: updated,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      console.error('❌ Failed to update response:', error);
      throw new InternalServerErrorException(
        'Unable to update your response right now. Please try again.',
      );
    }
  }

  async remove(
    id: number,
    userId?: number | null,
    headerGuestSessionId?: string,
  ) {
    try {
      const guestSessionId = this.resolveGuestSessionId(
        undefined,
        headerGuestSessionId,
      );
      await this.verifyResponseOwnership(id, userId, guestSessionId);
      return await this.prisma.response.delete({ where: { id } });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      console.error('❌ Failed to delete response:', error);
      throw new InternalServerErrorException(
        'Unable to delete response right now. Please try again.',
      );
    }
  }

  private async triggerAutomatedSubmissionEmail(
    survey: {
      id: number;
      title: string | null;
      autoEmailEnabled?: boolean;
      autoEmailQuestionId?: number | null;
      autoEmailNameQuestionId?: number | null;
      autoEmailSubject?: string | null;
      autoEmailBody?: string | null;
      autoEmailCtaLabel?: string | null;
      autoEmailCtaUrl?: string | null;
      autoEmailCtaRules?: unknown;
      autoEmailReplyTo?: string | null;
      user?: { email?: string | null } | null;
    },
    userId?: number,
    guestSessionId?: string | null,
  ): Promise<void> {
    if (!survey.autoEmailEnabled) return;

    try {
      let recipientEmail: string | null = null;
      let respondentName: string | null = null;
      const respondentScope = guestSessionId
        ? { guestSessionId }
        : userId
          ? { userId }
          : { id: -1 };

      // 1. Smart detection: prefer the mapped Short Text question's answer if configured
      if (survey.autoEmailQuestionId) {
        const mappedResponse = await this.prisma.response.findFirst({
          where: {
            surveyId: survey.id,
            questionId: survey.autoEmailQuestionId,
            ...respondentScope,
          },
          select: { answerText: true },
        });

        const extracted = extractEmailFromResponseAnswer(
          mappedResponse?.answerText,
        );
        if (extracted) {
          recipientEmail = extracted;
        }
      }

      // 1b. Smart name detection: prefer the mapped Short Text name question if configured
      if (survey.autoEmailNameQuestionId) {
        const mappedNameResponse = await this.prisma.response.findFirst({
          where: {
            surveyId: survey.id,
            questionId: survey.autoEmailNameQuestionId,
            ...respondentScope,
          },
          select: { answerText: true },
        });
        const extractedName = extractTextFromResponseAnswer(
          mappedNameResponse?.answerText,
        );
        if (extractedName) {
          respondentName = extractedName;
        }
      }

      // 2. Fallback to the signed-in user's account email & name
      if (userId && this.prisma.user?.findUnique) {
        const respondentUser = await this.prisma.user.findUnique({
          where: { id: userId },
          select: { email: true, firstName: true, username: true },
        });
        if (!respondentName) {
          respondentName =
            respondentUser?.firstName || respondentUser?.username || null;
        }
        if (!recipientEmail && isValidEmailAddress(respondentUser?.email)) {
          recipientEmail = respondentUser.email.trim();
        }
      }

      // 2b. Smart fallback: if no name question was explicitly mapped and respondentName is still empty,
      // look for a Short Text question asking for the respondent's name (e.g. "Your Name", "Full Name").
      if (
        !respondentName &&
        !survey.autoEmailNameQuestionId &&
        this.prisma.response?.findMany
      ) {
        const textResponses = await this.prisma.response.findMany({
          where: {
            surveyId: survey.id,
            ...respondentScope,
            answerText: { not: null },
            question: { type: 'TEXT' },
          },
          select: {
            answerText: true,
            question: { select: { text: true } },
          },
        });
        const nameMatch = (textResponses || []).find(
          (r: any) =>
            isLikelyRespondentNameQuestion(r?.question?.text) &&
            Boolean(extractTextFromResponseAnswer(r?.answerText)),
        );
        if (nameMatch) {
          respondentName = extractTextFromResponseAnswer(nameMatch.answerText);
        }
      }

      if (!recipientEmail) {
        return;
      }

      // 3. Resolve static or conditional CTA based on the respondent's answer
      const { config: ctaConfig } = sanitizeAutoEmailCtaConfig(
        survey.autoEmailCtaRules,
      );
      let selectedOptions: string[] = [];
      if (ctaConfig?.mode === 'conditional' && ctaConfig.questionId) {
        const triggerResponse = await this.prisma.response.findFirst({
          where: {
            surveyId: survey.id,
            questionId: ctaConfig.questionId,
            ...respondentScope,
          },
          select: {
            answerOption: true,
            answerOptions: true,
            answerText: true,
          },
        });
        selectedOptions = extractSelectedOptionLabels(triggerResponse);
      }

      const { cta: resolvedCta, bodyOverride } = resolveSurveyAutoEmailCta({
        ctaRules: ctaConfig as AutoEmailCtaConfig | null,
        selectedOptions,
        fallbackLabel: survey.autoEmailCtaLabel,
        fallbackUrl: survey.autoEmailCtaUrl,
      });

      const payload = buildSurveyAutoEmail({
        surveyTitle: survey.title || 'Survey',
        respondentName,
        subject: survey.autoEmailSubject,
        body: bodyOverride ?? survey.autoEmailBody,
        ctaOverride: resolvedCta,
        replyTo: survey.autoEmailReplyTo,
        creatorEmail: survey.user?.email,
      });

      await sendEmail({
        to: recipientEmail,
        subject: payload.subject,
        greeting: payload.greeting,
        text: payload.text,
        cta: payload.cta,
        replyTo: payload.replyTo,
        footerNote: payload.footerNote,
      });
    } catch (error) {
      console.error(
        `❌ Automated submission email failed for survey ${survey.id}:`,
        error,
      );
    }
  }

  async submitSurvey(
    surveyId: number,
    userId?: number,
    guestSessionHeader?: string,
  ) {
    try {
      const survey = await this.prisma.survey.findUnique({
        where: { id: surveyId },
        select: {
          id: true,
          title: true,
          status: true,
          isFree: true,
          requireAuth: true,
          endDate: true,
          autoEmailEnabled: true,
          autoEmailQuestionId: true,
          autoEmailNameQuestionId: true,
          autoEmailSubject: true,
          autoEmailBody: true,
          autoEmailCtaLabel: true,
          autoEmailCtaUrl: true,
          autoEmailCtaRules: true,
          autoEmailReplyTo: true,
          user: {
            select: {
              email: true,
            },
          },
        },
      });

      if (!survey) {
        throw new NotFoundException('Survey not found');
      }

      if (
        survey.status === SurveyStatus.PAUSED ||
        survey.status === SurveyStatus.COMPLETED
      ) {
        throw new BadRequestException(
          'This survey is no longer accepting responses',
        );
      }

      if (survey.endDate && new Date(survey.endDate).getTime() < Date.now()) {
        throw new BadRequestException(
          'This survey is no longer accepting responses',
        );
      }

      const guestSessionId = this.resolveGuestSessionId(
        undefined,
        guestSessionHeader,
      );
      const isPublicOpenFreeSurvey = Boolean(
        survey.isFree && !survey.requireAuth,
      );

      if (!userId && !isPublicOpenFreeSurvey) {
        throw new UnauthorizedException(
          'Authentication is required to submit this survey',
        );
      }

      if (!userId && !guestSessionId) {
        throw new BadRequestException(
          'A valid guest session is required to submit this survey',
        );
      }

      // Track signed-in submission (skip upsert for repeat open-free submissions tagged with guestSessionId)
      let submittedAt = new Date();
      if (userId && !(isPublicOpenFreeSurvey && guestSessionId)) {
        await this.ensureNotAlreadySubmitted(survey.id, userId, survey);

        const submission = await this.prisma.surveySubmission.upsert({
          where: {
            userId_surveyId: {
              userId,
              surveyId: survey.id,
            },
          },
          update: {
            submittedAt: new Date(),
          },
          create: {
            userId,
            surveyId: survey.id,
          },
        });
        submittedAt = submission.submittedAt;
      }

      // Fire-and-forget automated confirmation email so SMTP latency never blocks submission
      if (survey.autoEmailEnabled) {
        void this.triggerAutomatedSubmissionEmail(
          survey,
          userId,
          guestSessionId,
        );
      }

      return {
        status: 'success',
        message: 'Survey submitted successfully.',
        hasSubmitted: Boolean(
          userId && !(isPublicOpenFreeSurvey && guestSessionId),
        ),
        submittedAt,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      console.error('❌ Failed to finalize survey submission:', error);
      throw new InternalServerErrorException(
        'Unable to complete your submission right now. Please try again.',
      );
    }
  }

  async exportSurveyResponses(
    surveyId: number,
    format: string = 'csv',
    userId?: number,
    userRole?: string,
  ): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
    try {
      const normalizedFormat: ExportFormat =
        String(format || 'csv').toLowerCase() === 'xlsx' ? 'xlsx' : 'csv';

      const survey = await this.prisma.survey.findUnique({
        where: { id: surveyId },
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
          responses: {
            orderBy: { createdAt: 'asc' },
          },
          submissions: {
            select: {
              userId: true,
              submittedAt: true,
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
          'Only the survey owner or an admin can export survey responses',
        );
      }

      const filename = buildSafeExportFilename(survey.slug, normalizedFormat);

      if (normalizedFormat === 'xlsx') {
        const buffer = await generateXlsxBuffer(survey as any);
        return {
          buffer,
          filename,
          contentType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        };
      }

      const buffer = generateCsvBuffer(survey as any);
      return {
        buffer,
        filename,
        contentType: 'text/csv; charset=utf-8',
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      console.error('❌ Failed to export survey responses:', error);
      throw new InternalServerErrorException(
        'Unable to export survey responses right now. Please try again.',
      );
    }
  }
}
