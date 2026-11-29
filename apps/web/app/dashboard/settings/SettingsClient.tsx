'use client';

/* eslint-disable @next/next/no-img-element */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CameraIcon } from 'lucide-react';
import { apiFetch } from '@/lib/api/client';
import {
  changePasswordSchema,
  updateProfileSchema,
} from '@/lib/validations/auth';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type SharingSettings = {
  policy: 'ENABLED' | 'ORGANIZATION_ONLY' | 'DISABLED';
  maxExpiry: 'HOUR' | 'DAY' | 'WEEK' | 'UNLIMITED';
};

type RetentionSettings = {
  conversationRetentionDays: number | null;
  fileRetentionDays: number | null;
};

type RetentionPreview = {
  expiredConversationCount: number;
  expiredFileCount: number;
  conversations: Array<{ id: string; title: string; isArchived: boolean }>;
  files: Array<{ id: string; filename: string }>;
};

type Props = {
  name: string;
  email: string;
  hasAvatar: boolean;
  isAdmin?: boolean;
  sharing?: SharingSettings | null;
  retention?: RetentionSettings | null;
};

const RETENTION_OPTIONS = [
  { value: 'never', label: 'Never' },
  { value: '30', label: '30 days' },
  { value: '60', label: '60 days' },
  { value: '90', label: '90 days' },
  { value: '180', label: '180 days' },
  { value: '365', label: '365 days' },
];

function retentionChoice(days: number | null) {
  return days === null ? 'never' : String(days);
}

function retentionDays(value: string): number | null {
  return value === 'never' ? null : Number(value);
}

function isStricterRetention(current: number | null, next: number | null) {
  if (next === null) return false;
  if (current === null) return true;
  return next < current;
}

const POLICY_OPTIONS: Array<{
  value: SharingSettings['policy'];
  title: string;
  description: string;
}> = [
  {
    value: 'ENABLED',
    title: 'Public links',
    description: 'Members can create links that anyone can open without signing in.',
  },
  {
    value: 'ORGANIZATION_ONLY',
    title: 'Workspace only',
    description: 'Links work for signed-in members of this workspace. They are not public.',
  },
  {
    value: 'DISABLED',
    title: 'Sharing off',
    description: 'Nobody can create or open conversation links, including links that already exist.',
  },
];

const EXPIRY_OPTIONS: Array<{ value: SharingSettings['maxExpiry']; label: string }> = [
  { value: 'HOUR', label: '1 hour' },
  { value: 'DAY', label: '24 hours' },
  { value: 'WEEK', label: '7 days' },
  { value: 'UNLIMITED', label: 'No limit' },
];

function initials(name: string) {
  const letters = name
    .split(' ')
    .map((part) => part.charAt(0))
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return letters || 'U';
}

