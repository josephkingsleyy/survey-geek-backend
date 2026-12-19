import { Injectable, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_OPTIONAL_AUTH_KEY } from 'src/common/decorators/optional-auth.decorator';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector?: Reflector) {
    super();
  }

  private isOptionalAuth(context: ExecutionContext): boolean {
    if (!this.reflector) return false;
    return Boolean(
      this.reflector.getAllAndOverride<boolean>(IS_OPTIONAL_AUTH_KEY, [
        context.getHandler(),
        context.getClass(),
      ]),
    );
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const optional = this.isOptionalAuth(context);
    try {
      return (await super.canActivate(context)) as boolean;
    } catch (err) {
      if (optional) {
        return true;
      }
      throw err;
    }
  }

  handleRequest(err: any, user: any, info: any, context: ExecutionContext) {
    if (this.isOptionalAuth(context)) {
      if (err || !user) {
        return null;
      }
      return user;
    }
    return super.handleRequest(err, user, info, context);
  }
}
