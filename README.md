# Network connector

A general connector for Network. It speaks [Model Context Protocol](https://modelcontextprotocol.io) over Streamable HTTP at `/mcp`.

Grok Bot uses the first tool to read one signed-in person's stored localhost main-agent history for a local day.

## Tool

`read_localhost_main_agent_history`

* Schema: `localhost.main-agent.history`
* `historyDate` is that person's local calendar day, `YYYY-MM-DD`
* The person is whoever is signed in. The tool does not take another person's id, and it does not take another local agent's id
* The history is the main local agent: the one they pinned, or the one they chat with most
* Other localhost agents stay out of that read
* The stored day is Network cloud. Local and iCloud history stay on the device

The post is stored by the Network Supabase function `localhost-history`. This connector reads that function. It does not call Grok, and it does not pull from the phone.

Send the signed-in person's access token on each request:

```
Authorization: Bearer <access token>
```

The token is forwarded to `localhost-history` and is not written to disk. This repository has no tokens, service keys, or stored history. Set the project URL in the environment. Do not commit it.

```
NETWORK_SUPABASE_URL=https://<project-ref>.supabase.co
```

The read is:

```
GET /functions/v1/localhost-history?historyDate=YYYY-MM-DD
```

A matching day returns `{ "ok": true, "historyDate": "YYYY-MM-DD", "document": { ... } }`. The document is schema `localhost.main-agent.history`, version 1, from `com.network.localhost`, with `storage` set to `network`.

## Run

```
npm install
npm test
npm run build
NETWORK_SUPABASE_URL=https://<project-ref>.supabase.co npm start
```

The MCP endpoint is `http://<host>:3001/mcp`. `GET /health` answers `{ "ok": true, "name": "network" }`.

`localhost-history` today accepts the phone's daily post and does not yet answer this read. Until that function serves the stored day, the tool reports that the read is not available. This repository does not deploy the function.
