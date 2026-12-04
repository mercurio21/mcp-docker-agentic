# mcp-docker-agentic

MCP server for [Docker Sandboxes](https://docs.docker.com/ai/sandboxes-api/) (Docker Agentic Platform): cloud microVM sandboxes for agents to build, run and test code. A stateless Cloudflare Worker (`createMcpHandler` from the Agents SDK) on top of the official `@docker/sandboxes` SDK. Meant to sit behind the LiteLLM router, which keeps each agent's Docker credential (BYOK).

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

Each caller sends its own Docker identity on every request:

```
Authorization: Bearer <docker_username>:<personal_access_token>
```

(`Basic base64(username:PAT)` is accepted too, and so is the pair of headers `X-Docker-Username` + `X-Docker-Token` — what the router sends when the server has `"mcp_info": {"byok_fields": ["X-Docker-Username", "X-Docker-Token"]}` and the user fills the two fields of the connect form.) Create the PAT with **Allow Cloud Sandboxes access** (scope `sandbox:use`); the account needs a Docker Agentic Platform subscription. The Worker stores nothing: no secrets, no bindings. `initialize` and `tools/list` work without a credential; tool calls then return a hint.

## Deploy

Cloudflare Workers Builds: Workers & Pages → Create → Import a repository → this repo. The Worker name must be `mcp-docker-agentic` (matches `wrangler.jsonc`). Every push to `main` deploys. Endpoint: `https://mcp-docker-agentic.<subdomain>.workers.dev/mcp`.

## Router (LiteLLM) registration

```json
POST /v1/mcp/server
{
  "server_name": "docker_agentic", "alias": "docker_agentic",
  "transport": "http", "url": "https://mcp-docker-agentic.<subdomain>.workers.dev/mcp",
  "auth_type": "authorization", "is_byok": true, "allow_all_keys": true,
  "byok_description": ["Docker username and PAT with 'Allow Cloud Sandboxes access': store as 'Bearer <username>:<PAT>'"]
}
```

Each agent stores its own credential with its own router key:
`POST /v1/mcp/server/<id>/user-credential {"credential": "Bearer <username>:<PAT>", "save": true}`.

## Develop

```sh
npm ci
npm test            # unit (node)
npm run test:e2e    # Worker in local workerd via wrangler dev
npm run dev         # http://localhost:8787/mcp
```
