import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { sendEmail } from 'src/common/utils/mail-service';
import { buildWelcomeEmail } from 'src/common/utils/welcome-email.template';

jest.mock('src/common/utils/mail-service', () => ({
  sendEmail: jest.fn(),
}));

describe('AuthService', () => {
  let service: AuthService;
  let prisma: {
    user: {
      update: jest.Mock;
      updateMany: jest.Mock;
    };
  };
  const sendEmailMock = sendEmail as jest.MockedFunction<typeof sendEmail>;

  beforeEach(async () => {
    jest.clearAllMocks();
    sendEmailMock.mockResolvedValue(undefined);

    prisma = {
      user: {
        update: jest.fn(),
        updateMany: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: { signAsync: jest.fn() } },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('updateAccount onboarding welcome email', () => {
    it('sends a welcome email when hasOnboarded transitions to true', async () => {
      prisma.user.updateMany.mockResolvedValue({ count: 1 });
      const updatedUser = {
        id: 7,
        email: 'ada@example.com',
        firstName: 'Ada',
        hasOnboarded: true,
      };
      prisma.user.update.mockResolvedValue(updatedUser);

      const result = await service.updateAccount(7, { hasOnboarded: true });

      expect(result).toEqual(updatedUser);
      expect(prisma.user.updateMany).toHaveBeenCalledWith({
        where: {
          id: 7,
          OR: [{ hasOnboarded: false }, { hasOnboarded: null }],
        },
        data: { hasOnboarded: true },
      });
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      expect(sendEmailMock).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'ada@example.com',
          subject: 'Welcome to SurveyGeek, Ada!',
          text: expect.stringContaining('Hi, Ada.'),
          html: expect.stringContaining('Hi, Ada.'),
        }),
      );
    });

    it('does not send a duplicate welcome email if user was already onboarded', async () => {
      prisma.user.updateMany.mockResolvedValue({ count: 0 });
      const updatedUser = {
        id: 7,
        email: 'ada@example.com',
        firstName: 'Ada',
        hasOnboarded: true,
      };
      prisma.user.update.mockResolvedValue(updatedUser);

      const result = await service.updateAccount(7, { hasOnboarded: true });

      expect(result).toEqual(updatedUser);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it('does not send a welcome email for normal profile updates without hasOnboarded', async () => {
      const updatedUser = {
        id: 7,
        email: 'ada@example.com',
        firstName: 'Ada',
        occupation: 'Engineer',
      };
      prisma.user.update.mockResolvedValue(updatedUser);

      const result = await service.updateAccount(7, { occupation: 'Engineer' });

      expect(result).toEqual(updatedUser);
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it('completes onboarding even if sending the welcome email fails', async () => {
      prisma.user.updateMany.mockResolvedValue({ count: 1 });
      const updatedUser = {
        id: 7,
        email: 'ada@example.com',
        firstName: 'Ada',
        hasOnboarded: true,
      };
      prisma.user.update.mockResolvedValue(updatedUser);
      sendEmailMock.mockRejectedValue(new Error('SMTP connection timeout'));

      const loggerErrorSpy = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => undefined);

      const result = await service.updateAccount(7, { hasOnboarded: true });
      await new Promise((resolve) => setImmediate(resolve));

      expect(result).toEqual(updatedUser);
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      expect(loggerErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to send welcome email to ada@example.com'),
      );
    });
  });

  describe('buildWelcomeEmail', () => {
    it('escapes HTML in firstName and falls back cleanly when missing', () => {
      const escaped = buildWelcomeEmail({
        firstName: '<script>alert(1)</script>',
        dashboardUrl: 'https://app.surveygeek.com.ng/',
      });
      expect(escaped.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(escaped.html).not.toContain('<script>alert(1)</script>');
      expect(escaped.html).toContain('href="https://app.surveygeek.com.ng"');

      const fallback = buildWelcomeEmail({ firstName: null });
      expect(fallback.subject).toBe('Welcome to SurveyGeek!');
      expect(fallback.text).toContain('Hi there.');
      expect(fallback.html).toContain('... Where Data Meets Precision!');
      expect(fallback.html).toContain('cid:surveygeek-logo');
    });
  });
});
