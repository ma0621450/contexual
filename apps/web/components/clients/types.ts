import type { ProviderModel, TeamMember } from '@/lib/api/server';
import type { ClientAssignmentRole } from './permissions';

export type ClientRecord = {
  id: string;
  name: string;
  description: string | null;
  referenceCode: string | null;
  status: 'ACTIVE' | 'ARCHIVED';
  createdAt: string;
  updatedAt: string;
  assignments: {
    userId: string;
    role: ClientAssignmentRole;
    user: { name: string; email: string };
  }[];
};

export type ClientListRow = Omit<ClientRecord, 'assignments'>;

export type BrandKit = {
  displayName: string | null;
  website: string | null;
  description: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  typeface: string | null;
  tone: string | null;
  writingStyle: string | null;
  preferredVocabulary: string | null;
  phrasesToAvoid: string | null;
  audience: string | null;
  customInstructions: string | null;
  goodExamples: string | null;
};

export type BrandAsset = {
  id: string;
  kind: 'LOGO' | 'GUIDELINE' | 'REFERENCE' | 'OTHER';
  file: { id: string; filename: string; mimeType: string };
};

export type BrandResponse = {
  kit: BrandKit | null;
  assets: BrandAsset[];
};

export type ModelPolicy = {
  allowedModelIds: string[];
  defaultModel: string | null;
};

export type BudgetRecord = {
  monthlyLimitCents: number | null;
  enforcement: 'OFF' | 'SOFT' | 'HARD';
  spentCents: number;
  warningPercentages: number[];
  periodStartedAt: string;
  currency: string;
};

export type BudgetNotice = {
  thresholdPercent: number;
  periodStartedAt: string;
  status: string;
  createdAt: string;
};

export type BudgetResponse = {
  budget: BudgetRecord | null;
  notices: BudgetNotice[];
  currency: string;
  costBasis: string;
};

export type UsageBucket = {
  key: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostCents: number;
  userName?: string;
};

export type UsageReport = {
  from: string;
  to: string;
  currency: string;
  costBasis: string;
  totals: {
    requests: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimatedCostCents: number;
  };
  byProvider: UsageBucket[];
  byModel: UsageBucket[];
  byUser: UsageBucket[];
  byDay: UsageBucket[];
};

export type ClientWorkspaceData = {
  client: ClientRecord;
  brand: BrandResponse;
  policy: ModelPolicy | null;
  budget: BudgetResponse;
  usage: UsageReport;
  models: ProviderModel[];
  members: TeamMember[];
};
