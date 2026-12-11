import { Injectable, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { ClientAccessModule } from './client-access.module';
import { ClientBrandService } from './client-brand.service';
import { ClientBudgetNoticeService } from './client-budget-notice.service';
import { ClientBudgetService } from './client-budget.service';
import { ClientModelPolicyService } from './client-model-policy.service';
import { ClientUsageService } from './client-usage.service';
import { ClientsController, ClientUsageController } from './clients.controller';
import { ClientsService } from './clients.service';

@Injectable()
class ClientExportWorker implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly usage: ClientUsageService) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      void this.usage.runNextExport();
    }, 5_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}

@Module({
  imports: [ClientAccessModule, FilesModule],
  controllers: [ClientsController, ClientUsageController],
  providers: [
    ClientsService,
    ClientBrandService,
    ClientModelPolicyService,
    ClientBudgetService,
    ClientBudgetNoticeService,
    ClientUsageService,
    ClientExportWorker,
  ],
  exports: [
    ClientAccessModule,
    ClientBrandService,
    ClientModelPolicyService,
    ClientBudgetNoticeService,
  ],
})
export class ClientsModule {}
