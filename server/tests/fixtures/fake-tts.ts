#!/usr/bin/env bun
// Stands in for src/media/speak.py in tests: answers each sentence with made-up audio, and logs what it was asked, in order.
import { appendFileSync } from "node:fs";

const logFlagIdx = process.argv.indexOf("--log");
const log = (logFlagIdx >= 0 ? process.argv[logFlagIdx + 1] : undefined) || process.env.FAKE_TTS_LOG;
console.log(JSON.stringify({ ready: true, device: "fake" }));
for await (const line of console) {
  const { id, text } = JSON.parse(line);
  if (log) appendFileSync(log, text + "\n");
  await Bun.sleep(Number(process.env.FAKE_TTS_MS || 20));
  if (text.includes("FAIL")) {
    console.log(JSON.stringify({ id, error: "bad text" }));
    continue;
  }
  const words = [...text.matchAll(/\S+/g)].map((m: RegExpMatchArray, i: number) => ({ offset: m.index, start: i * 0.3 }));
  console.log(JSON.stringify({ id, duration: words.length * 0.3, skip: 1681, words, mp3: Buffer.from("mp3:" + text).toString("base64") }));
}
