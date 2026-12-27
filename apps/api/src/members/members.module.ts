import { Module } from '@nestjs/common';
import { ConnectorsModule } from '../connectors/connectors.module';
import { RetentionModule } from '../retention/retention.module';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';

@Module({
  imports: [RetentionModule, ConnectorsModule],
  controllers: [MembersController],
  providers: [MembersService],
})
export class MembersModule {}
