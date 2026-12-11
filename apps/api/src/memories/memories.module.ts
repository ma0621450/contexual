import { Module } from '@nestjs/common';
import { ClientAccessModule } from '../clients/client-access.module';
import { UsersModule } from '../users/users.module';
import { MemoriesController } from './memories.controller';
import { MemoriesService } from './memories.service';

@Module({
  imports: [UsersModule, ClientAccessModule],
  controllers: [MemoriesController],
  providers: [MemoriesService],
  exports: [MemoriesService],
})
export class MemoriesModule {}
