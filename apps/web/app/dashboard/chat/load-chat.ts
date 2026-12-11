import { redirect } from 'next/navigation';
import {
  getConversations,
  getClient,
  getCurrentUser,
  getClientModelPolicy,
  getFiles,
  getMcpServers,
  getProviderModels,
  getProviderStatus,
  getSharingSettings,
} from '@/lib/api/server';

export async function loadChatPageContext() {
  const user = await getCurrentUser();

  if (!user) {
    redirect('/login');
  }

  if (!user.emailVerifiedAt) {
    redirect('/verify-email');
  }

  if (!user.activeOrganizationId || user.memberships.length === 0) {
    redirect('/onboarding');
  }

  const activeClient = user.activeClientId
    ? await getClient(user.activeClientId)
    : null;
  const clientPolicy = user.activeClientId
    ? await getClientModelPolicy(user.activeClientId)
    : null;
  const [conversations, providerStatus, models, files, sharing, mcpServers] =
    await Promise.all([
      getConversations(),
      getProviderStatus(),
      getProviderModels(),
      getFiles(),
      getSharingSettings(),
      getMcpServers(),
    ]);

  return {
    user,
    clientReadOnly: activeClient?.status === 'ARCHIVED',
    clientAllowedModelIds: clientPolicy?.allowedModelIds ?? [],
    clientDefaultModel: clientPolicy?.defaultModel ?? null,
    conversations,
    providerStatus,
    models,
    files,
    sharing,
    mcpServers: (mcpServers?.servers ?? []).filter((server) => server.enabled),
  };
}
