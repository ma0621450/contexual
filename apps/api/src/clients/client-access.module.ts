import { Module } from '@nestjs/common';
import { ClientAccessService } from './client-access.service';

@Module({
  providers: [ClientAccessService],
  exports: [ClientAccessService],
})
export class ClientAccessModule {}
