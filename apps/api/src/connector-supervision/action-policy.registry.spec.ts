import { ConnectorActionRisk, ConnectorProvider } from '@contexual/database';
import { ActionPolicyRegistry } from './action-policy.registry';

describe('ActionPolicyRegistry', () => {
  const registry = new ActionPolicyRegistry();

  it('classifies Google reads as READ', () => {
    expect(registry.get('google_drive_search').risk).toBe(
      ConnectorActionRisk.READ,
    );
    expect(registry.get('gmail_search').provider).toBe(
      ConnectorProvider.GOOGLE_GMAIL,
    );
  });

  it('classifies gmail trash as HIGH_RISK', () => {
    expect(
      registry.get('gmail_modify', { action: 'trash', messageId: '1' }).risk,
    ).toBe(ConnectorActionRisk.HIGH_RISK);
  });

  it('classifies gmail archive as LOW_RISK', () => {
    expect(
      registry.get('gmail_modify', { action: 'archive', messageId: '1' }).risk,
    ).toBe(ConnectorActionRisk.LOW_RISK);
  });

  it('classifies GitHub delete repo as HIGH_RISK', () => {
    expect(registry.get('github_repo_delete').risk).toBe(
      ConnectorActionRisk.HIGH_RISK,
    );
  });

  it('classifies MCP write-like tools as HIGH_RISK', () => {
    expect(registry.get('mcp_abc123_create_issue').risk).toBe(
      ConnectorActionRisk.HIGH_RISK,
    );
  });

  it('renders summary templates', () => {
    expect(
      registry.renderSummary('github_repo_delete', {
        owner: 'acme',
        repo: 'app',
      }),
    ).toContain('acme/app');
  });
});
