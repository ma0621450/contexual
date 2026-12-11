import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AppController } from './app.controller';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { BillingModule } from './billing/billing.module';
import { ChatModule } from './chat/chat.module';
import { ClientsModule } from './clients/clients.module';
import { CryptoModule } from './common/crypto/crypto.module';
import { DatabaseModule } from './database/database.module';
import { FilesModule } from './files/files.module';
import { HealthModule } from './health/health.module';
import { MailModule } from './mail/mail.module';
import { MemoriesModule } from './memories/memories.module';
import { MembersModule } from './members/members.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { OrganizationDomainsModule } from './organization-domains/organization-domains.module';
import { OrganizationDataModule } from './organization-data/organization-data.module';
import { PlatformModule } from './platform/platform.module';
import { ProvidersModule } from './providers/providers.module';
import { McpModule } from './mcp/mcp.module';
import { ConnectorsModule } from './connectors/connectors.module';
import { RateLimitModule } from './rate-limit/rate-limit.module';
import { RetentionModule } from './retention/retention.module';
import { ImpersonationInterceptor } from './common/interceptors/impersonation.interceptor';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    CryptoModule,
    MailModule,
    MemoriesModule,
    AuditModule,
    DatabaseModule,
    RateLimitModule,
    RetentionModule,
    FilesModule,
    HealthModule,
    AuthModule,
    OnboardingModule,
    OrganizationDomainsModule,
    OrganizationDataModule,
    MembersModule,
    ProvidersModule,
    McpModule,
    ConnectorsModule,
    ClientsModule,
    ChatModule,
    BillingModule,
    PlatformModule,
  ],
  controllers: [AppController],
  providers: [{ provide: APP_INTERCEPTOR, useClass: ImpersonationInterceptor }],
})
export class AppModule {}