export function SettingsClient({
  name: initialName,
  email,
  hasAvatar: initialHasAvatar,
  isAdmin = false,
  sharing = null,
  retention = null,
}: Props) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(initialName);
  const [hasAvatar, setHasAvatar] = useState(initialHasAvatar);
  const [avatarVersion, setAvatarVersion] = useState(0);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [policy, setPolicy] = useState<SharingSettings['policy']>(
    sharing?.policy ?? 'ENABLED',
  );
  const [maxExpiry, setMaxExpiry] = useState<SharingSettings['maxExpiry']>(
    sharing?.maxExpiry ?? 'UNLIMITED',
  );
  const [sharingError, setSharingError] = useState('');
  const [sharingMessage, setSharingMessage] = useState('');
  const [conversationDays, setConversationDays] = useState<number | null>(
    retention?.conversationRetentionDays ?? null,
  );
  const [fileDays, setFileDays] = useState<number | null>(
    retention?.fileRetentionDays ?? null,
  );
  const [retentionError, setRetentionError] = useState('');
  const [retentionMessage, setRetentionMessage] = useState('');
  const [previewResult, setPreviewResult] = useState<{
    key: string;
    preview: RetentionPreview | null;
    error: string;
  } | null>(null);
  const retentionStricter = Boolean(
    retention &&
      (isStricterRetention(retention.conversationRetentionDays, conversationDays) ||
        isStricterRetention(retention.fileRetentionDays, fileDays)),
  );
  const previewKey = `${conversationDays ?? 'null'}:${fileDays ?? 'null'}`;
  const shouldPreview = Boolean(retention && isAdmin && retentionStricter);
  const previewMatches = shouldPreview && previewResult?.key === previewKey;
  const preview = previewMatches ? previewResult.preview : null;
  const previewError = previewMatches ? previewResult.error : '';
  const previewLoading = shouldPreview && !previewMatches;
  const [profileMessage, setProfileMessage] = useState('');
  const [profileError, setProfileError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [photoMessage, setPhotoMessage] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [pending, setPending] = useState<
    | 'profile'
    | 'password'
    | 'photo'
    | 'remove-photo'
    | 'sharing'
    | 'retention'
    | null
  >(null);

  useEffect(() => {
    if (!shouldPreview) return;
    let cancelled = false;
    const key = previewKey;
    const params = new URLSearchParams({
      conversationRetentionDays:
        conversationDays === null ? 'null' : String(conversationDays),
      fileRetentionDays: fileDays === null ? 'null' : String(fileDays),
    });
    void apiFetch<RetentionPreview>(
      `/organizations/retention/preview?${params.toString()}`,
    ).then((result) => {
      if (cancelled) return;
      setPreviewResult(
        result.ok
          ? { key, preview: result.data, error: '' }
          : { key, preview: null, error: result.error },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [conversationDays, fileDays, previewKey, shouldPreview]);

  async function saveSharing() {
    setPending('sharing');
    setSharingError('');
    setSharingMessage('');
    const result = await apiFetch('/organizations/sharing', {
      method: 'PATCH',
      body: JSON.stringify({ policy, maxExpiry }),
    }).catch(() => ({ ok: false as const, error: 'Unable to update sharing' }));
    setPending(null);
    if (result.ok) {
      setSharingMessage('Sharing settings saved.');
      router.refresh();
    } else {
      setSharingError(result.error);
    }
  }

  async function saveRetention() {
    if (retentionStricter && (!preview || previewLoading || previewError)) return;
    setPending('retention');
    setRetentionError('');
    setRetentionMessage('');
    const result = await apiFetch('/organizations/retention', {
      method: 'PATCH',
      body: JSON.stringify({
        conversationRetentionDays: conversationDays,
        fileRetentionDays: fileDays,
      }),
    }).catch(() => ({
      ok: false as const,
      error: 'Unable to update retention',
    }));
    setPending(null);
    if (result.ok) {
      setRetentionMessage(
        'Retention settings saved. Expired records are permanently deleted.',
      );
      router.refresh();
    } else {
      setRetentionError(result.error);
    }
  }

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault();
    const parsed = updateProfileSchema.safeParse({ name });
    if (!parsed.success) {
      setProfileError(parsed.error.issues[0]?.message ?? 'Invalid name');
      setProfileMessage('');
      return;
    }
    setPending('profile');
    setProfileError('');
    setProfileMessage('');
    const result = await apiFetch('/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(parsed.data),
    }).catch(() => ({ ok: false as const, error: 'Unable to update profile' }));
    if (result.ok) {
      setName(parsed.data.name);
      setProfileMessage('Profile updated.');
      router.refresh();
    } else {
      setProfileError(result.error);
    }
    setPending(null);
  }

  async function changePassword(event: React.FormEvent) {
    event.preventDefault();
    const parsed = changePasswordSchema.safeParse({
      currentPassword,
      newPassword,
      confirmPassword,
    });
    if (!parsed.success) {
      setPasswordError(parsed.error.issues[0]?.message ?? 'Invalid password');
      return;
    }
    setPending('password');
    setPasswordError('');
    const result = await apiFetch<{ requiresLogin: boolean }>(
      '/auth/change-password',
      {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: parsed.data.currentPassword,
          newPassword: parsed.data.newPassword,
        }),
      },
    ).catch(() => ({ ok: false as const, error: 'Unable to change password' }));
    if (result.ok) {
      router.replace('/login?passwordChanged=1');
      router.refresh();
      return;
    }
    setPasswordError(result.error);
    setPending(null);
  }

  async function uploadPhoto(file: File) {
    setPending('photo');
    setPhotoError('');
    setPhotoMessage('');
    setProfileMessage('');
    const form = new FormData();
    form.append('file', file);
    const result = await apiFetch<{ hasAvatar?: boolean }>(
      '/auth/profile/avatar',
      {
        method: 'POST',
        body: form,
      },
    ).catch(() => ({
      ok: false as const,
      error: 'Unable to upload profile photo',
    }));
    if (result.ok) {
      setHasAvatar(true);
      setAvatarVersion((value) => value + 1);
      setProfileMessage('Profile photo updated.');
      router.refresh();
    } else {
      setPhotoError(result.error);
    }
    setPending(null);
  }

  async function removePhoto() {
    if (!hasAvatar || pending) return;
    setPending('remove-photo');
    setPhotoError('');
    setPhotoMessage('');
    setProfileMessage('');
    const result = await apiFetch('/auth/profile/avatar', {
      method: 'DELETE',
    }).catch(() => ({
      ok: false as const,
      error: 'Unable to remove profile photo',
    }));
    if (result.ok) {
      setHasAvatar(false);
      setAvatarVersion((value) => value + 1);
      setProfileMessage('Profile photo removed.');
      router.refresh();
    } else {
      setPhotoError(result.error);
    }
    setPending(null);
  }

  return (
    <div className="mx-auto w-full max-w-[1118px] px-4 pt-14 pb-10 sm:px-6">
    <form onSubmit={saveProfile}>
      <div className="flex flex-col items-center text-center">
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          className="sr-only"
          aria-label="Upload profile photo"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void uploadPhoto(file);
            event.target.value = '';
          }}
        />
        <button
          type="button"
          aria-label="Profile photo"
          disabled={pending !== null}
          onClick={() => fileRef.current?.click()}
          className="group relative flex size-[88px] items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-2xl font-semibold text-white"
        >
          {hasAvatar ? (
            <img
              src={`/api/auth/profile/avatar?v=${avatarVersion}`}
              alt=""
              className="size-full object-cover"
            />
          ) : (
            <span>{initials(name)}</span>
          )}
          <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">
            <CameraIcon className="size-5" />
          </span>
        </button>
        <h1 className="mt-4 text-[18px] leading-6 font-bold text-white">
          Profile Picture
        </h1>
        <p className="mt-1 text-sm text-[#737373]">
          Update your name and password.
        </p>
        {hasAvatar ? (
          <button
            type="button"
            onClick={() => void removePhoto()}
            disabled={pending !== null}
            className="mt-2 text-sm text-[#a1a1aa] underline-offset-2 hover:text-white hover:underline disabled:opacity-60"
          >
            {pending === 'remove-photo' ? 'Removing…' : 'Remove photo'}
          </button>
        ) : null}
        {photoMessage ? (
          <p className="mt-2 text-sm text-[#a1a1aa]">{photoMessage}</p>
        ) : null}
        {photoError ? (
          <p className="mt-2 text-sm text-destructive">{photoError}</p>
        ) : null}
      </div>

      <section className="mt-12 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
        <h2 className="bg-white/[0.03] px-4 py-3 text-[13px] font-medium text-white">
          Account Information
        </h2>
        <div className="flex items-center justify-between gap-4 px-4 py-2">
          <Label htmlFor="settings-name" className="text-[13px] font-normal text-white">
            Name
          </Label>
          <Input
            id="settings-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-8 max-w-[260px] border-0 bg-transparent px-0 text-right text-[13px] text-[#737373] shadow-none focus-visible:text-white focus-visible:ring-0"
          />
        </div>
        <div className="mx-4 flex items-center justify-between gap-4 border-t border-white/[0.06] py-3.5">
          <span className="text-[13px] text-white">Email</span>
          <span className="truncate text-[13px] text-white">{email}</span>
        </div>
      </section>

      <section className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
        <h2 className="bg-white/[0.03] px-4 py-3 text-[13px] font-medium text-white">
          Account Security
        </h2>
        <div className="flex items-center justify-between gap-4 px-4 py-4">
          <div>
            <p className="text-[13px] text-white">Password</p>
            <p className="mt-0.5 text-xs text-[#5c5c5c]">Set a Unique Password</p>
          </div>
          <Button
            type="button"
            onClick={() => {
              setPasswordError('');
              setPasswordOpen(true);
            }}
            className="h-9 rounded-lg bg-[#2a2a2a] px-4 text-white hover:bg-[#333333]"
          >
            Change Password
          </Button>
        </div>
      </section>

      {profileError ? (
        <p className="mt-4 text-sm text-destructive">{profileError}</p>
      ) : null}
      {profileMessage ? (
        <p className="mt-4 text-sm text-[#d4d4d8]">{profileMessage}</p>
      ) : null}

      <Button
        type="submit"
        disabled={pending !== null}
        className="mt-3 h-9 min-w-[120px] rounded-lg border border-white/10 bg-[#3a3a3a] px-5 text-white hover:bg-[#444444]"
      >
        {pending === 'profile' ? 'Saving…' : 'Save changes'}
      </Button>
    </form>

      {sharing ? (
        <section className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
          <h2 className="bg-white/[0.03] px-4 py-3 text-[13px] font-medium text-white">
            Security & Privacy
          </h2>
          <div className="space-y-4 px-4 py-4">
            <div>
              <p className="text-[13px] text-white">Public sharing</p>
              <p className="mt-0.5 text-xs text-[#5c5c5c]">
                Controls who can open a conversation link. Existing links follow this
                setting immediately.
              </p>
            </div>
            <fieldset className="space-y-2" disabled={!isAdmin || pending !== null}>
              <legend className="sr-only">Public sharing</legend>
              {POLICY_OPTIONS.map((option) => (
                <label
                  key={option.value}
                  className="flex cursor-pointer gap-3 rounded-lg border border-white/10 px-3 py-3"
                >
                  <input
                    type="radio"
                    name="public-sharing"
                    className="mt-1"
                    checked={policy === option.value}
                    onChange={() => setPolicy(option.value)}
                  />
                  <span>
                    <span className="block text-[13px] text-white">{option.title}</span>
                    <span className="mt-0.5 block text-xs text-[#5c5c5c]">
                      {option.description}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            <label className="block text-[13px] text-white">
              Maximum link lifetime
              <select
                aria-label="Maximum link lifetime"
                disabled={!isAdmin || pending !== null || policy === 'DISABLED'}
                value={maxExpiry}
                onChange={(event) =>
                  setMaxExpiry(event.target.value as SharingSettings['maxExpiry'])
                }
                className="mt-2 h-9 w-full rounded-lg border border-white/10 bg-[#161616] px-3 text-[13px] text-white"
              >
                {EXPIRY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {sharingError ? (
              <p className="text-sm text-destructive">{sharingError}</p>
            ) : null}
            {sharingMessage ? (
              <p className="text-sm text-[#d4d4d8]">{sharingMessage}</p>
            ) : null}
            {isAdmin ? (
              <Button
                type="button"
                disabled={pending !== null}
                onClick={() => void saveSharing()}
                className="h-9 rounded-lg border border-white/10 bg-[#3a3a3a] px-5 text-white hover:bg-[#444444]"
              >
                {pending === 'sharing' ? 'Saving…' : 'Save sharing settings'}
              </Button>
            ) : (
              <p className="text-xs text-[#5c5c5c]">
                Only an admin can change these settings.
              </p>
            )}
          </div>
        </section>
      ) : null}

      {retention ? (
        <section className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
          <h2 className="bg-white/[0.03] px-4 py-3 text-[13px] font-medium text-white">
            Data retention
          </h2>
          <div className="space-y-4 px-4 py-4">
            <p className="text-xs text-[#5c5c5c]">
              Expired conversations and uploaded files are permanently deleted.
              Saved memories are kept. Archiving a conversation does not delete it.
            </p>
            <label className="block text-[13px] text-white">
              Conversation retention
              <select
                aria-label="Conversation retention"
                disabled={!isAdmin || pending !== null}
                value={retentionChoice(conversationDays)}
                onChange={(event) =>
                  setConversationDays(retentionDays(event.target.value))
                }
                className="mt-2 h-9 w-full rounded-lg border border-white/10 bg-[#161616] px-3 text-[13px] text-white"
              >
                {RETENTION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[13px] text-white">
              Uploaded file retention
              <select
                aria-label="Uploaded file retention"
                disabled={!isAdmin || pending !== null}
                value={retentionChoice(fileDays)}
                onChange={(event) => setFileDays(retentionDays(event.target.value))}
                className="mt-2 h-9 w-full rounded-lg border border-white/10 bg-[#161616] px-3 text-[13px] text-white"
              >
                {RETENTION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {previewLoading ? (
              <p className="text-xs text-[#5c5c5c]">Checking what would be deleted…</p>
            ) : null}
            {preview ? (
              <div className="rounded-lg border border-white/10 px-3 py-3 text-xs text-[#d4d4d8]">
                <p>
                  Saving this shorter period permanently deletes{' '}
                  {preview.expiredConversationCount} conversations and{' '}
                  {preview.expiredFileCount} files.
                </p>
                {preview.conversations.length > 0 ? (
                  <ul className="mt-2 list-disc pl-4">
                    {preview.conversations.map((conversation) => (
                      <li key={conversation.id}>
                        {conversation.title}
                        {conversation.isArchived ? ' (archived)' : ''}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {preview.files.length > 0 ? (
                  <ul className="mt-2 list-disc pl-4">
                    {preview.files.map((file) => (
                      <li key={file.id}>{file.filename}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {previewError ? (
              <p className="text-sm text-destructive">{previewError}</p>
            ) : null}
            {retentionError ? (
              <p className="text-sm text-destructive">{retentionError}</p>
            ) : null}
            {retentionMessage ? (
              <p className="text-sm text-[#d4d4d8]">{retentionMessage}</p>
            ) : null}
            {isAdmin ? (
              <Button
                type="button"
                disabled={
                  pending !== null ||
                  previewLoading ||
                  (retentionStricter && (!preview || Boolean(previewError)))
                }
                onClick={() => void saveRetention()}
                className="h-9 rounded-lg border border-white/10 bg-[#3a3a3a] px-5 text-white hover:bg-[#444444]"
              >
                {pending === 'retention'
                  ? 'Saving…'
                  : retentionStricter
                    ? 'Save and permanently delete'
                    : 'Save retention settings'}
              </Button>
            ) : (
              <p className="text-xs text-[#5c5c5c]">
                Only an admin can change these settings.
              </p>
            )}
          </div>
        </section>
      ) : null}

      <Dialog open={passwordOpen} onOpenChange={setPasswordOpen}>
        <DialogContent
          className="border-white/10 bg-[#161616] sm:max-w-[420px]"
          style={{ backgroundColor: '#161616' }}
        >
          <DialogHeader>
            <DialogTitle className="text-white">Change Password</DialogTitle>
            <DialogDescription className="text-[#a1a1aa]">
              Changing your password signs you out of every session.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={changePassword}>
            <div className="space-y-1.5">
              <Label htmlFor="current-password">Current password</Label>
              <Input
                id="current-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                className="border-white/10 bg-transparent"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-password">New password</Label>
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                className="border-white/10 bg-transparent"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm-password">Confirm new password</Label>
              <Input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                className="border-white/10 bg-transparent"
              />
            </div>
            {passwordError ? (
              <p className="text-sm text-destructive">{passwordError}</p>
            ) : null}
            <Button
              type="submit"
              disabled={pending !== null}
              className="h-9 rounded-lg bg-white px-4 text-[#111111] hover:bg-white/90"
            >
              {pending === 'password' ? 'Changing…' : 'Change Password'}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}