import { Module } from '@nestjs/common';
import { ConnectorsModule } from '../connectors/connectors.module';
import { ConnectorSupervisionModule } from '../connector-supervision/connector-supervision.module';
import { FilesModule } from '../files/files.module';
import { MemoriesModule } from '../memories/memories.module';
import { McpModule } from '../mcp/mcp.module';
import { ProvidersModule } from '../providers/providers.module';
import { ChatController } from './chat.controller';
import { PublicChatController } from './public-chat.controller';
import { ChatService } from './chat.service';
import { AiProviderClient } from './ai-provider.client';
import { OpenAiClient } from './openai.client';
import { ChatAgentService } from './chat-agent.service';
import { GoogleToolsExecutor } from './google-tools.executor';
import { GithubToolsExecutor } from './github-tools.executor';
import { UsageReservationService } from './usage-reservation.service';
import { WebSearchService } from './web-search.service';
import { CodeSandboxService } from './code-sandbox.service';
import { SpeechService } from './speech.service';

@Module({
  imports: [
    ProvidersModule,
    MemoriesModule,
    FilesModule,
    McpModule,
    ConnectorsModule,
    ConnectorSupervisionModule,
  ],
  controllers: [ChatController, PublicChatController],
  providers: [
    ChatService,
    OpenAiClient,
    AiProviderClient,
    UsageReservationService,
    WebSearchService,
    GoogleToolsExecutor,
    GithubToolsExecutor,
    ChatAgentService,
    CodeSandboxService,
    SpeechService,
  ],
  exports: [GoogleToolsExecutor, GithubToolsExecutor],
})
export class ChatModule {}
