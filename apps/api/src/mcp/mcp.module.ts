import { Module } from '@nestjs/common';
import { McpClientService } from './mcp-client.service';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';

@Module({
  controllers: [McpController],
  providers: [McpService, McpClientService],
  exports: [McpService],
})
export class McpModule {}
