'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api/client';
import type { ProviderModel, TeamMember } from '@/lib/api/server';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ClientBrandPanel } from '@/components/clients/ClientBrandPanel';
import { ClientBudgetPanel } from '@/components/clients/ClientBudgetPanel';
import { ClientModelPanel } from '@/components/clients/ClientModelPanel';
import { ClientOverview } from '@/components/clients/ClientOverview';
import { ClientTeamPanel } from '@/components/clients/ClientTeamPanel';
import { ClientUsagePanel } from '@/components/clients/ClientUsagePanel';
import { useActiveClientSwitch } from '@/components/clients/use-active-client';
import { clientActionClass, clientPageClass, clientTitleClass } from '@/components/clients/format';
import { clientPermissions } from '@/components/clients/permissions';
import type {
  BrandResponse,
  BudgetResponse,
  ClientRecord,
  ClientWorkspaceData,
  ModelPolicy,
  UsageReport,
} from '@/components/clients/types';

export function ClientDetail({
  clientId,
  isAdmin,
  currentUserId,
  activeClientId,
}: {
  clientId: string;
  isAdmin: boolean;
  currentUserId: string;
  activeClientId: string | null;
}) {
  const { busy: opening, setActiveClient } = useActiveClientSwitch();
  const [data, setData] = useState<ClientWorkspaceData | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('overview');
  const [brandDirty, setBrandDirty] = useState(false);
  const [discardToken, setDiscardToken] = useState(0);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [busy, setBusy] = useState(false);
  const onDirtyChange = useCallback((dirty: boolean) => setBrandDirty(dirty), []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const [clientResult, brandResult, policyResult, budgetResult, usageResult, modelResult, memberResult] =
        await Promise.all([
          apiFetch<ClientRecord>(`/clients/${clientId}`),
          apiFetch<BrandResponse>(`/clients/${clientId}/brand`),
          apiFetch<ModelPolicy | null>(`/clients/${clientId}/model-policy`),
          apiFetch<BudgetResponse>(`/clients/${clientId}/budget`),
          apiFetch<UsageReport>(`/clients/${clientId}/usage`),
          apiFetch<ProviderModel[]>('/organizations/providers/models'),
          apiFetch<TeamMember[]>('/organizations/members'),
        ]);
      if (cancelled) return;
      if (!clientResult.ok || !brandResult.ok || !policyResult.ok || !budgetResult.ok || !usageResult.ok) {
        setError(
          clientResult.ok
            ? 'Some client details could not be loaded.'
            : clientResult.error,
        );
        return;
      }
      setData({
        client: clientResult.data,
        brand: brandResult.data,
        policy: policyResult.data,
        budget: budgetResult.data,
        usage: usageResult.data,
        models: modelResult.ok ? modelResult.data : [],
        members: memberResult.ok ? memberResult.data : [],
      });
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [clientId]);

  if (!data) {
    return (
      <div className={clientPageClass}>
        {error ? (
          <p role="alert" className="text-sm text-destructive">{error}</p>
        ) : (
          <div className="space-y-3">
            <Skeleton className="h-12 w-64" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
      </div>
    );
  }

  const assignment = data.client.assignments.find((item) => item.userId === currentUserId);
  const access = clientPermissions({
    isOrgAdmin: isAdmin,
    assignmentRole: assignment?.role ?? null,
    archived: data.client.status === 'ARCHIVED',
  });
  const lockedReason = data.client.status === 'ARCHIVED'
    ? 'This client is archived. Restore it to make changes.'
    : 'You have read-only access to this client.';

  function changeTab(next: string) {
    if (brandDirty && next !== 'brand' && !window.confirm('Discard unsaved brand changes?')) return;
    if (brandDirty && next !== 'brand') {
      setBrandDirty(false);
      setDiscardToken((value) => value + 1);
    }
    setTab(next);
  }

  async function setStatus(action: 'archive' | 'restore') {
    setBusy(true);
    const result = await apiFetch<ClientRecord>(`/clients/${clientId}/${action}`, { method: 'POST' });
    setBusy(false);
    setConfirmArchive(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    setData((current) =>
      current ? { ...current, client: { ...current.client, ...result.data, assignments: current.client.assignments } } : current,
    );
    toast.success(action === 'archive' ? 'Client archived' : 'Client restored');
  }

  return (
    <div className={clientPageClass}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className={clientTitleClass}>{data.client.name}</h1>
          <div className="mt-2">
            <Badge variant={data.client.status === 'ACTIVE' ? 'success' : 'secondary'}>
              {data.client.status === 'ACTIVE' ? 'Active' : 'Archived'}
            </Badge>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {activeClientId === clientId ? (
            <Button type="button" variant="secondary" disabled>
              Current workspace
            </Button>
          ) : (
            <Button
              type="button"
              className={clientActionClass}
              disabled={opening}
              onClick={() => void setActiveClient(clientId, { openChat: true })}
            >
              {opening ? 'Opening…' : 'Open workspace'}
            </Button>
          )}
          {access.canArchive ? (
            <Button type="button" variant="secondary" onClick={() => setConfirmArchive(true)}>
              Archive
            </Button>
          ) : null}
        </div>
        {access.canRestore ? (
          <Button type="button" className={clientActionClass} onClick={() => void setStatus('restore')} disabled={busy}>
            Restore
          </Button>
        ) : null}
      </div>
      {data.client.status === 'ARCHIVED' ? (
        <p className="mt-4 rounded-lg border border-white/10 px-3 py-2 text-sm text-[#a1a1aa]">
          This client is archived. History and usage stay available. New chats, uploads, memories, and brand changes are turned off.
        </p>
      ) : null}
      <Tabs value={tab} onValueChange={changeTab} className="mt-6">
        <TabsList className="h-auto w-full justify-start overflow-x-auto">
          {['overview', 'brand', 'models', 'budget', 'usage', 'team'].map((item) => (
            <TabsTrigger key={item} value={item} className="capitalize">
              {item}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="overview">
          <ClientOverview data={data} />
        </TabsContent>
        <TabsContent value="brand" forceMount className={tab === 'brand' ? '' : 'hidden'}>
          <ClientBrandPanel
            key={`brand-${discardToken}-${JSON.stringify(data.brand.kit)}`}
            clientId={clientId}
            brand={data.brand}
            canEdit={access.canEditSettings}
            lockedReason={lockedReason}
            onDirtyChange={onDirtyChange}
            onSaved={(brand) => setData((current) => (current ? { ...current, brand } : current))}
          />
        </TabsContent>
        <TabsContent value="models">
          <ClientModelPanel
            key={`models-${JSON.stringify(data.policy)}`}
            clientId={clientId}
            policy={data.policy}
            models={data.models}
            canEdit={access.canEditSettings}
            lockedReason={lockedReason}
            onSaved={(policy) => setData((current) => (current ? { ...current, policy } : current))}
          />
        </TabsContent>
        <TabsContent value="budget">
          <ClientBudgetPanel
            key={`budget-${data.budget.budget?.monthlyLimitCents ?? 'none'}-${data.budget.budget?.enforcement ?? 'OFF'}-${(data.budget.budget?.warningPercentages ?? []).join(',')}`}
            clientId={clientId}
            budget={data.budget}
            canEdit={access.canEditSettings}
            lockedReason={lockedReason}
            onSaved={(budget) => setData((current) => (current ? { ...current, budget } : current))}
          />
        </TabsContent>
        <TabsContent value="usage">
          <ClientUsagePanel
            clientId={clientId}
            initialUsage={data.usage}
            canExport={access.canExport}
          />
        </TabsContent>
        <TabsContent value="team">
          <ClientTeamPanel
            clientId={clientId}
            client={data.client}
            members={data.members}
            access={access}
            onChanged={(client) => setData((current) => (current ? { ...current, client } : current))}
          />
        </TabsContent>
      </Tabs>
      <AlertDialog open={confirmArchive} onOpenChange={setConfirmArchive}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {data.client.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              History and usage stay available. New chats, uploads, memories, and brand changes stop until the client is restored.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className={clientActionClass} onClick={() => void setStatus('archive')}>
              Archive client
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
