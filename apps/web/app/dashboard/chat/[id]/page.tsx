import { ChatClient } from '../ChatClient';
import { loadChatPageContext } from '../load-chat';

export default async function ChatConversationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const {
    user,
    conversations,
    providerStatus,
    models,
    files,
    sharing,
    mcpServers,
    clientReadOnly,
    clientAllowedModelIds,
    clientDefaultModel,
  } = await loadChatPageContext();

  return (
    <ChatClient
      key={user.activeClientId ?? 'organization'}
      clientArchived={clientReadOnly}
      initialConversations={conversations}
      providerConnected={providerStatus?.connected ?? false}
      connectedProviders={providerStatus?.providers ?? []}
      defaultModel={providerStatus?.defaultModel ?? null}
      clientAllowedModelIds={clientAllowedModelIds}
      clientDefaultModel={clientDefaultModel}
      models={models}
      initialFiles={files}
      mcpServers={mcpServers}
      isAdmin={user.role === 'ADMIN'}
      firstName={user.name?.trim().split(/\s+/)[0] || 'there'}
      initialConversationId={id}
      sharingPolicy={sharing.policy}
      shareMaxExpiry={sharing.maxExpiry}
    />
  );
}
