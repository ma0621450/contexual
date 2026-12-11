'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { apiFetch, downloadCsv } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatCents, formatCount } from './format';

type Row = {
  clientId: string | null;
  clientName: string;
  requests: number;
  totalTokens: number;
  estimatedCostCents: number;
};

export function ClientUsageComparison() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void apiFetch<{ rows: Row[]; costBasis: string }>('/organizations/client-usage').then(
      (result) => {
        if (cancelled) return;
        if (!result.ok) {
          setError(result.error);
          setRows([]);
          return;
        }
        setRows(result.data.rows);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  async function exportCsv() {
    setExporting(true);
    const result = await downloadCsv('/organizations/client-usage.csv', 'client-usage.csv');
    setExporting(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    toast.success(result.data.mode === 'queued' ? 'Export queued' : 'Export downloaded');
  }

  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium text-white">Client comparison</h2>
          <p className="mt-1 max-w-2xl text-sm text-[#a1a1aa]">
            Catalog estimates in USD for the current UTC month. These are not invoices. Usage without a client stays in the organization workspace.
          </p>
        </div>
        <Button type="button" variant="secondary" onClick={() => void exportCsv()} disabled={exporting}>
          {exporting ? 'Exporting…' : 'Export CSV'}
        </Button>
      </div>
      {error ? <p className="mt-3 text-sm text-destructive">{error}</p> : null}
      {rows === null ? (
        <Skeleton className="mt-4 h-24 w-full" />
      ) : (
        <div className="mt-4 overflow-hidden rounded-xl border border-white/10">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Workspace</TableHead>
                <TableHead>Requests</TableHead>
                <TableHead>Tokens</TableHead>
                <TableHead>Estimated cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.clientId ?? 'organization'}>
                  <TableCell>{row.clientName}</TableCell>
                  <TableCell>{formatCount(row.requests)}</TableCell>
                  <TableCell>{formatCount(row.totalTokens)}</TableCell>
                  <TableCell>{formatCents(row.estimatedCostCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
