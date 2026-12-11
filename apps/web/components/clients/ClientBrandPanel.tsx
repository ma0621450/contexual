'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { DisabledControl } from './DisabledControl';
import { clientActionClass, clientFieldClass } from './format';
import type { BrandAsset, BrandKit, BrandResponse } from './types';

const emptyKit: BrandKit = {
  displayName: '',
  website: '',
  description: '',
  primaryColor: '',
  secondaryColor: '',
  typeface: '',
  tone: '',
  writingStyle: '',
  preferredVocabulary: '',
  phrasesToAvoid: '',
  audience: '',
  customInstructions: '',
  goodExamples: '',
};

const voiceLimits: Record<string, number> = {
  tone: 2000,
  writingStyle: 2000,
  preferredVocabulary: 2000,
  phrasesToAvoid: 2000,
  audience: 2000,
  customInstructions: 8000,
  goodExamples: 8000,
};

function kitValues(kit: BrandKit | null): BrandKit {
  return { ...emptyKit, ...(kit ?? {}) };
}

export function ClientBrandPanel({
  clientId,
  brand,
  canEdit,
  lockedReason,
  onSaved,
  onDirtyChange,
}: {
  clientId: string;
  brand: BrandResponse;
  canEdit: boolean;
  lockedReason: string;
  onSaved: (brand: BrandResponse) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [form, setForm] = useState<BrandKit>(() => kitValues(brand.kit));
  const [assets, setAssets] = useState<BrandAsset[]>(brand.assets);
  const [kind, setKind] = useState<BrandAsset['kind']>('LOGO');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const saved = useMemo(() => JSON.stringify(kitValues(brand.kit)), [brand.kit]);
  const dirty = JSON.stringify(form) !== saved;

  useEffect(() => {
    if (!dirty) return;
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [dirty]);

  function setField(field: keyof BrandKit, value: string) {
    const next = { ...form, [field]: value };
    setForm(next);
    onDirtyChange(JSON.stringify(next) !== saved);
  }

  async function save() {
    const primary = form.primaryColor?.trim() ?? '';
    const secondary = form.secondaryColor?.trim() ?? '';
    if ((primary && !/^#[0-9A-Fa-f]{6}$/.test(primary)) || (secondary && !/^#[0-9A-Fa-f]{6}$/.test(secondary))) {
      toast.error('Colors must look like #112233');
      return;
    }
    setSaving(true);
    const result = await apiFetch(`/clients/${clientId}/brand`, {
      method: 'PUT',
      body: JSON.stringify(form),
    });
    setSaving(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    const next = { kit: form, assets };
    onDirtyChange(false);
    onSaved(next);
    toast.success('Brand saved');
  }

  async function upload(file: File) {
    setUploading(true);
    const body = new FormData();
    body.append('file', file);
    body.append('kind', kind);
    const result = await apiFetch(`/clients/${clientId}/assets`, { method: 'POST', body });
    setUploading(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    const refreshed = await apiFetch<BrandResponse>(`/clients/${clientId}/brand`);
    if (refreshed.ok) {
      setAssets(refreshed.data.assets);
      onSaved({ kit: brand.kit, assets: refreshed.data.assets });
    }
    toast.success('Asset added');
  }

  const previewName = form.displayName?.trim() || 'Brand name';
  const primary = /^#[0-9A-Fa-f]{6}$/.test(form.primaryColor ?? '') ? form.primaryColor : '#ffffff';
  const secondary = /^#[0-9A-Fa-f]{6}$/.test(form.secondaryColor ?? '') ? form.secondaryColor : '#141519';

  return (
    <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Brand identity</CardTitle>
            <CardDescription>Name, colors, and typeface used in this client workspace.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Field label="Display name" htmlFor="brand-name">
              <Input id="brand-name" className={clientFieldClass} disabled={!canEdit} value={form.displayName ?? ''} maxLength={200} onChange={(event) => setField('displayName', event.target.value)} />
            </Field>
            <Field label="Website" htmlFor="brand-website">
              <Input id="brand-website" className={clientFieldClass} disabled={!canEdit} value={form.website ?? ''} maxLength={2000} onChange={(event) => setField('website', event.target.value)} />
            </Field>
            <Field label="Description" htmlFor="brand-description" className="sm:col-span-2">
              <Textarea id="brand-description" className={clientFieldClass} disabled={!canEdit} value={form.description ?? ''} maxLength={2000} onChange={(event) => setField('description', event.target.value)} />
            </Field>
            <ColorField label="Primary color" value={form.primaryColor ?? ''} disabled={!canEdit} onChange={(value) => setField('primaryColor', value)} />
            <ColorField label="Secondary color" value={form.secondaryColor ?? ''} disabled={!canEdit} onChange={(value) => setField('secondaryColor', value)} />
            <Field label="Typeface" htmlFor="brand-typeface" className="sm:col-span-2">
              <Input id="brand-typeface" className={clientFieldClass} disabled={!canEdit} value={form.typeface ?? ''} maxLength={2000} onChange={(event) => setField('typeface', event.target.value)} />
            </Field>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Brand voice</CardTitle>
            <CardDescription>Guidance for how this client should sound. It cannot override platform safety.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            {(['tone', 'writingStyle', 'preferredVocabulary', 'phrasesToAvoid', 'audience'] as const).map((field) => (
              <CountedField
                key={field}
                id={field}
                label={labelFor(field)}
                value={form[field] ?? ''}
                max={voiceLimits[field]}
                disabled={!canEdit}
                onChange={(value) => setField(field, value)}
              />
            ))}
            <CountedField
              id="customInstructions"
              label="Custom instructions"
              value={form.customInstructions ?? ''}
              max={8000}
              disabled={!canEdit}
              multiline
              onChange={(value) => setField('customInstructions', value)}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Reference examples</CardTitle>
            <CardDescription>Example copy and files. Uploaded text is treated as untrusted reference material.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <CountedField
              id="goodExamples"
              label="Good-example text"
              value={form.goodExamples ?? ''}
              max={8000}
              disabled={!canEdit}
              multiline
              onChange={(value) => setField('goodExamples', value)}
            />
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex flex-col gap-1.5">
                <Label>Asset kind</Label>
                <Select value={kind} onValueChange={(value) => setKind(value as BrandAsset['kind'])} disabled={!canEdit}>
                  <SelectTrigger aria-label="Asset kind" className={`w-44 ${clientFieldClass}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="LOGO">Logo</SelectItem>
                    <SelectItem value="GUIDELINE">Guidelines</SelectItem>
                    <SelectItem value="REFERENCE">Reference</SelectItem>
                    <SelectItem value="OTHER">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <DisabledControl disabled={!canEdit} reason={lockedReason}>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!canEdit || uploading}
                  onClick={() => fileRef.current?.click()}
                >
                  {uploading ? 'Uploading…' : 'Upload asset'}
                </Button>
              </DisabledControl>
              <input
                ref={fileRef}
                type="file"
                className="sr-only"
                aria-label="Upload brand asset"
                disabled={!canEdit || uploading}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void upload(file);
                  event.target.value = '';
                }}
              />
            </div>
            {assets.length === 0 ? (
              <p className="text-sm text-[#a1a1aa]">No logo, guideline, or reference files yet.</p>
            ) : (
              <ul className="divide-y divide-white/10 text-sm">
                {assets.map((asset) => (
                  <li key={asset.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="truncate text-white">{asset.file.filename}</span>
                    <span className="text-[#a1a1aa]">{asset.kind}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <DisabledControl disabled={!canEdit} reason={lockedReason}>
          <Button type="button" className={clientActionClass} onClick={() => void save()} disabled={!canEdit || saving || !dirty}>
            {saving ? 'Saving…' : 'Save brand'}
          </Button>
        </DisabledControl>
      </div>
      <Card className="h-fit">
        <CardHeader>
          <CardTitle>Preview</CardTitle>
          <CardDescription>How the selected colors and typeface read together.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-hidden rounded-lg border border-white/10" style={{ background: secondary ?? '#141519' }}>
            <div className="h-2" style={{ background: primary ?? '#ffffff' }} />
            <div className="p-4" style={{ fontFamily: form.typeface?.trim() || 'inherit' }}>
              <p className="text-lg font-semibold text-white">{previewName}</p>
              <p className="mt-1 text-sm text-[#a1a1aa]">{form.tone?.trim() || 'Tone appears here.'}</p>
              <span
                className="mt-4 inline-flex rounded-md px-3 py-1 text-sm"
                style={{ background: primary ?? '#ffffff', color: inkOn(primary ?? '#ffffff') }}
              >
                Sample
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function inkOn(hex: string) {
  const value = hex.replace('#', '');
  const red = Number.parseInt(value.slice(0, 2), 16);
  const green = Number.parseInt(value.slice(2, 4), 16);
  const blue = Number.parseInt(value.slice(4, 6), 16);
  const luminance = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
  return luminance > 0.62 ? '#111111' : '#ffffff';
}

function labelFor(field: string) {
  if (field === 'writingStyle') return 'Writing style';
  if (field === 'preferredVocabulary') return 'Preferred vocabulary';
  if (field === 'phrasesToAvoid') return 'Phrases to avoid';
  if (field === 'audience') return 'Target audience';
  return 'Tone';
}

function Field({
  label,
  htmlFor,
  className,
  children,
}: {
  label: string;
  htmlFor: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className ? `flex flex-col gap-1.5 ${className}` : 'flex flex-col gap-1.5'}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

function CountedField({
  id,
  label,
  value,
  max,
  disabled,
  multiline,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  max: number;
  disabled: boolean;
  multiline?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label} htmlFor={id}>
      {multiline ? (
        <Textarea id={id} className={clientFieldClass} disabled={disabled} value={value} maxLength={max} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <Input id={id} className={clientFieldClass} disabled={disabled} value={value} maxLength={max} onChange={(event) => onChange(event.target.value)} />
      )}
      <span className="text-xs text-[#a1a1aa]">{value.length}/{max}</span>
    </Field>
  );
}

function ColorField({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const picker = /^#[0-9A-Fa-f]{6}$/.test(value) ? value : '#ffffff';
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{label}</Label>
      <div className="flex gap-2">
        <input
          type="color"
          aria-label={`${label} picker`}
          disabled={disabled}
          value={picker}
          onChange={(event) => onChange(event.target.value)}
          className="h-9 w-12 cursor-pointer rounded-md border border-white/10 bg-transparent disabled:cursor-not-allowed"
        />
        <Input
          className={clientFieldClass}
          aria-label={`${label} hex`}
          disabled={disabled}
          value={value}
          maxLength={7}
          placeholder="#112233"
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    </div>
  );
}
