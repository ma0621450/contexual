import {
  extractGithubBaseBranch,
  extractGithubCreateRepoName,
  extractGithubDeleteRepoName,
  extractGithubFileUpsertSpecs,
  extractGithubHeadBranch,
  extractGithubOwnerRepo,
  extractGithubRepoNameFromContext,
  findGithubOpenPrNumber,
  hasGithubDeepContext,
  isGithubDeterministicMutationIntent,
  isGithubDeterministicReadIntent,
  isGithubPrLandIntent,
  isGithubPrLandTurn,
  isGithubRepoCreateIntent,
  isGithubRepoDeleteIntent,
  isGithubRepoDeleteFollowUp,
  isGithubRepoDeleteTurn,
  isGithubRepoInspectIntent,
  isGithubRepoListIntent,
  parseGithubFullNamesFromContext,
  resolveGithubInspectTargets,
  resolveGithubRepoByName,
} from './github-intents';
import { githubToolsForQuery } from './chat-tools';
import { ConnectorProvider } from '@contexual/database';

describe('GitHub intents', () => {
  it('detects list/evaluate repository intents', () => {
    expect(
      isGithubRepoListIntent(
        'rank my github repositories by technical sophistication',
      ),
    ).toBe(true);
    expect(
      isGithubRepoListIntent('list my repos including private ones'),
    ).toBe(true);
    expect(isGithubRepoListIntent('evaluate my projects on github')).toBe(
      true,
    );
    expect(isGithubDeterministicReadIntent('call github_repo_list')).toBe(
      true,
    );
  });

  it('detects inspect/complexity intents', () => {
    expect(
      isGithubRepoInspectIntent(
        'rank my github repositories by technical sophistication',
      ),
    ).toBe(true);
    expect(
      isGithubRepoInspectIntent(
        'Inspect usmansaad1/Q-Flow and analyze its structure',
      ),
    ).toBe(true);
    expect(isGithubRepoInspectIntent('list my repos')).toBe(false);
  });

  it('detects create + file write mutations and skips list/inspect', () => {
    const prompt = [
      'Using my connected GitHub account, create a new private repository named contextual-connector-smoke-test',
      'with description "Temporary smoke test for Contextual connectors".',
      'Then add these files with a clear commit message like "chore: initial smoke-test files":',
      'README.md — short markdown explaining this is a temporary Contextual connector test repo',
      'hello.txt — contents: Hello from Contextual GitHub connector',
      'notes/smoke.json — JSON: {"ok": true, "purpose": "connector smoke test"}',
      'After writing the files, confirm the repo URL and list the root files.',
    ].join('\n');

    expect(isGithubRepoCreateIntent(prompt)).toBe(true);
    expect(isGithubDeterministicMutationIntent(prompt)).toBe(true);
    expect(isGithubRepoListIntent(prompt)).toBe(false);
    expect(isGithubRepoInspectIntent(prompt)).toBe(false);
    expect(extractGithubCreateRepoName(prompt)).toBe(
      'contextual-connector-smoke-test',
    );
    expect(extractGithubOwnerRepo(prompt)).toBeNull();
    expect(extractGithubFileUpsertSpecs(prompt).map((s) => s.path)).toEqual([
      'README.md',
      'hello.txt',
      'notes/smoke.json',
    ]);
    expect(
      githubToolsForQuery(prompt, [ConnectorProvider.GITHUB]),
    ).toEqual([]);
  });

  it('detects bare-name repo delete intents', () => {
    expect(isGithubRepoDeleteIntent('MytestGithub remove this repo')).toBe(
      true,
    );
    expect(extractGithubDeleteRepoName('MytestGithub remove this repo')).toBe(
      'MytestGithub',
    );
    expect(
      extractGithubDeleteRepoName('delete the MytestGithub repository'),
    ).toBe('MytestGithub');
    expect(
      extractGithubDeleteRepoName(
        'please delete the repo on github named MytestGithub',
      ),
    ).toBe('MytestGithub');
    expect(
      resolveGithubRepoByName(
        'MytestGithub',
        'GitHub results (live) — 1 repository\n- **acme/MytestGithub** (public)',
      ),
    ).toEqual({ owner: 'acme', repo: 'MytestGithub' });
  });

  it('does not treat "you" as a repo name and follows delete-it after GitHub context', () => {
    expect(extractGithubDeleteRepoName('Can you delete this repo')).toBeNull();
    expect(isGithubRepoDeleteIntent('Can you delete this repo')).toBe(true);
    const recent = [
      'Can you create a repo on my github account named "CreatedByPromplex"',
      'A repository named CreatedByPromplex already exists on this GitHub account.',
      'but this repo exists https://github.com/ma0621450/createdbypromplex',
    ].join('\n');
    expect(isGithubRepoDeleteIntent('please delete it')).toBe(false);
    expect(isGithubRepoDeleteFollowUp('please delete it', recent)).toBe(true);
    expect(isGithubRepoDeleteTurn('please delete it', recent)).toBe(true);
    expect(extractGithubRepoNameFromContext(recent)).toBe('createdbypromplex');
    expect(extractGithubOwnerRepo(recent)).toEqual({
      owner: 'ma0621450',
      repo: 'createdbypromplex',
    });
  });

  it('detects landing a branch on main as a PR mutation', () => {
    const prompt =
      'https://github.com/ma0621450/mern-auth-ts this repo of mine has docs/update-readme branch i want that code to be pushed to main';
    expect(isGithubPrLandIntent(prompt)).toBe(true);
    expect(isGithubDeterministicMutationIntent(prompt)).toBe(true);
    expect(isGithubRepoInspectIntent(prompt)).toBe(false);
    expect(extractGithubOwnerRepo(prompt)).toEqual({
      owner: 'ma0621450',
      repo: 'mern-auth-ts',
    });
    expect(extractGithubHeadBranch(prompt)).toBe('docs/update-readme');
    expect(
      extractGithubHeadBranch(
        'https://github.com/ma0621450/mern-auth-ts has docs/update-readme — push that branch to main',
      ),
    ).toBe('docs/update-readme');
    expect(extractGithubBaseBranch(prompt)).toBe('main');
    expect(githubToolsForQuery(prompt, [ConnectorProvider.GITHUB])).toEqual([]);
    expect(
      isGithubPrLandTurn('do it', 'open a PR from docs/update-readme into main and merge it'),
    ).toBe(true);
    expect(
      findGithubOpenPrNumber(
        '- #4 Land docs (open) docs/update-readme→main\n  https://github.com/acme/app/pull/4',
        'docs/update-readme',
        'main',
      ),
    ).toBe(4);
  });

  it('does not treat file paths as owner/repo', () => {
    expect(
      extractGithubOwnerRepo(
        'add notes/smoke.json to my github repository',
      ),
    ).toBeNull();
    expect(
      extractGithubOwnerRepo('look at github.com/acme/widget'),
    ).toEqual({ owner: 'acme', repo: 'widget' });
    expect(
      extractGithubOwnerRepo('inspect the github repo usmansaad1/Q-Flow'),
    ).toEqual({ owner: 'usmansaad1', repo: 'Q-Flow' });
  });

  it('plans github_repo_list when connected', () => {
    const planned = githubToolsForQuery(
      'Which of my GitHub repositories is most complex?',
      [ConnectorProvider.GITHUB],
    );
    expect(planned.map((t) => t.name)).toContain('github_repo_list');
  });

  it('plans get + file_list when owner/repo is named', () => {
    const planned = githubToolsForQuery(
      'Inspect the github repo usmansaad1/Q-Flow structure',
      [ConnectorProvider.GITHUB],
    );
    expect(planned.map((t) => t.name)).toEqual(
      expect.arrayContaining(['github_repo_get', 'github_file_list']),
    );
    expect(planned.find((t) => t.name === 'github_repo_get')?.args).toEqual({
      owner: 'usmansaad1',
      repo: 'Q-Flow',
    });
  });

  it('does not plan GitHub tools when not connected', () => {
    expect(githubToolsForQuery('list my github repos', [])).toEqual([]);
  });

  it('resolves inspect targets from list context and bare names', () => {
    const context = [
      'GitHub results (live) — 2 repositories from the connected account.',
      '- **usmansaad1/Q-Flow** (private) — queue app',
      '- **usmansaad1/other** (public) — notes',
    ].join('\n');
    expect(resolveGithubInspectTargets('dig into Q-Flow', context)).toEqual([
      { owner: 'usmansaad1', repo: 'Q-Flow' },
    ]);
    expect(parseGithubFullNamesFromContext(context)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fullName: 'usmansaad1/Q-Flow' }),
      ]),
    );
  });

  it('detects existing deep context', () => {
    expect(
      hasGithubDeepContext(
        'GitHub results (live) — usmansaad1/Q-Flow details\n{}',
        'usmansaad1',
        'Q-Flow',
      ),
    ).toBe(true);
    expect(
      hasGithubDeepContext(
        'GitHub results (live) — 1 repository\n- **usmansaad1/Q-Flow**',
        'usmansaad1',
        'Q-Flow',
      ),
    ).toBe(false);
  });
});
