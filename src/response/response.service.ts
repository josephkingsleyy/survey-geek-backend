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
      throw new InternalServerErrorException(
        'Failed to submit response: ' + error.message,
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
      throw new InternalServerErrorException(
        'Failed to fetch responses: ' + error.message,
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
      throw new InternalServerErrorException(
        'Failed to update response: ' + error.message,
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
      throw new InternalServerErrorException(
        `Failed to delete response: ${error.message}`,
      );
    }
  }

  async submitSurvey(surveyId: number, userId: number) {
    try {
      const survey = await this.prisma.survey.findUnique({
        where: { id: surveyId },
        select: {
          id: true,
          status: true,
          isFree: true,
          requireAuth: true,
          endDate: true,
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

      return {
        status: 'success',
        message: 'Survey submitted successfully.',
        hasSubmitted: true,
        submittedAt: submission.submittedAt,
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(
        'Failed to finalize survey submission: ' + error.message,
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
      throw new InternalServerErrorException(
        'Failed to export survey responses: ' + error.message,
      );
    }
  }
}
