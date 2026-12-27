import { ApprovalTokenService } from './approval-token.service';

describe('ApprovalTokenService', () => {
  const tokens = new ApprovalTokenService();

  it('mints and verifies one-time token hashes', () => {
    const minted = tokens.mint();
    expect(tokens.matches(minted.plaintext, minted.hash)).toBe(true);
    expect(tokens.matches('wrong', minted.hash)).toBe(false);
  });

  it('produces stable payload hashes regardless of key order', () => {
    const a = tokens.payloadHash('github_file_upsert', {
      owner: 'a',
      repo: 'b',
      path: 'x',
    });
    const b = tokens.payloadHash('github_file_upsert', {
      path: 'x',
      repo: 'b',
      owner: 'a',
    });
    expect(a).toBe(b);
  });

  it('changes payload hash when args change', () => {
    const a = tokens.payloadHash('github_repo_delete', {
      owner: 'a',
      repo: 'b',
    });
    const b = tokens.payloadHash('github_repo_delete', {
      owner: 'a',
      repo: 'c',
    });
    expect(a).not.toBe(b);
  });
});
