import { getCurrentUser } from '@/lib/api/server';
import { ClientDetail } from './ClientDetail';

export default async function ClientPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, user] = await Promise.all([params, getCurrentUser()]);
  return (
    <ClientDetail
      clientId={id}
      isAdmin={user?.role === 'ADMIN'}
      currentUserId={user?.id ?? ''}
      activeClientId={user?.activeClientId ?? null}
    />
  );
}
