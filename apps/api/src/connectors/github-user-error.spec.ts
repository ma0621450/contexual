import { friendlyGithubError } from './github-user-error';

describe('friendlyGithubError', () => {
  it('explains a duplicate repository name without API payloads', () => {
    const raw =
      'GitHub API POST /user/repos failed (422): {"message":"Repository creation failed.","errors":[{"resource":"Repository","code":"custom","field":"name","message":"name already exists on this account"}],"documentation_url":"https://docs.github.com/rest/repos/repos#create-a-repository-for-the-authenticated-user","status":"422"}';
    const message = friendlyGithubError(raw, { name: 'CreatedByPromplex' });
    expect(message).toBe(
      'A repository named CreatedByPromplex already exists on this GitHub account.',
    );
    expect(message).not.toMatch(/GitHub API|422|documentation_url/i);
  });

  it('hides generic GitHub API payloads', () => {
    const message = friendlyGithubError(
      'GitHub API GET /repos/acme/app failed (500): {"message":"boom"}',
    );
    expect(message).toBe(
      'GitHub could not complete this action. Try again or reconnect GitHub in Dashboard → Connectors.',
    );
  });
});
