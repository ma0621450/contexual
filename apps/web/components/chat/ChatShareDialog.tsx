'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export type ShareExpiryChoice = '1h' | '24h' | '7d' | 'never';
export type PublicSharingPolicy = 'ENABLED' | 'ORGANIZATION_ONLY' | 'DISABLED';
export type PublicShareMaxExpiry = 'HOUR' | 'DAY' | 'WEEK' | 'UNLIMITED';

const EXPIRY_OPTIONS: Array<{ value: ShareExpiryChoice; label: string }> = [
  { value: '1h', label: 'In 1 hour' },
  { value: '24h', label: 'In 24 hours' },
  { value: '7d', label: 'In 7 days' },
  { value: 'never', label: 'Never' },
];

const MAX_RANK: Record<PublicShareMaxExpiry, number> = {
  HOUR: 0,
  DAY: 1,
  WEEK: 2,
  UNLIMITED: 3,
};

const CHOICE_RANK: Record<ShareExpiryChoice, number> = {
  '1h': 0,
  '24h': 1,
  '7d': 2,
  never: 3,
};

export function allowedShareExpiries(
  maxExpiry: PublicShareMaxExpiry,
): ShareExpiryChoice[] {
  const limit = MAX_RANK[maxExpiry];
  return EXPIRY_OPTIONS.filter((option) => CHOICE_RANK[option.value] <= limit).map(
    (option) => option.value,
  );
}

const POLICY_COPY: Record<PublicSharingPolicy, string> = {
  ENABLED: 'Anyone with the link can view a read-only copy. No login required.',
  ORGANIZATION_ONLY:
    'Only signed-in members of this workspace can open the link. It is not public.',
  DISABLED: 'Sharing is turned off for this workspace. An admin can enable it in Settings.',
};

export function ChatShareDialog({
  open,
  expiry,
  policy = 'ENABLED',
  maxExpiry = 'UNLIMITED',
  onOpenChange,
  onExpiryChange,
  onCopy,
}: {
  open: boolean;
  expiry: ShareExpiryChoice;
  policy?: PublicSharingPolicy;
  maxExpiry?: PublicShareMaxExpiry;
  onOpenChange: (open: boolean) => void;
  onExpiryChange: (value: ShareExpiryChoice) => void;
  onCopy: () => void;
}) {
  const choices = allowedShareExpiries(maxExpiry);
  const selected = choices.includes(expiry) ? expiry : choices[choices.length - 1];

  useEffect(() => {
    if (selected && selected !== expiry) {
      onExpiryChange(selected);
    }
  }, [expiry, onExpiryChange, selected]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share conversation</DialogTitle>
          <DialogDescription>{POLICY_COPY[policy]}</DialogDescription>
        </DialogHeader>
        {policy === 'DISABLED' ? null : (
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">
              Link expires
            </label>
            <Select
              value={selected}
              onValueChange={(value) => onExpiryChange(value as ShareExpiryChoice)}
            >
              <SelectTrigger aria-label="Share expiry">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPIRY_OPTIONS.filter((option) =>
                  choices.includes(option.value),
                ).map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          {policy === 'DISABLED' ? null : (
            <Button type="button" onClick={onCopy}>
              {policy === 'ORGANIZATION_ONLY' ? 'Copy workspace link' : 'Copy public link'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
