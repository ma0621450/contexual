'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { apiFetch, downloadCsv } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { clientFieldClass, formatCents, formatCount, formatDay } from './format';
import type { UsageBucket, UsageReport } from './types';

export function ClientUsagePanel({
  clientId,
  initialUsage,
  canExport,
}: {
  clientId: string;
  initialUsage: UsageReport;
  canExport: boolean;
}) {
  const [usage, setUsage] = useState(initialUsage);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  async function applyRange() {
    if ((from && !to) || (!from && to)) {
      toast.error('Choose both a start and an end date');
      return;
    }
    setLoading(true);
    const params = new URLSearchParams();
    if (from && to) {
      params.set('from', `${from}T00:00:00.000Z`);
      params.set('to', exclusiveEnd(to));
    }
    const result = await apiFetch<UsageReport>(`/clients/${clientId}/usage?${params.toString()}`);
    setLoading(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    setUsage(result.data);
  }

  async function exportCsv() {
    setExporting(true);
    const params = new URLSearchParams();
    if (from && to) {
      params.set('from', `${from}T00:00:00.000Z`);
      params.set('to', exclusiveEnd(to));
    }
    const result = await downloadCsv(
      `/clients/${clientId}/usage.csv?${params.toString()}`,
      'client-usage.csv',
    );
    setExporting(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    toast.success(result.data.mode === 'queued' ? 'Export queued' : 'Export downloaded');
  }

  const peak = Math.max(1, ...usage.byDay.map((row) => row.estimatedCostCents));

  return (
    <div className="mt-6 flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="usage-from">From</Label>
          <Input id="usage-from" className={clientFieldClass} type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="usage-to">To</Label>
          <Input id="usage-to" className={clientFieldClass} type="date" value={to} onChange={(event) => setTo(event.target.value)} />
        </div>
        <Button type="button" variant="secondary" onClick={() => void applyRange()} disabled={loading}>
          {loading ? 'Loading…' : 'Apply'}
        </Button>
        {canExport ? (
          <Button type="button" variant="secondary" onClick={() => void exportCsv()} disabled={exporting}>
            {exporting ? 'Exporting…' : 'Export CSV'}
          </Button>
        ) : null}
      </div>
      <p className="text-sm text-[#a1a1aa]">
        Estimated cost is a catalog estimate in USD, not an invoice. Empty days mean no recorded requests.
      </p>
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Requests" value={formatCount(usage.totals.requests)} />
        <Stat label="Input tokens" value={formatCount(usage.totals.promptTokens)} />
        <Stat label="Output tokens" value={formatCount(usage.totals.completionTokens)} />
        <Stat label="Estimated cost" value={formatCents(usage.totals.estimatedCostCents)} />
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Daily estimated cost</CardTitle>
        </CardHeader>
        <CardContent>
          {usage.byDay.length === 0 ? (
            <p className="text-sm text-[#a1a1aa]">No usage in this period.</p>
          ) : (
            <ul className="space-y-2">
              {[...usage.byDay].sort((a, b) => a.key.localeCompare(b.key)).map((row) => (
                <li key={row.key} className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-3 text-sm">
                  <span className="text-[#a1a1aa]">{formatDay(row.key)}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-muted">
                    <span
                      className="block h-full bg-white"
                      style={{ width: `${Math.max(4, (row.estimatedCostCents / peak) * 100)}%` }}
                    />
                  </span>
                  <span className="text-white">{formatCents(row.estimatedCostCents)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <UsageTable title="By model" rows={usage.byModel} label="Model" expanded={expanded === 'model'} onToggle={() => setExpanded(expanded === 'model' ? null : 'model')} />
      <UsageTable title="By provider" rows={usage.byProvider} label="Provider" expanded={expanded === 'provider'} onToggle={() => setExpanded(expanded === 'provider' ? null : 'provider')} />
      <UsageTable title="By team member" rows={usage.byUser} label="Member" name={(row) => row.userName || row.key} expanded={expanded === 'user'} onToggle={() => setExpanded(expanded === 'user' ? null : 'user')} />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardHeader className="pb-0">
        <CardTitle className="text-sm font-medium text-[#a1a1aa]">{label}</CardTitle>
      </CardHeader>
      <CardContent className="text-xl font-semibold text-white">{value}</CardContent>
    </Card>
  );
}

function UsageTable({
  title,
  rows,
  label,
  name,
  expanded,
  onToggle,
}: {
  title: string;
  rows: UsageBucket[];
  label: string;
  name?: (row: UsageBucket) => string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const sorted = [...rows].sort((a, b) => b.estimatedCostCents - a.estimatedCostCents);
  const visible = expanded ? sorted : sorted.slice(0, 8);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {sorted.length === 0 ? (
          <p className="text-sm text-[#a1a1aa]">Nothing recorded for this breakdown.</p>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{label}</TableHead>
                  <TableHead>Requests</TableHead>
                  <TableHead>Tokens</TableHead>
                  <TableHead>Estimated cost</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell>{name ? name(row) : row.key}</TableCell>
                    <TableCell>{formatCount(row.requests)}</TableCell>
                    <TableCell>{formatCount(row.totalTokens)}</TableCell>
                    <TableCell>{formatCents(row.estimatedCostCents)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {sorted.length > 8 ? (
              <Button type="button" variant="ghost" className="mt-2" onClick={onToggle}>
                {expanded ? 'Show less' : `Show all ${sorted.length}`}
              </Button>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function exclusiveEnd(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, (month ?? 1) - 1, (day ?? 1) + 1)).toISOString();
}
