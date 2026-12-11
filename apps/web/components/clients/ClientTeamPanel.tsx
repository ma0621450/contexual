'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api/client';
import type { TeamMember } from '@/lib/api/server';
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { clientActionClass, clientFieldClass, roleLabel } from './format';
import type { ClientPermissions } from './permissions';
import type { ClientRecord } from './types';

export function ClientTeamPanel({
  clientId,
  client,
  members,
  access,
  onChanged,
}: {
  clientId: string;
  client: ClientRecord;
  members: TeamMember[];
  access: ClientPermissions;
  onChanged: (client: ClientRecord) => void;
}) {
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<'MANAGER' | 'CONTRIBUTOR' | 'VIEWER'>(
    access.canAssignManager ? 'CONTRIBUTOR' : 'CONTRIBUTOR',
  );
  const [pending, setPending] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const assigned = new Set(client.assignments.map((assignment) => assignment.userId));
  const available = members.filter((member) => !member.suspended && !assigned.has(member.userId));
  const removeTarget = client.assignments.find((assignment) => assignment.userId === removeId);

  async function assign() {
    if (!userId) return;
    setPending(userId);
    const result = await apiFetch(`/clients/${clientId}/assignments`, {
      method: 'POST',
      body: JSON.stringify({ userId, role }),
    });
    setPending(null);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    const member = members.find((item) => item.userId === userId);
    onChanged({
      ...client,
      assignments: [
        ...client.assignments.filter((assignment) => assignment.userId !== userId),
        {
          userId,
          role,
          user: { name: member?.name ?? 'Member', email: member?.email ?? '' },
        },
      ],
    });
    setUserId('');
    toast.success('Assignment saved');
  }

  async function remove() {
    if (!removeId) return;
    setPending(removeId);
    const result = await apiFetch(`/clients/${clientId}/assignments/${removeId}`, {
      method: 'DELETE',
    });
    setPending(null);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    onChanged({
      ...client,
      assignments: client.assignments.filter((assignment) => assignment.userId !== removeId),
    });
    setRemoveId(null);
    toast.success('Assignment removed');
  }

  function canChange(existing: ClientRecord['assignments'][number]['role']) {
    if (!access.canAssignMember) return false;
    if (existing === 'MANAGER') return access.canAssignManager;
    return true;
  }

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Team</CardTitle>
        <CardDescription>
          Admins assign every role. Managers assign contributors and viewers. Contributors can work in the client. Viewers can read history, brand, and usage.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {access.canAssignMember ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Select value={userId} onValueChange={setUserId}>
              <SelectTrigger aria-label="Member" className={`sm:w-64 ${clientFieldClass}`}>
                <SelectValue placeholder="Choose a member" />
              </SelectTrigger>
              <SelectContent>
                {available.length === 0 ? (
                  <SelectItem value="none" disabled>
                    No members to add
                  </SelectItem>
                ) : null}
                {available.map((member) => (
                  <SelectItem key={member.userId} value={member.userId}>
                    {member.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={role} onValueChange={(value) => setRole(value as typeof role)}>
              <SelectTrigger aria-label="Client role" className={`sm:w-44 ${clientFieldClass}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {access.canAssignManager ? <SelectItem value="MANAGER">Manager</SelectItem> : null}
                <SelectItem value="CONTRIBUTOR">Contributor</SelectItem>
                <SelectItem value="VIEWER">Viewer</SelectItem>
              </SelectContent>
            </Select>
            <Button type="button" className={clientActionClass} onClick={() => void assign()} disabled={!userId || pending !== null}>
              Add
            </Button>
          </div>
        ) : null}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Member</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {client.assignments.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="text-[#a1a1aa]">
                  No one is assigned yet.
                </TableCell>
              </TableRow>
            ) : (
              client.assignments.map((assignment) => (
                <TableRow key={assignment.userId}>
                  <TableCell>{assignment.user.name}</TableCell>
                  <TableCell className="text-[#a1a1aa]">{assignment.user.email}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{roleLabel(assignment.role)}</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    {canChange(assignment.role) ? (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setRemoveId(assignment.userId)}
                      >
                        Remove
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
      <AlertDialog open={removeId !== null} onOpenChange={(open) => { if (!open) setRemoveId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removeTarget?.user.name ?? 'this member'}?</AlertDialogTitle>
            <AlertDialogDescription>
              They lose access to this client. Chats and files stay in the workspace.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className={clientActionClass} onClick={() => void remove()}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
