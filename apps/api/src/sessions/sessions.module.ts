import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AuthCookieService } from '../auth/auth-cookie.service';
import { CustomerMfaModule } from '../customer-mfa/customer-mfa.module';
import { SessionsService } from './sessions.service';

@Module({
  imports: [
    CustomerMfaModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.getOrThrow<string>('JWT_SECRET'),
      }),
    }),
  ],
  providers: [AuthCookieService, SessionsService],
  exports: [SessionsService, AuthCookieService],
})
export class SessionsModule {}
