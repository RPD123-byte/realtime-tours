// bun scripts/export-logs.ts [YYYY-MM-DD] > review.jsonl
import { readdirSync, readFileSync } from "node:fs";
const dir = new URL("../server/data/logs/", import.meta.url);
for (const file of readdirSync(dir).filter(f => f.endsWith(".jsonl") && (!process.argv[2] || f.startsWith(process.argv[2]))).sort()) {
  for (const line of readFileSync(new URL(file, dir), "utf8").split("\n").filter(Boolean)) {
    const row = JSON.parse(line);
    if (row.event === "client.batch") {
      for (const event of row.data.events) console.log(JSON.stringify({ ...event, device: row.data.device, received_at: row.ts }));
    } else console.log(line);
  }
}
