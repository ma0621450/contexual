'use client';

/* eslint-disable @next/next/no-img-element */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CameraIcon } from 'lucide-react';
import { apiFetch } from '@/lib/api/client';
import {
  mfaLoginPath,
  recoveryCodesDocument,
  type MfaLoginResponse,
} from '@/lib/auth/mfa';
import {
  changePasswordSchema,
  updateProfileSchema,
} from '@/lib/validations/auth';
import { OrganizationMfaEnforcement } from '@/components/dashboard/OrganizationMfaEnforcement';
import { DomainAccessCard } from '@/components/organization/DomainAccessCard';
import {
  DomainManagementSection,
  type OrganizationDomainView,
} from '@/components/organization/DomainManagementSection';
import type { OrganizationMfaAction } from '@/lib/auth/organization-mfa';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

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
  authenticatorConfirmed?: boolean;
  mfaReauthentication?: 'password' | 'google' | 'unavailable';
  googleReauthState?: string;
  passwordSetupAvailable?: boolean;
  passwordGoogleState?: string;
  mfaAction?: OrganizationMfaAction | null;
  domains?: OrganizationDomainView[];
  domainAccess?: boolean;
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

function PreferenceSelect({
  id,
  label,
  value,
  disabled,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  disabled?: boolean;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} disabled={disabled} onValueChange={onChange}>
        <SelectTrigger
          id={id}
          aria-label={label}
          className="h-9 w-full rounded-lg border-white/10 bg-[#161616] text-[13px] text-white"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function downloadRecoveryCodes(codes: string[]) {
  const blob = new Blob([recoveryCodesDocument(codes)], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'promplex-recovery-codes.txt';
  anchor.click();
  URL.revokeObjectURL(url);
}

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
  authenticatorConfirmed,
  mfaReauthentication = 'password',
  googleReauthState,
  passwordSetupAvailable = false,
  passwordGoogleState,
  mfaAction = null,
  domains = [],
  domainAccess = false,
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
  const [mfaPassword, setMfaPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaMethod, setMfaMethod] = useState<'totp' | 'recovery'>('totp');
  const [mfaError, setMfaError] = useState('');
  const [mfaMessage, setMfaMessage] = useState('');
  const [replacementCodes, setReplacementCodes] = useState<string[] | null>(null);
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminError, setAdminError] = useState('');
  const [adminMessage, setAdminMessage] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [setupError, setSetupError] = useState('');
  const [setupMessage, setSetupMessage] = useState('');
  const [photoMessage, setPhotoMessage] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [pending, setPending] = useState<
    | 'profile'
    | 'password'
    | 'photo'
    | 'remove-photo'
    | 'sharing'
    | 'retention'
    | 'mfa-disable'
    | 'mfa-enroll'
    | 'mfa-replace'
    | 'mfa-admin'
    | 'password-setup'
    | null
  >(null);

  const usesPassword = mfaReauthentication !== 'google';
  const googleConfirmed = googleReauthState === 'confirmed';

  useEffect(() => {
    if (authenticatorConfirmed !== true) return;
    let cancelled = false;
    void Promise.resolve(
      apiFetch<{ recoveryCodes?: string[] }>('/auth/mfa/account/recovery-reveal'),
    )
      .then((result) => {
        if (cancelled || !result?.ok || !result.data.recoveryCodes?.length) return;
        setReplacementCodes(result.data.recoveryCodes);
        setMfaMessage(
          'These recovery codes were saved for this sign-in. Save them now.',
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authenticatorConfirmed]);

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

  async function choosePassword() {
    if (setupPassword.length < 8) {
      setSetupError('Use at least 8 characters.');
      return;
    }
    if (authenticatorConfirmed && !setupCode) {
      setSetupError('Enter a current authenticator or recovery code.');
      return;
    }
    setPending('password-setup');
    setSetupError('');
    setSetupMessage('');
    const result = await apiFetch('/auth/mfa/account/choose-password', {
      method: 'POST',
      body: JSON.stringify({
        newPassword: setupPassword,
        ...(authenticatorConfirmed
          ? { code: setupCode, method: 'totp' as const }
          : {}),
      }),
    }).catch(() => ({
      ok: false as const,
      error: 'Unable to choose a password',
    }));
    setPending(null);
    if (!result.ok) {
      setSetupError(result.error);
      return;
    }
    router.replace('/login?passwordChanged=1');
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

  async function startAuthenticatorSetup() {
    if (pending !== null) return;
    setPending('mfa-enroll');
    setMfaError('');
    const result = await apiFetch<MfaLoginResponse>('/auth/mfa/step-up', {
      method: 'POST',
      body: JSON.stringify({ enroll: true }),
    });
    setPending(null);
    if (!result.ok || !result.data.requiresMfa) {
      setMfaError(
        result.ok
          ? 'Two-step verification could not be started.'
          : result.error,
      );
      return;
    }
    router.push(mfaLoginPath(false, '/dashboard/settings'));
  }

  async function manageMfa(action: 'disable' | 'replace') {
    if ((usesPassword && !mfaPassword) || !mfaCode) {
      setMfaError(
        usesPassword
          ? 'Enter your password and a current code.'
          : 'Enter a current code.',
      );
      return;
    }
    if (!usesPassword && !googleConfirmed) {
      setMfaError('Confirm with Google before changing two-step verification.');
      return;
    }
    setPending(action === 'disable' ? 'mfa-disable' : 'mfa-replace');
    setMfaError('');
    setMfaMessage('');
    const result = await apiFetch<{
      recoveryCodes?: string[];
      requiresLogin?: boolean;
    }>(
      action === 'disable'
        ? '/auth/mfa/account/disable'
        : '/auth/mfa/account/recovery-codes',
      {
        method: 'POST',
        body: JSON.stringify({
          ...(usesPassword ? { currentPassword: mfaPassword } : {}),
          code: mfaCode,
          method: mfaMethod,
        }),
      },
    ).catch(() => ({
      ok: false as const,
      error: 'Unable to update two-step verification',
    }));
    setPending(null);
    if (!result.ok) {
      setMfaError(result.error);
      return;
    }
    setMfaPassword('');
    setMfaCode('');
    if (action === 'disable') {
      router.replace('/login');
      return;
    }
    setReplacementCodes(result.data.recoveryCodes ?? []);
    setMfaMessage('Save the new recovery codes before leaving this page.');
  }

  async function resetTeammateMfa(event: React.FormEvent) {
    event.preventDefault();
    if (!adminEmail.trim() || !adminPassword) {
      setAdminError('Enter the teammate email and your password.');
      return;
    }
    setPending('mfa-admin');
    setAdminError('');
    setAdminMessage('');
    const result = await apiFetch<{ notified: boolean }>(
      '/auth/mfa/account/admin-reset',
      {
        method: 'POST',
        body: JSON.stringify({
          email: adminEmail.trim(),
          currentPassword: adminPassword,
        }),
      },
    ).catch(() => ({
      ok: false as const,
      error: 'Unable to reset the authenticator',
    }));
    setPending(null);
    if (!result.ok) {
      setAdminError(result.error);
      return;
    }
    setAdminPassword('');
    setAdminMessage(
      result.data.notified
        ? 'Authenticator reset. They have been emailed and signed out.'
        : 'Authenticator reset and their sessions were signed out. The email could not be sent.',
    );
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

      {domainAccess ? <DomainAccessCard /> : null}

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
        {passwordSetupAvailable ? (
          <div className="space-y-3 border-t border-white/10 px-4 py-4">
            <p className="text-xs text-[#5c5c5c]">
              If this account was created with Google and you never chose a
              password, confirm with Google and choose one. This does not turn
              off two-step verification. Accounts that already have a password
              keep using it.
            </p>
            {passwordGoogleState === 'confirmed' ? (
              <>
                <Label htmlFor="setup-password">New password</Label>
                <Input
                  id="setup-password"
                  type="password"
                  autoComplete="new-password"
                  value={setupPassword}
                  onChange={(event) => setSetupPassword(event.target.value)}
                />
                {authenticatorConfirmed ? (
                  <>
                    <Label htmlFor="setup-code">Current authenticator code</Label>
                    <Input
                      id="setup-code"
                      autoComplete="one-time-code"
                      value={setupCode}
                      onChange={(event) => setSetupCode(event.target.value)}
                    />
                  </>
                ) : null}
                <Button
                  type="button"
                  disabled={pending !== null}
                  onClick={() => void choosePassword()}
                  className="h-9 rounded-lg bg-[#2a2a2a] px-4 text-white hover:bg-[#333333]"
                >
                  {pending === 'password-setup' ? 'Saving…' : 'Choose password'}
                </Button>
              </>
            ) : (
              <a
                href="/api/auth/mfa/account/google-password"
                className="inline-flex h-9 items-center rounded-lg bg-[#2a2a2a] px-4 text-[13px] text-white hover:bg-[#333333]"
              >
                Confirm with Google to choose a password
              </a>
            )}
            {passwordGoogleState && passwordGoogleState !== 'confirmed' ? (
              <p className="text-sm text-destructive">
                Google confirmation failed. Try again.
              </p>
            ) : null}
            {setupError ? (
              <p className="text-sm text-destructive">{setupError}</p>
            ) : null}
            {setupMessage ? (
              <p className="text-sm text-[#d4d4d8]">{setupMessage}</p>
            ) : null}
          </div>
        ) : null}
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

      <section
        id="two-step-verification"
        className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]"
      >
        <h2 className="bg-white/[0.03] px-4 py-3 text-[13px] font-medium text-white">
          Two-step verification
        </h2>
        <div className="space-y-4 px-4 py-4">
          <p className="text-xs text-[#5c5c5c]">
            This is your personal authenticator. Workspace enforcement for the
            active organization is managed separately below.
          </p>
          <p className="text-[13px] text-white">
            Status:{' '}
            {authenticatorConfirmed === true
              ? 'Enabled'
              : authenticatorConfirmed === false
                ? 'Not enabled'
                : 'Shown after your account is loaded'}
          </p>
          {authenticatorConfirmed === false ? (
            <div className="space-y-2">
              <p className="text-xs text-[#5c5c5c]">
                Set up an authenticator before turning on workspace MFA.
                Setup uses the same verification screen as sign-in and does
                not change workspace enforcement. You come back to these
                settings afterward.
              </p>
              <Button
                type="button"
                disabled={pending !== null}
                onClick={() => void startAuthenticatorSetup()}
                className="h-9 rounded-lg bg-[#2a2a2a] px-4 text-white hover:bg-[#333333]"
              >
                {pending === 'mfa-enroll' ? 'Starting…' : 'Set up authenticator'}
              </Button>
              {mfaError ? (
                <p className="text-sm text-destructive">{mfaError}</p>
              ) : null}
            </div>
          ) : null}
          {authenticatorConfirmed === false ? null : (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void manageMfa('replace');
            }}
          >
            <p className="text-[13px] text-white">Change your authenticator</p>
            <p className="text-xs text-[#5c5c5c]">
              {usesPassword
                ? 'Enter your password and a current authenticator code or an unused recovery code.'
                : 'Confirm with Google, then enter a current authenticator code or an unused recovery code.'}{' '}
              Disabling signs you out. Replacing recovery codes shows the new
              set once.
            </p>
            {usesPassword ? (
              <>
                <Label htmlFor="mfa-password">Current password</Label>
                <Input
                  id="mfa-password"
                  type="password"
                  autoComplete="current-password"
                  value={mfaPassword}
                  onChange={(event) => setMfaPassword(event.target.value)}
                />
              </>
            ) : googleConfirmed ? (
              <p className="text-xs text-[#d4d4d8]">Google confirmation is ready.</p>
            ) : (
              <a
                href="/api/auth/mfa/account/google"
                className="inline-flex h-9 items-center rounded-lg bg-[#2a2a2a] px-4 text-[13px] text-white hover:bg-[#333333]"
              >
                Confirm with Google
              </a>
            )}
            {googleReauthState && googleReauthState !== 'confirmed' ? (
              <p className="text-sm text-destructive">
                Google confirmation failed. Try again.
              </p>
            ) : null}
            <PreferenceSelect
              id="mfa-method"
              label="Code type"
              value={mfaMethod}
              options={[
                { value: 'totp', label: 'Authenticator code' },
                { value: 'recovery', label: 'Recovery code' },
              ]}
              onChange={(value) => setMfaMethod(value as 'totp' | 'recovery')}
            />
            <Label htmlFor="mfa-code">
              {mfaMethod === 'totp' ? 'Authenticator code' : 'Recovery code'}
            </Label>
            <Input
              id="mfa-code"
              autoComplete="one-time-code"
              value={mfaCode}
              onChange={(event) => setMfaCode(event.target.value)}
            />
            {mfaError ? (
              <p className="text-sm text-destructive">{mfaError}</p>
            ) : null}
            {mfaMessage ? (
              <p className="text-sm text-[#d4d4d8]">{mfaMessage}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={pending !== null}
                className="h-9 rounded-lg bg-[#2a2a2a] px-4 text-white hover:bg-[#333333]"
              >
                {pending === 'mfa-replace' ? 'Replacing…' : 'Replace recovery codes'}
              </Button>
              <Button
                type="button"
                disabled={pending !== null}
                onClick={() => void manageMfa('disable')}
                className="h-9 rounded-lg border border-white/10 bg-transparent px-4 text-white hover:bg-white/5"
              >
                {pending === 'mfa-disable' ? 'Turning off…' : 'Disable authenticator'}
              </Button>
            </div>
          </form>
          )}
          {replacementCodes ? (
            <div className="space-y-3 rounded-lg border border-white/10 px-3 py-3">
              <p className="text-[13px] text-white">New recovery codes</p>
              <p className="text-xs text-[#5c5c5c]">
                Save these now. Promplex will not show them again.
              </p>
              <ul className="grid gap-1 font-mono text-[13px] text-white">
                {replacementCodes.map((code) => (
                  <li key={code}>{code}</li>
                ))}
              </ul>
              <div className="flex gap-2">
                <Button
                  type="button"
                  onClick={() => void navigator.clipboard.writeText(replacementCodes.join('\n'))}
                  className="h-9 rounded-lg bg-[#2a2a2a] px-4 text-white hover:bg-[#333333]"
                >
                  Copy
                </Button>
                <Button
                  type="button"
                  onClick={() => downloadRecoveryCodes(replacementCodes)}
                  className="h-9 rounded-lg bg-[#2a2a2a] px-4 text-white hover:bg-[#333333]"
                >
                  Download
                </Button>
              </div>
              <Button
                type="button"
                onClick={() => setReplacementCodes(null)}
                className="h-9 rounded-lg border border-white/10 bg-[#3a3a3a] px-5 text-white hover:bg-[#444444]"
              >
                I have saved these codes
              </Button>
            </div>
          ) : null}
          {isAdmin ? (
            <form className="space-y-3 border-t border-white/10 pt-4" onSubmit={(event) => void resetTeammateMfa(event)}>
              <p className="text-[13px] text-white">Reset a teammate&apos;s authenticator</p>
              <p className="text-xs text-[#5c5c5c]">
                This resets two-step verification for their entire account, not
                only this workspace. It works only when you are an active admin
                of every workspace they belong to. They are emailed, and their
                sessions are signed out. This does not sign you in as them.
              </p>
              <Label htmlFor="admin-mfa-email">Teammate email</Label>
              <Input
                id="admin-mfa-email"
                type="email"
                value={adminEmail}
                onChange={(event) => setAdminEmail(event.target.value)}
              />
              <Label htmlFor="admin-mfa-password">Your password</Label>
              <Input
                id="admin-mfa-password"
                type="password"
                autoComplete="current-password"
                value={adminPassword}
                onChange={(event) => setAdminPassword(event.target.value)}
              />
              {adminError ? (
                <p className="text-sm text-destructive">{adminError}</p>
              ) : null}
              {adminMessage ? (
                <p className="text-sm text-[#d4d4d8]">{adminMessage}</p>
              ) : null}
              <Button
                type="submit"
                disabled={pending !== null}
                className="h-9 rounded-lg bg-[#2a2a2a] px-4 text-white hover:bg-[#333333]"
              >
                {pending === 'mfa-admin' ? 'Resetting…' : 'Reset teammate authenticator'}
              </Button>
            </form>
          ) : null}
          <OrganizationMfaEnforcement
            isAdmin={isAdmin}
            initialAction={mfaAction}
          />
        </div>
      </section>

      {isAdmin ? <DomainManagementSection domains={domains} /> : null}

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
            <PreferenceSelect
              id="max-link-lifetime"
              label="Maximum link lifetime"
              value={maxExpiry}
              disabled={!isAdmin || pending !== null || policy === 'DISABLED'}
              options={EXPIRY_OPTIONS}
              onChange={(value) =>
                setMaxExpiry(value as SharingSettings['maxExpiry'])
              }
            />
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
            <PreferenceSelect
              id="conversation-retention"
              label="Conversation retention"
              value={retentionChoice(conversationDays)}
              disabled={!isAdmin || pending !== null}
              options={RETENTION_OPTIONS}
              onChange={(value) => setConversationDays(retentionDays(value))}
            />
            <PreferenceSelect
              id="file-retention"
              label="Uploaded file retention"
              value={retentionChoice(fileDays)}
              disabled={!isAdmin || pending !== null}
              options={RETENTION_OPTIONS}
              onChange={(value) => setFileDays(retentionDays(value))}
            />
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