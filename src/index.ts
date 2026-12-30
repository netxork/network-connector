import { startConnector } from "./server.js";

const port = Number(process.env.PORT ?? "3001");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("PORT must be a TCP port.");
  process.exit(1);
}

const running = await startConnector({
  port,
  host: "0.0.0.0",
  supabaseUrl: process.env.NETWORK_SUPABASE_URL,
  publishableKey: process.env.NETWORK_PUBLISHABLE_KEY,
  publicUrl: process.env.NETWORK_CONNECTOR_PUBLIC_URL,
});

console.log(`Network connector listening on ${running.url}`);
