'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { DisabledControl } from './DisabledControl';
import { clientActionClass, clientFieldClass, formatCents } from './format';
import type { BudgetRecord, BudgetResponse } from './types';

export function ClientBudgetPanel({
  clientId,
  budget,
  canEdit,
  lockedReason,
  onSaved,
}: {
  clientId: string;
  budget: BudgetResponse;
  canEdit: boolean;
  lockedReason: string;
  onSaved: (budget: BudgetResponse) => void;
}) {
  const record = budget.budget;
  const [dollars, setDollars] = useState(dollarsFromCents(record?.monthlyLimitCents));
  const [enforcement, setEnforcement] = useState<BudgetRecord['enforcement']>(record?.enforcement ?? 'OFF');
  const [thresholds, setThresholds] = useState((record?.warningPercentages ?? [80, 100]).join(', '));
  const [saving, setSaving] = useState(false);

  async function save() {
    const monthlyLimitCents = dollars.trim() ? Math.round(Number(dollars) * 100) : null;
    if (dollars.trim() && (!Number.isFinite(monthlyLimitCents) || (monthlyLimitCents ?? 0) < 0)) {
      toast.error('Enter a monthly limit in US dollars');
      return;
    }
    const warningPercentages = thresholds
      .split(',')
      .map((item) => Number(item.trim()))
      .filter((value) => Number.isInteger(value) && value > 0 && value <= 100);
    setSaving(true);
    const result = await apiFetch<BudgetRecord>(`/clients/${clientId}/budget`, {
      method: 'PUT',
      body: JSON.stringify({ monthlyLimitCents, enforcement, warningPercentages }),
    });
    setSaving(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    onSaved({ ...budget, budget: result.data });
    toast.success('Budget saved');
  }

  const limit = record?.monthlyLimitCents ?? null;
  const spent = record?.spentCents ?? 0;
  const showProgress = enforcement !== 'OFF' && limit != null && limit > 0;
  const ratio = showProgress ? spent / limit : 0;
  const remaining = showProgress ? limit - spent : null;

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Budget</CardTitle>
        <CardDescription>
          Figures are catalog estimates in USD, not invoices. If a provider omits usage, the recorded cost can be lower than the real cost. A hard limit blocks new requests when the estimate would pass the cap, and it cannot promise a ceiling for usage the provider does not report.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex max-w-xl flex-col gap-4">
        <div>
          <p className="text-sm text-[#a1a1aa]">Recorded this UTC month</p>
          <p className="text-2xl font-semibold text-white">{formatCents(spent)}</p>
          <p className="mt-1 text-xs text-[#a1a1aa]">
            Resets at the start of the next UTC month
            {record?.periodStartedAt
              ? `, current period from ${new Date(record.periodStartedAt).toLocaleDateString('en-US', { timeZone: 'UTC' })}`
              : ''}
            .
          </p>
        </div>
        {showProgress ? (
          <div>
            <Progress value={Math.min(100, Math.round(ratio * 100))} indicatorClassName="bg-white" />
            <p className="mt-2 text-sm text-[#a1a1aa]">
              {ratio > 1
                ? `Recorded estimate is ${formatCents(spent - (limit ?? 0))} above the ${formatCents(limit ?? 0)} limit.`
                : `${formatCents(remaining ?? 0)} remaining of ${formatCents(limit ?? 0)}.`}
            </p>
          </div>
        ) : (
          <p className="text-sm text-[#a1a1aa]">
            {enforcement === 'OFF'
              ? 'Enforcement is off, so this limit does not block requests.'
              : 'Set a monthly limit to see remaining budget.'}
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="budget-limit">Monthly limit (USD)</Label>
            <Input
              id="budget-limit"
              className={clientFieldClass}
              inputMode="decimal"
              disabled={!canEdit}
              value={dollars}
              placeholder="No limit"
              onChange={(event) => setDollars(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Enforcement</Label>
            <Select
              value={enforcement}
              onValueChange={(value) => setEnforcement(value as BudgetRecord['enforcement'])}
              disabled={!canEdit}
            >
              <SelectTrigger aria-label="Enforcement" className={clientFieldClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="OFF">Off</SelectItem>
                <SelectItem value="SOFT">Soft</SelectItem>
                <SelectItem value="HARD">Hard</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="budget-thresholds">Warning thresholds (%)</Label>
          <Input
            id="budget-thresholds"
            className={clientFieldClass}
            disabled={!canEdit}
            value={thresholds}
            onChange={(event) => setThresholds(event.target.value)}
            placeholder="80, 100"
          />
          <p className="text-xs text-[#a1a1aa]">Comma-separated. Each threshold is emailed once per UTC month.</p>
        </div>
        {budget.notices.length > 0 ? (
          <ul className="text-sm text-[#a1a1aa]">
            {budget.notices.map((notice) => (
              <li key={`${notice.thresholdPercent}-${notice.createdAt}`}>
                {notice.thresholdPercent}% · {notice.status} · {new Date(notice.createdAt).toLocaleDateString('en-US')}
              </li>
            ))}
          </ul>
        ) : null}
        <DisabledControl disabled={!canEdit} reason={lockedReason}>
          <Button type="button" className={clientActionClass} onClick={() => void save()} disabled={!canEdit || saving}>
            {saving ? 'Saving…' : 'Save budget'}
          </Button>
        </DisabledControl>
      </CardContent>
    </Card>
  );
}

function dollarsFromCents(cents: number | null | undefined) {
  if (cents == null) return '';
  return (cents / 100).toFixed(2);
}
