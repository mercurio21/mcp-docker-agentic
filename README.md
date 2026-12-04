# mcp-docker-agentic

MCP server for [Docker Sandboxes](https://docs.docker.com/ai/sandboxes-api/) (Docker Agentic Platform): cloud microVM sandboxes for agents to build, run and test code. Built on the official `@docker/sandboxes` SDK. Meant to run behind the LiteLLM router, which keeps each user's Docker credential (BYOK).

## Tools

| Tool | What it does |
|---|---|
| `sandbox_kits` | Bundled kits (`shell` has Docker Engine inside; also `claude`, `codex`, ...) |
| `sandbox_create` | Create from a `kit` or a registry `image`, size `micro`..`xl`, wait until running |
| `sandbox_list`, `sandbox_get` | Inspect |
| `sandbox_stop`, `sandbox_start`, `sandbox_delete` | Lifecycle (compute is billed per second while running) |
| `sandbox_exec` | Run `cmd` (argv) or `script` (`sh -c`), optional `cwd`, total timeout up to 1 h |
| `sandbox_file_read`, `sandbox_file_write`, `sandbox_file_list` | Text files |
| `sandbox_publish_port` | Public URL for a port inside the sandbox |

## Credentials (BYOK)

Each caller sends its own Docker identity in `Authorization`:

```
Bearer <docker_username>:<personal_access_token>
```

(`Basic base64(username:PAT)` is accepted too.) Create the PAT at `https://app.docker.com/accounts/<username>/settings/personal-access-tokens` with **Allow Cloud Sandboxes access** (scope `sandbox:use`). The account needs a Docker Agentic Platform subscription. The SDK exchanges the PAT for short-lived tokens; one SDK client per credential is cached for 30 min of inactivity.

The server has no auth of its own: keep it on a private network and let the router control access.

## Run

```sh
docker run -d -p 127.0.0.1:8766:8766 ghcr.io/mercurio21/mcp-docker-agentic:latest
# streamable HTTP at http://127.0.0.1:8766/mcp, health at /healthz
```

Local stdio: `MCP_TRANSPORT=stdio DOCKER_USERNAME=... DOCKER_PAT=... node server.mjs`.

Env: `MCP_TRANSPORT` (`http`|`stdio`), `MCP_HOST` (default `127.0.0.1`, image `0.0.0.0`), `MCP_PORT` (`8766`), `MAX_OUTPUT_BYTES` (`100000`).

## Router (LiteLLM) registration

Service in `litellm-router/compose.yml` (no host port), then:

```json
POST /v1/mcp/server
{
  "server_name": "docker_agentic", "alias": "docker_agentic",
  "transport": "http", "url": "http://mcp-docker-agentic:8766/mcp",
  "auth_type": "authorization", "is_byok": true, "allow_all_keys": true,
  "byok_description": ["Docker username and PAT with 'Allow Cloud Sandboxes access': store as 'Bearer <username>:<PAT>'"]
}
```

Each agent stores its own credential with its own router key:
`POST /v1/mcp/server/<id>/user-credential {"credential": "Bearer <username>:<PAT>", "save": true}`.

## Develop

```sh
npm ci && npm test
```
