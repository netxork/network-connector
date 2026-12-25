# Network connector

A general connector for Network. It speaks [Model Context Protocol](https://modelcontextprotocol.io) over Streamable HTTP at `/mcp`.

Grok Bot uses the first tool to read one signed-in person's stored localhost main-agent history for a local day.

## Tool

`read_localhost_main_agent_history`

* Schema: `localhost.main-agent.history`
* `historyDate` is that person's local calendar day, `YYYY-MM-DD`
* The person is whoever is signed in. The tool does not take another person's id, and it does not take another local agent's id
* The history is the pinned main local agent. The daily post keeps that agent's turns from the past 24 hours
* Other localhost agents stay out of that read
* The stored day is Network cloud. Local and iCloud history stay on the device

The post is stored by the Network Supabase function `localhost-history`. This connector reads that function. It does not call Grok, and it does not pull from the phone.

The read is:

```
GET /functions/v1/localhost-history?historyDate=YYYY-MM-DD
```

A matching day returns `{ "ok": true, "historyDate": "YYYY-MM-DD", "document": { ... } }`. The document is schema `localhost.main-agent.history`, version 1, from `com.network.localhost`, with `storage` set to `network`.

`localhost-history` on `netxork/network` `main` answers that GET. The live deploy is still POST-only until a person deploys the GET. Until that deploy, the tool reports that the read is not available. This repository does not deploy the function.

## Sign-in

Grok Bot can complete Network sign-in with OAuth 2.1, PKCE, dynamic client registration, and Client ID Metadata Documents.

1. An unauthenticated `/mcp` request returns `401` and `WWW-Authenticate` with the protected-resource metadata URL.
2. Grok Bot registers or presents a client, then opens `/authorize`.
3. The person signs in with the same Network email and password used on Localhost.
4. The connector keeps that Network session in memory and gives Grok Bot its own access token and refresh token.
5. `/mcp` requests send `Authorization: Bearer <connector access token>`. The connector forwards the person's Network access token to `localhost-history`.

A Network access token still works as a bearer token for a one-off test. That token expires. Prefer the sign-in flow.

The connector stores no tokens on disk. Restarting the process signs everyone out. Tokens stay in the environment or in that process memory. Do not commit them.

```
NETWORK_SUPABASE_URL=https://<project-ref>.supabase.co
NETWORK_PUBLISHABLE_KEY=<publishable key>
NETWORK_CONNECTOR_PUBLIC_URL=https://<public-host>
```

`NETWORK_CONNECTOR_PUBLIC_URL` is the public HTTPS origin Grok Bot will call. It is required on a public host so OAuth metadata does not advertise a private address.

## Host

Grok Bot needs a public HTTPS URL. Localhost and private addresses are rejected.

```
docker build -t network-connector .
docker run --rm -p 3001:3001 \
  -e NETWORK_SUPABASE_URL \
  -e NETWORK_PUBLISHABLE_KEY \
  -e NETWORK_CONNECTOR_PUBLIC_URL \
  network-connector
```

Put that container behind HTTPS. The MCP endpoint is `https://<public-host>/mcp`. `GET /health` answers `{ "ok": true, "name": "network" }`.

This repository does not host the connector. A person still has to publish the HTTPS URL.

## Run

```
npm install
npm test
npm run build
NETWORK_SUPABASE_URL=https://<project-ref>.supabase.co \
NETWORK_PUBLISHABLE_KEY=<publishable key> \
npm start
```

The local MCP endpoint is `http://<host>:3001/mcp`.

## Live-read test

Do this after `localhost-history` GET is live and the connector is on public HTTPS.

1. Use a signed-in test account on Localhost. Pin a main agent. Set message storage to Network cloud. Turn on Network connector. Open the app so it posts that local day.
2. Confirm the stored day exists for that person. Production currently has no stored posts until a qualifying phone session posts.
3. Add `https://<public-host>/mcp` as a custom connector on Grok Bot. Complete Network sign-in. Do not paste a long-lived token unless this is a one-off check.
4. Ask Grok Bot to call `read_localhost_main_agent_history` with that `historyDate`.
5. The result is schema `localhost.main-agent.history`, `storage` `network`, the pinned agent's id and name, and that day's stored turns.

A one-off check without OAuth:

```
curl -sS https://<public-host>/mcp \
  -H "Authorization: Bearer <network-access-token>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_localhost_main_agent_history","arguments":{"historyDate":"YYYY-MM-DD"}}}'
```

Do not submit the Grok marketplace form from this repository. Grok listing is still coming soon. Grok Bot can add a custom connector once the HTTPS URL and sign-in work.
