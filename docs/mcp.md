# MCP servers

An administrator can connect [MCP](https://modelcontextprotocol.io) servers in **Integrations → MCP servers**. Their tools are offered to every agent of that user.

## Connecting a server

Give it a short name and choose a transport. The server is saved only once it answers with its list of tools.

| Transport | What you provide |
|---|---|
| **HTTP** (Streamable HTTP) | The server URL and, if needed, a token |
| **SSE** | The same, for servers that still use the older transport |
| **Command** (stdio) | A command starting with `npx` or `uvx`, and its environment variables |

- A token is sent as `Authorization: Bearer <token>`, or as written in another header chosen under **Advanced**.
- **Linear** has a quick start: create an API key in Linear and paste it.
- Services that only offer OAuth sign-in cannot be connected yet.

To reach a server on the Docker host, use its network address; `localhost` is the Phoson container itself.

## Commands (stdio)

A stdio server is third-party code, so it does not run in the server or the worker. The `mcp-runner` service starts it: a container without Phoson's secrets or data, on a network it shares only with those two services. It publishes no port.

- Each call starts the program and stops it, so servers that keep state between calls will not. The first start downloads the package and can take a while.
- Programs are not isolated from each other, and they have internet and local network access. Add only packages you trust.
- Put secrets in environment variables, which are stored encrypted. The command itself is stored and shown as written.
- To turn commands off, stop the service: `docker compose stop mcp-runner`.

## Permissions and safety

- Every MCP tool starts as **Ask**: the run pauses until you approve the call. Change it per tool in **Tools**.
- Connect only servers you trust. Their tool descriptions and results reach the model; the agent is told to treat them as data, which does not guarantee it will.
- Tokens and environment variables are encrypted with `PHOSON_CREDENTIAL_KEY`. Disconnecting deletes them and the tool policies of that server.
- Hosts that resolve to link-local addresses are refused. Private addresses are allowed, so self-hosted servers work.
- A token is sent over plain `http` only inside a private network; over the internet the URL must be `https`.
- A server cannot be disconnected while one of its calls waits for approval or for its run to resume.

The tool list is read when a server is connected. Use the refresh button after the server changes its tools.

## Signing in (OAuth)

Notion, Linear, Jira and Confluence (Atlassian), ClickUp, Slack and Google Workspace are connected from their cards on the Integrations page. Each adds MCP servers whose token is renewed automatically; their tools ask for approval until allowed in Tools. Notion, Linear, Atlassian and ClickUp register a client by themselves. Slack and Google need an app registered by the administrator; the card lists the steps.

Services send the browser back to `<this site>/integrations/oauth/callback` when the site uses HTTPS with a domain name, or runs on `localhost`. Otherwise they are given `http://localhost/integrations/oauth/callback`: that page does not load, and its address is pasted into the card to finish.

Disconnecting deletes the stored tokens. Revoke the grant in the service's own settings to end it there too.
