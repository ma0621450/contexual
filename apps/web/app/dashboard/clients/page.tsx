import { getCurrentUser } from '@/lib/api/server';
import { ClientsHome } from './ClientsHome';

export default async function ClientsPage() {
  const user = await getCurrentUser();
  return (
    <ClientsHome
      isAdmin={user?.role === 'ADMIN'}
      activeClientId={user?.activeClientId ?? null}
    />
  );
}
