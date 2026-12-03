import { Module } from '@nestjs/common';
import { DomainJoinController } from './domain-join.controller';
import { DomainJoinRequestsService } from './domain-join-requests.service';
import { NodeDomainDnsLookup } from './domain-dns.lookup';
import { OrganizationDomainsController } from './organization-domains.controller';
import { OrganizationDomainsService } from './organization-domains.service';

@Module({
  controllers: [OrganizationDomainsController, DomainJoinController],
  providers: [
    OrganizationDomainsService,
    DomainJoinRequestsService,
    NodeDomainDnsLookup,
  ],
})
export class OrganizationDomainsModule {}
