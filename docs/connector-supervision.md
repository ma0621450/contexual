# Connector supervision & GitHub

## Overview

All connector and MCP mutations go through `ConnectorSupervisionService` before
execution. Actions are classified as `READ`, `LOW_RISK`, or `HIGH_RISK`.

- **READ** — execute immediately.
- **LOW_RISK** — execute immediately only if the user preference is `AUTO`; otherwise ask.
- **HIGH_RISK** — always create a `ConnectorActionRequest` and wait for explicit Approve/Reject. Conversational context and LLM `confirm=true` never authorize these.

Approve runs the action once via a hashed one-time execution token bound to a
canonical payload hash.

## Environment

```
GITHUB_APP_CLIENT_ID=
GITHUB_APP_CLIENT_SECRET=
GITHUB_OAUTH_REDIRECT_URI=https://api.example.com/api/connectors/github/callback
CONNECTOR_SUPERVISION_ENABLED=true
CONNECTOR_APPROVAL_TTL_MS=600000
```

## GitHub App setup

1. Create a GitHub App with user authorization (OAuth) enabled.
2. Repository permissions (as needed): Metadata (read), Contents (R/W), Issues (R/W),
   Pull requests (R/W), Administration (R/W), Actions (R + write for dispatch),
   Deployments (read).
3. Set the callback URL to `GITHUB_OAUTH_REDIRECT_URI`.
4. Copy Client ID and Client Secret into the API env.

## GitHub tool availability (permission-gated)

GitHub does not expose an LLM tool catalog. Chat tools stay implemented in code.
On connect and on each chat turn the API first tries `GET /user/installations`
with the user token and caches merged App permissions on
`ConnectorConnection.config` for one hour.

If that endpoint returns 403 because the token is not a GitHub App user token
(classic OAuth App), the API maps `X-OAuth-Scopes` instead of locking the
connector to read-only. `repo` / `public_repo` enable PR create/merge and file
writes. Administration is not required to merge a pull request.

| App permission (minimum) | Tools enabled |
|---|---|
| `metadata:read` | `github_repo_list`, `github_repo_get`, `github_branch_list`, `github_commit_list`, `github_deployment_list` |
| `contents:read` | `github_file_get`, `github_file_list`, `github_release_list` |
| `contents:write` | `github_file_upsert`, `github_file_delete`, `github_branch_create`, `github_branch_delete`, `github_release_create_draft`, `github_release_publish`, `github_release_delete` |
| `pull_requests:read` | `github_pr_list`, `github_pr_get` |
| `pull_requests:write` | `github_pr_create`, `github_pr_comment`, `github_pr_merge` |

Landing a branch on `main` is handled without waiting for the model: chat opens
the PR (low-risk approval) and then asks to merge (high-risk approval). After
the create approval succeeds, the merge approval is queued automatically.
| `issues:read` | `github_issue_list`, `github_issue_get` |
| `issues:write` | `github_issue_create`, `github_issue_comment`, `github_issue_update` |
| `actions:read` | `github_actions_list_runs` |
| `actions:write` | `github_actions_dispatch` |
| `administration:write` | `github_repo_create`, `github_repo_update`, `github_repo_delete`, `github_repo_archive`, `github_collaborator_invite`, `github_collaborator_remove` |

If neither App installations nor OAuth scopes can be loaded, the agent gets a
read-only fallback and must not claim create, merge, or delete. After changing
App permissions or OAuth scopes, users should reconnect GitHub.

## Operator runbook

- **Revoke access:** user disconnects on `/dashboard/connectors`, or revoke the
  GitHub App authorization in GitHub settings.
- **Rotate secrets:** update `GITHUB_APP_CLIENT_SECRET`, restart API; users may
  need to reconnect.
- **Disable supervision (break-glass only):** `CONNECTOR_SUPERVISION_ENABLED=false`.
  Do not use in production without an incident ticket.
- **Stuck PENDING rows:** expire after TTL; users can reject from Approvals.

## Production checklist

- [ ] Migration `20261213120000_connector_supervision_github` applied
- [ ] App role granted on new tables
- [ ] GitHub App secrets configured
- [ ] High-risk Google/GitHub/MCP paths require approval (tests green)
- [ ] Impersonation cannot approve/reject
- [ ] Rate limits on approve/reject active
