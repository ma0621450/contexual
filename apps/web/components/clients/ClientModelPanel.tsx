'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api/client';
import type { ProviderModel } from '@/lib/api/server';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { DisabledControl } from './DisabledControl';
import { clientActionClass, clientFieldClass } from './format';
import type { ModelPolicy } from './types';

export function ClientModelPanel({
  clientId,
  policy,
  models,
  canEdit,
  lockedReason,
  onSaved,
}: {
  clientId: string;
  policy: ModelPolicy | null;
  models: ProviderModel[];
  canEdit: boolean;
  lockedReason: string;
  onSaved: (policy: ModelPolicy) => void;
}) {
  const [allowed, setAllowed] = useState<string[]>(policy?.allowedModelIds ?? []);
  const [defaultModel, setDefaultModel] = useState(policy?.defaultModel ?? '');
  const [saving, setSaving] = useState(false);

  function toggle(id: string) {
    setAllowed((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      if (!next.includes(defaultModel)) setDefaultModel('');
      return next;
    });
  }

  async function save() {
    setSaving(true);
    const result = await apiFetch<ModelPolicy>(`/clients/${clientId}/model-policy`, {
      method: 'PUT',
      body: JSON.stringify({
        allowedModelIds: allowed,
        defaultModel: defaultModel || null,
      }),
    });
    setSaving(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    onSaved(result.data);
    toast.success('Model policy saved');
  }

  const choices = allowed.length > 0 ? models.filter((model) => allowed.includes(model.id)) : models;

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Models</CardTitle>
        <CardDescription>
          Organization providers decide which models exist. This page only restricts which of those models this client may use. API keys stay on the Providers page.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {models.length === 0 ? (
          <p className="text-sm text-[#a1a1aa]">
            No organization models are available. Connect a provider before restricting this client.
          </p>
        ) : (
          <ul className="divide-y divide-white/10">
            {models.map((model) => {
              const checked = allowed.includes(model.id);
              return (
                <li key={model.id} className="flex items-center justify-between gap-3 py-2">
                  <label className="flex min-w-0 items-center gap-3 text-sm text-white">
                    <input
                      className="accent-white"
                      type="checkbox"
                      checked={checked}
                      disabled={!canEdit}
                      onChange={() => toggle(model.id)}
                    />
                    <span className="truncate">
                      {model.label}
                      <span className="ml-2 text-[#a1a1aa]">{model.provider}</span>
                    </span>
                  </label>
                  {model.isDefault ? (
                    <span className="text-xs text-[#a1a1aa]">Organization default</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-sm text-[#a1a1aa]">
          {allowed.length === 0
            ? 'No client allowlist is set, so this client inherits the organization models.'
            : `${allowed.length} model${allowed.length === 1 ? '' : 's'} allowed for this client.`}
        </p>
        <div className="flex max-w-sm flex-col gap-1.5">
          <Label>Default model</Label>
          <Select
            value={defaultModel || 'inherit'}
            onValueChange={(value) => setDefaultModel(value === 'inherit' ? '' : value)}
            disabled={!canEdit}
          >
            <SelectTrigger aria-label="Default model" className={clientFieldClass}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="inherit">Use the organization default</SelectItem>
              {choices.map((model) => (
                <SelectItem key={model.id} value={model.id}>
                  {model.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DisabledControl disabled={!canEdit} reason={lockedReason}>
          <Button type="button" className={clientActionClass} onClick={() => void save()} disabled={!canEdit || saving}>
            {saving ? 'Saving…' : 'Save models'}
          </Button>
        </DisabledControl>
      </CardContent>
    </Card>
  );
}
