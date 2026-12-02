import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { CustomerMfaAccountController } from './customer-mfa-account.controller';
import { CustomerMfaAccountService } from './customer-mfa-account.service';
import { CustomerMfaChallengeService } from './customer-mfa-challenge.service';
import { CustomerMfaController } from './customer-mfa.controller';
import { CustomerMfaStepUpController } from './customer-mfa-step-up.controller';
import { GoogleAuthService } from './google-auth.service';
import { MfaPendingGuard } from './guards/mfa-pending.guard';
import { SessionStepUpGuard } from './guards/session-step-up.guard';
import { JwtStrategy } from './strategies/jwt.strategy';
import { LocalStrategy } from './strategies/local.strategy';
import { CustomerMfaModule } from '../customer-mfa/customer-mfa.module';
import { FilesModule } from '../files/files.module';
import { UsersModule } from '../users/users.module';
import { SessionsModule } from '../sessions/sessions.module';

@Module({
  imports: [
    PassportModule,
    UsersModule,
    SessionsModule,
    FilesModule,
    CustomerMfaModule,
  ],
  controllers: [
    AuthController,
    CustomerMfaController,
    CustomerMfaAccountController,
    CustomerMfaStepUpController,
  ],
  providers: [
    AuthService,
    GoogleAuthService,
    CustomerMfaChallengeService,
    CustomerMfaAccountService,
    MfaPendingGuard,
    SessionStepUpGuard,
    LocalStrategy,
    JwtStrategy,
  ],
  exports: [AuthService],
})
export class AuthModule {}
