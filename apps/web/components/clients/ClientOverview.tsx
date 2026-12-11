import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatCents, formatCount, roleLabel } from './format';
import type { ClientWorkspaceData } from './types';

const brandFields = [
  'displayName',
  'website',
  'description',
  'primaryColor',
  'secondaryColor',
  'typeface',
  'tone',
  'writingStyle',
  'audience',
  'customInstructions',
] as const;

export function ClientOverview({ data }: { data: ClientWorkspaceData }) {
  const { client, brand, policy, budget, usage } = data;
  const kit = brand.kit;
  const filled = kit
    ? brandFields.filter((field) => Boolean(kit[field]?.trim())).length
    : 0;
  const limit = budget.budget?.monthlyLimitCents;
  const spent = budget.budget?.spentCents ?? 0;
  const inherited = !policy || policy.allowedModelIds.length === 0;

  return (
    <div className="mt-6 grid gap-3 sm:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Workspace</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-[#a1a1aa]">
          <p className="text-white">{client.description || 'No description yet.'}</p>
          <p className="mt-3">Reference {client.referenceCode || '—'}</p>
          <div className="mt-3">
            <Badge variant={client.status === 'ACTIVE' ? 'success' : 'secondary'}>
              {client.status === 'ACTIVE' ? 'Active' : 'Archived'}
            </Badge>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Team</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          {client.assignments.length === 0 ? (
            <p className="text-[#a1a1aa]">No one is assigned yet.</p>
          ) : (
            <ul className="space-y-2">
              {client.assignments.map((assignment) => (
                <li key={assignment.userId} className="flex items-center justify-between gap-3">
                  <span className="truncate text-white">{assignment.user.name}</span>
                  <Badge variant="outline">{roleLabel(assignment.role)}</Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Brand and models</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-[#a1a1aa]">
          <p>
            Brand fields filled {filled} of {brandFields.length}. Assets {brand.assets.length}.
          </p>
          <p>
            {inherited
              ? 'Models inherit the organization catalog.'
              : `${policy.allowedModelIds.length} models allowed${policy.defaultModel ? `, default ${policy.defaultModel}` : ''}.`}
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">This UTC month</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-[#a1a1aa]">
          <p className="text-white">
            {formatCount(usage.totals.requests)} requests · {formatCents(usage.totals.estimatedCostCents)}
          </p>
          <p>
            Budget {limit == null ? 'not set' : formatCents(limit)} · recorded {formatCents(spent)}
          </p>
          <p>Catalog estimate, not an invoice.</p>
        </CardContent>
      </Card>
    </div>
  );
}
