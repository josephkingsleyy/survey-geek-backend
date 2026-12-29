import { SurveyStatus } from '@prisma/client';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReorderSectionDto {
  @ApiProperty({ example: 1, description: 'Section ID' })
  @IsNumber()
  id: number;

  @ApiProperty({ example: 1, description: 'New section order index' })
  @IsNumber()
  order: number;
}

export class ReorderSectionsDto {
  @ApiProperty({ type: [ReorderSectionDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReorderSectionDto)
  sections: ReorderSectionDto[];
}

export class UpdateQuestionDto {
  @ApiProperty({ example: 1, description: 'Question ID' })
  @IsNumber()
  id: number;

  @ApiPropertyOptional({ example: 'Updated question text?' })
  @IsOptional()
  @IsString()
  text?: string;

  @ApiPropertyOptional({ example: 'SINGLE_CHOICE' })
  @IsOptional()
  @IsString()
  type?: string;

  @ApiPropertyOptional({ example: [{ id: 1, text: 'Option 1' }] })
  @IsOptional()
  @IsArray()
  options?: any[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  required?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  showDescription?: boolean;

  @ApiPropertyOptional({ example: 'Question description text' })
  @IsOptional()
  description?: string;

  @ApiPropertyOptional({ example: '1' })
  @IsOptional()
  @IsString()
  scaleMin?: string;

  @ApiPropertyOptional({ example: '5' })
  @IsOptional()
  @IsString()
  scaleMax?: string;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  allowTime?: boolean;

  @ApiPropertyOptional({ example: 'ANY_DATE' })
  @IsOptional()
  allowedRange?: string;

  @ApiPropertyOptional({ example: '24_HOUR' })
  @IsOptional()
  timeFormat?: string;

  @ApiPropertyOptional({
    example: 'ANY',
    enum: ['ANY', 'AT_LEAST', 'AT_MOST', 'EXACTLY'],
    description: 'Selection rule for MULTIPLE_CHOICE options: ANY | AT_LEAST | AT_MOST | EXACTLY',
  })
  @IsOptional()
  @IsString()
  multipleChoiceOptionSelectionRule?: string;

  @ApiPropertyOptional({ example: 2, description: 'Selection count when rule is EXACTLY, AT_LEAST, or AT_MOST' })
  @IsOptional()
  @IsInt()
  multipleChoiceOptionSelectionCount?: number;

  @ApiPropertyOptional({ example: 5 })
  @IsOptional()
  @IsInt()
  levels?: number;

  @ApiPropertyOptional({ example: 'star' })
  @IsOptional()
  @IsString()
  symbol?: string;

  @ApiPropertyOptional({ example: [] })
  @IsOptional()
  @IsArray()
  statements?: any[];

  @ApiPropertyOptional({ example: 'general' })
  @IsOptional()
  @IsString()
  targetAudience?: string;

  @ApiPropertyOptional({ example: ['Engineer'] })
  @IsOptional()
  audienceOccupation?: string[];

  @ApiPropertyOptional({ example: ['Lagos'] })
  @IsOptional()
  audienceState?: string[];

  @ApiPropertyOptional({ example: ['standard'] })
  @IsOptional()
  timeline?: string[];

  @ApiPropertyOptional({ example: ['10'] })
  @IsOptional()
  questionNumber?: string[];

  @ApiPropertyOptional({ example: ['online'] })
  @IsOptional()
  modeOfCollection?: string[];

  @ApiPropertyOptional({ example: ['none'] })
  @IsOptional()
  support?: string[];

  @ApiPropertyOptional({ example: ['50000'] })
  @IsOptional()
  price?: string[];

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  maxFiles?: number;

  @ApiPropertyOptional({ example: 2048 })
  @IsOptional()
  @IsInt()
  maxSize?: number;

  @ApiPropertyOptional({ example: [] })
  @IsOptional()
  @IsArray()
  uploadedFiles?: any[];

  @ApiPropertyOptional()
  @IsOptional()
  matrix?: any;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  order?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchCondition?: string;
}

export class UpdateSectionDto {
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsNumber()
  id?: number;

  @ApiProperty({ example: 'Updated Section Title' })
  @IsString()
  title: string;

  @ApiPropertyOptional({ example: 'Updated section description' })
  @IsOptional()
  description?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  order?: number;

  @ApiProperty({ type: [UpdateQuestionDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateQuestionDto)
  questions: UpdateQuestionDto[];
}

export class UpdateSurveyDto {
  @ApiPropertyOptional({ example: 'Updated Survey Title 2026' })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({ example: 'Updated survey description' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ type: [UpdateSectionDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateSectionDto)
  sections?: UpdateSectionDto[];

  @ApiPropertyOptional({ enum: SurveyStatus, example: SurveyStatus.PUBLISHED })
  @IsOptional()
  status?: SurveyStatus;

  @ApiPropertyOptional({ example: 'Rejection note if applicable' })
  @IsOptional()
  @IsString()
  rejectionReason?: string;

  @ApiPropertyOptional({ example: [1, 2] })
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  surveyInterestIds?: number[];

  @ApiPropertyOptional({ example: 100 })
  @IsOptional()
  minResponse?: number;

  @ApiPropertyOptional({ example: 500 })
  @IsOptional()
  maxResponse?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  requireResponse?: boolean;

  @ApiPropertyOptional({ example: '2026-09-01T00:00:00.000Z' })
  @IsOptional()
  @IsDateString()
  startDate?: Date;

  @ApiPropertyOptional({ example: '2026-09-30T00:00:00.000Z' })
  @IsOptional()
  @IsDateString()
  endDate?: Date;

  @ApiPropertyOptional({ example: 'Customer Satisfaction' })
  @IsOptional()
  @IsString()
  surveyPurpose?: string;

  @ApiPropertyOptional({ example: 'general' })
  @IsOptional()
  @IsString()
  targetAudience?: string;

  @ApiPropertyOptional({ example: ['Software Engineer'] })
  @IsOptional()
  audienceOccupation?: string[];

  @ApiPropertyOptional({ example: ['Lagos'] })
  @IsOptional()
  audienceState?: string[];

  @ApiPropertyOptional({ example: 'standard' })
  @IsOptional()
  timeline?: string;

  @ApiPropertyOptional({ example: '10' })
  @IsOptional()
  questionNumber?: string;

  @ApiPropertyOptional({ example: 'online' })
  @IsOptional()
  modeOfCollection?: string;

  @ApiPropertyOptional({ example: 'none' })
  @IsOptional()
  support?: string;

  @ApiPropertyOptional({ example: '50000' })
  @IsOptional()
  price?: string;

  @ApiPropertyOptional({ example: 15 })
  @IsOptional()
  @IsInt()
  estimatedTimeMinutes?: number;

  @ApiPropertyOptional({ example: 2 })
  @IsOptional()
  @IsInt()
  recruitmentDifficulty?: number;

  @ApiPropertyOptional({ example: 3 })
  @IsOptional()
  @IsInt()
  cognitiveEffort?: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  participationRequirements?: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  dataSensitivity?: number;

  @ApiPropertyOptional({ example: 'Thank you for completing the survey.' })
  @IsOptional()
  @IsString()
  feedbackTitle?: string;

  @ApiPropertyOptional({ example: 'Your responses have been recorded successfully.' })
  @IsOptional()
  @IsString()
  feedbackMessage?: string;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  showResponseSummary?: boolean;

  @ApiPropertyOptional({ example: [], description: 'Rejection history audit trail' })
  @IsOptional()
  @IsArray()
  rejectionHistory?: any[];

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isFree?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  requireAuth?: boolean;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  autoEmailEnabled?: boolean;

  @ApiPropertyOptional({ example: 42, nullable: true })
  @IsOptional()
  autoEmailQuestionId?: number | null;

  @ApiPropertyOptional({ example: 43, nullable: true })
  @IsOptional()
  autoEmailNameQuestionId?: number | null;

  @ApiPropertyOptional({ example: 'Thank you for completing {{survey_title}}' })
  @IsOptional()
  @IsString()
  autoEmailSubject?: string | null;

  @ApiPropertyOptional({
    example:
      'Thank you for taking the time to complete {{survey_title}}. Your response has been recorded.',
  })
  @IsOptional()
  @IsString()
  autoEmailBody?: string | null;

  @ApiPropertyOptional({ example: 'Visit our website' })
  @IsOptional()
  @IsString()
  autoEmailCtaLabel?: string | null;

  @ApiPropertyOptional({ example: 'https://example.com' })
  @IsOptional()
  @IsString()
  autoEmailCtaUrl?: string | null;

  @ApiPropertyOptional({
    description:
      'Optional conditional CTA rules mapping choice question options to specific CTA buttons',
    nullable: true,
  })
  @IsOptional()
  autoEmailCtaRules?: any;

  @ApiPropertyOptional({ example: 'creator@example.com' })
  @IsOptional()
  @IsString()
  autoEmailReplyTo?: string | null;
}

export class TestAutoEmailDto {
  @ApiPropertyOptional({ example: 'Thank you for completing {{survey_title}}' })
  @IsOptional()
  @IsString()
  autoEmailSubject?: string;

  @ApiPropertyOptional({
    example: 'Thank you for taking the time to complete {{survey_title}}.',
  })
  @IsOptional()
  @IsString()
  autoEmailBody?: string;

  @ApiPropertyOptional({ example: 'Download Guide' })
  @IsOptional()
  @IsString()
  autoEmailCtaLabel?: string;

  @ApiPropertyOptional({ example: 'https://example.com/guide' })
  @IsOptional()
  @IsString()
  autoEmailCtaUrl?: string;

  @ApiPropertyOptional({
    description: 'Draft conditional CTA rules to preview',
    nullable: true,
  })
  @IsOptional()
  autoEmailCtaRules?: any;

  @ApiPropertyOptional({
    example: 'Option A',
    description: 'Optional choice option text to simulate when previewing conditional CTA',
  })
  @IsOptional()
  @IsString()
  previewCtaOption?: string;

  @ApiPropertyOptional({ example: 'creator@example.com' })
  @IsOptional()
  @IsString()
  autoEmailReplyTo?: string;
}
