import { createServer } from "./app";

const running = createServer();
console.log(`realtime-tours server on :${running.port}  (ws path /ws)`);

function shutdown(signal: string) {
  console.log(`received ${signal}, shutting down cleanly...`);
  running.close();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
