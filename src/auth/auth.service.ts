import {
  Injectable,
  Logger,
  UnauthorizedException,
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateAuthDto, LoginAuthDto } from './dto/create-auth.dto';
import { sendEmail } from 'src/common/utils/mail-service';
import { buildOtpEmailHtml } from 'src/common/utils/base-email.template';
import { buildWelcomeEmail } from 'src/common/utils/welcome-email.template';
import { UpdateAuthDto } from './dto/update-auth.dto';
import { PaginationDto } from 'src/common/utils/pagination.dto';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) { }

  async signup(dto: CreateAuthDto, data: { ip: string; userAgent: string }) {
    try {
      const existing = await this.prisma.user.findUnique({
        where: { email: dto.email },
      });
      if (existing) throw new BadRequestException('Email already registered');

      const hashed = await bcrypt.hash(dto.password, 10);
      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      const otpExpiresAt = new Date(Date.now() + 30 * 60 * 1000);

      const user = await this.prisma.user.create({
        data: {
          email: dto.email,
          password: hashed,
          otp,
          otpExpiresAt,
          role: dto.role || 'user',
          browserAgent: data.userAgent,
          ipAddress: data.ip,
          firstName: dto.firstName,
          lastName: dto.lastName,
        },
      });

      const signupGreeting = dto.firstName?.trim()
        ? `Hi, ${dto.firstName.trim()}.`
        : 'Hi there.';
      await sendEmail({
        to: dto.email,
        subject: 'Verify your SurveyGeek account',
        text: `Your OTP is: ${otp}. It expires in 30 minutes.`,
        html: buildOtpEmailHtml({
          title: 'Verify your SurveyGeek account',
          greeting: signupGreeting,
          intro:
            'Thank you for signing up with SurveyGeek. Use the verification code below to verify your email address.',
          otp,
          expiresInText: '30 minutes',
        }),
      });

      return {
        message:
          'User registered. Please verify email with OTP sent to your inbox.',
      };
    } catch (err) {
      throw new InternalServerErrorException(err.message);
    }
  }

  async verifyEmail(email: string, otp: string) {
    try {
      const user = await this.prisma.user.findUnique({ where: { email } });
      if (!user) throw new BadRequestException('User not found');

      if (user.emailVerifiedAt)
        throw new BadRequestException('Email already verified');
      if (!user.otp || !user.otpExpiresAt)
        throw new BadRequestException('No OTP found, please request again');
      if (user.otpExpiresAt < new Date())
        throw new BadRequestException('OTP expired');
      if (user.otp !== otp) throw new BadRequestException('Invalid OTP');

      await this.prisma.user.update({
        where: { email },
        data: { emailVerifiedAt: new Date(), otp: null, otpExpiresAt: null },
      });

      return { message: 'Email verified successfully' };
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new InternalServerErrorException(err.message);
    }
  }

  async login(dto: LoginAuthDto, data: { ip: string; userAgent: string }) {
    console.log('endpoint hit login')
    try {
      const user = await this.prisma.user.findUnique({
        where: { email: dto.email, softDelete: false },
        select: {
          id: true,
          email: true,
          emailVerifiedAt: true,
          username: true,
          phoneNumberDialCode: true,
          phoneNumber: true,
          profilePhoto: true,
          gender: true,
          occupation: true,
          role: true,
          isActive: true,
          firstName: true,
          lastName: true,
          hasOnboarded: true,
          ipAddress: true,
          browserAgent: true,
          password: true,
        },
      });

      if (!user) throw new UnauthorizedException('Invalid credentials');

      if (!user.password)
        throw new UnauthorizedException('Invalid credentials');
      const valid = await bcrypt.compare(dto.password, user.password);
      if (!valid) throw new UnauthorizedException('Invalid credentials');

      // --- compare IP and browser agent ---
      const isNewDevice =
        user.ipAddress !== data.ip || user.browserAgent !== data.userAgent;

      if (isNewDevice) {
        const loginGreeting = user.firstName?.trim()
          ? `Hi, ${user.firstName.trim()}.`
          : 'Hi there.';
        void sendEmail({
          to: user.email,
          subject: 'New Login Detected',
          greeting: loginGreeting,
          text: `We noticed a login to your SurveyGeek account from a new device or browser.\n\nIP Address: ${data.ip}\nBrowser: ${data.userAgent}`,
          note: {
            text: 'If this was you, no action is needed. Otherwise, please reset your password immediately.',
          },
        }).catch((mailErr) => {
          this.logger.error(
            `Failed to send new-login alert to ${user.email}: ${mailErr?.message || mailErr}`,
          );
        });
        // 2️⃣ Update the stored info
        await this.prisma.user.update({
          where: { id: user.id },
          data: { ipAddress: data.ip, browserAgent: data.userAgent },
        });
      }

      if (!user.email || !user.role) {
        throw new InternalServerErrorException('User email or role is missing');
      }
      const token = await this.signToken(user.id, user.email, user.role);

      return {
        data: { ...user, password: undefined, id: undefined },
        accessToken: token,
      };
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new InternalServerErrorException(err.message);
    }
  }

  async getProfile(userId: number) {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },

        select: {
          id: true,
          email: true,
          emailVerifiedAt: true,
          username: true,
          phoneNumberDialCode: true,
          phoneNumber: true,
          alternatePhoneNumberDialCode: true,
          alternatePhoneNumber: true,
          countryOfResidence: true,
          countryOfNationality: true,
          stateOfNationality: true,
          stateOfResidence: true,
          cityOfResidence: true,
          cityOfNationality: true,
          addressOfResidence: true,
          addressOfNationality: true,
          employmentStatus: true,
          mostPreferredCommsChannel: true,
          howYouGotToKnowUs: true,
          profilePhoto: true,
          dob: true,
          gender: true,
          location: true,
          occupation: true,
          role: true,
          isActive: true,
          subscriptionPlan: true,
          subscriptionPlanExpireAt: true,
          bio: true,
          referralCode: true,
          firstName: true,
          lastName: true,
          hasOnboarded: true,
          ageGroup: true,
          createdAt: true,

          surveyInterest: true,
        },


      });

      if (!user) throw new UnauthorizedException('User not found');

      return { data: user };
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new InternalServerErrorException(err.message);
    }
  }

  async getUsersStatistics() {

    try {
      const [totalUsers, onboardedUsers, notOnboardedUsers, adminUsers, normalUsers] = await Promise.all([
        this.prisma.user.count(),
        this.prisma.user.count({
          where: { hasOnboarded: true },
        }),
        this.prisma.user.count({
          where: { hasOnboarded: false },
        }),
        this.prisma.user.count({
          where: {
            role: {
              equals: 'Admin',
              mode: 'insensitive'
            }
          },
        }),
        this.prisma.user.count({
          where: {
            role: {
              equals: 'User',
              mode: 'insensitive'
            }
          },
        }),
      ]);
      return { totalUsers, onboardedUsers, notOnboardedUsers, adminUsers, normalUsers };
    } catch (err) {
      throw new InternalServerErrorException(err.message);
    }
  }


  async validateOAuthLogin(profile: any) {
    try {
      const { email, firstName, lastName, provider, providerId, image } = profile;
      let user = await this.prisma.user.findUnique({ where: { email } });

      if (!user) {
        user = await this.prisma.user.create({
          data: {
            email,
            firstName,
            lastName,
            profilePhoto: image,
            provider: provider || 'google',
            providerId: providerId,
            role: 'user',
            emailVerifiedAt: new Date(),
          },
        });
      } else {
        // Update provider info if not set
        await this.prisma.user.update({
          where: { id: user.id },
          data: {
            firstName,
            lastName,
            profilePhoto: image,
            emailVerifiedAt: new Date(),
            role: user.role || 'user',
            provider: user.provider || provider || 'google',
            providerId: user.providerId || providerId,
          },
        });
      }

      const token = await this.signToken(
        user.id,
        user.email,
        user.role || 'user',
      );
      return { user, accessToken: token };
    } catch (err) {
      throw new InternalServerErrorException(err.message);
    }
  }

  async updateAccount(userId: number, updateDto: UpdateAuthDto) {
    try {
      // Filter out sensitive fields that should not be updated by users
      const { role, billingId, softDelete, ...safeData } = updateDto;

      // Hash password if provided
      if (safeData.password) {
        safeData.password = await bcrypt.hash(safeData.password, 10);
      }

      let shouldSendWelcomeEmail = false;
      if (safeData.hasOnboarded === true) {
        const onboardingTransition = await this.prisma.user.updateMany({
          where: {
            id: userId,
            OR: [{ hasOnboarded: false }, { hasOnboarded: null }],
          },
          data: { hasOnboarded: true },
        });
        shouldSendWelcomeEmail = onboardingTransition.count > 0;
      }

      const updatedUser = await this.prisma.user.update({
        where: { id: userId },
        data: safeData,
      });

      if (shouldSendWelcomeEmail && updatedUser.email) {
        this.sendWelcomeEmail(updatedUser.email, updatedUser.firstName);
      }

      return updatedUser;
    } catch (err) {
      throw new InternalServerErrorException(err.message);
    }
  }

  private sendWelcomeEmail(email: string, firstName?: string | null) {
    try {
      const { subject, text, html } = buildWelcomeEmail({ firstName });
      void sendEmail({
        to: email,
        subject,
        text,
        html,
      }).catch((mailErr) => {
        this.logger.error(
          `Failed to send welcome email to ${email}: ${mailErr?.message || mailErr}`,
        );
      });
    } catch (mailErr: any) {
      this.logger.error(
        `Failed to prepare welcome email for ${email}: ${mailErr?.message || mailErr}`,
      );
    }
  }

  async updateRole(userId: number, role?: string) {
    try {
      return await this.prisma.user.update({
        where: { id: userId },
        data: { role: role || 'user' },
      });
    } catch (err) {
      throw new InternalServerErrorException(err.message);
    }
  }

  async softDeleteAccount(id: number) {
    try {
      return await this.prisma.user.update({
        where: { id },
        data: { softDelete: true },
      });
    } catch (err) {
      throw new InternalServerErrorException(err.message);
    }
  }
  async unDeleteAccount(id: number) {
    try {
      return await this.prisma.user.update({
        where: { id },
        data: { softDelete: false },
      });
    } catch (err) {
      throw new InternalServerErrorException(err.message);
    }
  }

  async hardDeleteAccount(id: string) {
    try {
      return await this.prisma.user.delete({
        where: { id: Number(id) },
      });
    } catch (err) {
      throw new InternalServerErrorException(err.message);
    }
  }

  async signToken(
    userId: number,
    email: string,
    role: string,
  ): Promise<string> {
    try {
      // Add lastActivity timestamp
      return this.jwtService.signAsync({ sub: userId, email, role, lastActivity: Date.now() });
    } catch (err) {
      throw new InternalServerErrorException(err.message);
    }
  }

  async initiateForgotPassword(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) throw new NotFoundException('User not found');

    // Generate 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();

    // Save OTP and expiry (e.g., 10 min)
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        resetOtp: otp,
        resetOtpExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    // Send OTP via email (your mailer service)
    const resetGreeting = user.firstName?.trim()
      ? `Hi, ${user.firstName.trim()}.`
      : 'Hi there.';
    await sendEmail({
      to: user.email,
      subject: 'Password Reset OTP',
      text: `Your OTP is ${otp}. It expires in 10 minutes.`,
      html: buildOtpEmailHtml({
        title: 'Password Reset OTP',
        greeting: resetGreeting,
        intro:
          'We received a request to reset your SurveyGeek password. Enter the code below to continue.',
        otp,
        expiresInText: '10 minutes',
      }),
    });

    return { message: 'OTP sent to email' };
  }

  async resetPassword(email: string, otp: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) throw new NotFoundException('User not found');

    if (
      !user.resetOtp ||
      user.resetOtp !== otp ||
      !user.resetOtpExpiresAt ||
      new Date() > user.resetOtpExpiresAt
    ) {
      throw new BadRequestException('Invalid or expired OTP');
    }

    const hashed = await bcrypt.hash(newPassword, 10);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashed,
        resetOtp: null,
        resetOtpExpiresAt: null,
      },
    });

    return { message: 'Password reset successful' };
  }

  async changePassword(
    userId: number,
    oldPassword: string,
    newPassword: string,
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    if (!user.password)
      throw new UnauthorizedException('Password not set for this user');
    const valid = await bcrypt.compare(oldPassword, user.password);
    if (!valid) throw new UnauthorizedException('Old password is incorrect');

    const hashed = await bcrypt.hash(newPassword, 10);
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashed },
    });

    return { message: 'Password changed successfully' };
  }

  async getAllUsers(pagination: PaginationDto) {
    const { page = 1, limit = 10 } = pagination;
    const skip = (page - 1) * limit;

    const [users, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        skip,
        take: limit,
        where: { softDelete: false },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          isActive: true,
          profilePhoto: true,
          createdAt: true,
          emailVerifiedAt: true,
          countryOfResidence: true,
          ageGroup: true,
        },
      }),
      this.prisma.user.count({ where: { softDelete: false } }),
    ]);

    return {
      data: users,
      meta: {
        total,
        page,
        lastPage: Math.ceil(total / limit),
      },
    };
  }

  async sendOtp(email: string) {
    try {
      const user = await this.prisma.user.findUnique({ where: { email } });
      if (!user) throw new NotFoundException('User not found');

      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      const otpExpiresAt = new Date(Date.now() + 30 * 60 * 1000);

      await this.prisma.user.update({
        where: { email },
        data: { otp, otpExpiresAt },
      });

      const otpGreeting = user.firstName?.trim()
        ? `Hi, ${user.firstName.trim()}.`
        : 'Hi there.';
      await sendEmail({
        to: email,
        subject: 'Your SurveyGeek OTP Code',
        text: `Your OTP is: ${otp}. It expires in 30 minutes.`,
        html: buildOtpEmailHtml({
          title: 'Your SurveyGeek OTP Code',
          greeting: otpGreeting,
          intro: 'Use the verification code below to verify your email address.',
          otp,
          expiresInText: '30 minutes',
        }),
      });

      return { message: 'OTP sent successfully' };
    } catch (err) {
      if (err instanceof NotFoundException) throw err;
      throw new InternalServerErrorException(err.message);
    }
  }

  async resendOtp(email: string) {
    // Same as sendOtp, but perhaps add check if OTP already exists or something
    return this.sendOtp(email);
  }

  async verifyOtp(email: string, otp: string) {
    try {
      const user = await this.prisma.user.findUnique({ where: { email } });
      if (!user) throw new NotFoundException('User not found');

      if (!user.otp || !user.otpExpiresAt)
        throw new BadRequestException('No OTP found, please request again');
      if (user.otpExpiresAt < new Date())
        throw new BadRequestException('OTP expired');
      if (user.otp !== otp) throw new BadRequestException('Invalid OTP');

      await this.prisma.user.update({
        where: { email },
        data: { otp: null, otpExpiresAt: null },
      });

      return { message: 'OTP verified successfully' };
    } catch (err) {
      if (
        err instanceof BadRequestException ||
        err instanceof NotFoundException
      )
        throw err;
      throw new InternalServerErrorException(err.message);
    }
  }
}
