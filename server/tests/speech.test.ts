import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
// The Mac's narration renderer, with a stand-in for the Kokoro worker and a throwaway database.
const dir = mkdtempSync(`${tmpdir()}/speech-`);
process.env.TOURS_DB_PATH = `${dir}/t.sqlite`;
process.env.TTS_PYTHON = new URL("./fixtures/fake-tts.ts", import.meta.url).pathname;
process.env.FAKE_TTS_LOG = `${dir}/asked.log`;
writeFileSync(process.env.FAKE_TTS_LOG, "");
const { speech, renderAhead, renderGuideAhead, speechQueue } = await import("../src/speech");
const { partSentences, HANDOFF_PHRASES, sentences } = await import("../../shared/speech");
const asked = () => readFileSync(process.env.FAKE_TTS_LOG!, "utf8").split("\n").filter(Boolean);
const idle = async () => { for (let i = 0; i < 200 && (speechQueue().rendering || speechQueue().ahead || speechQueue().urgent); i++) await Bun.sleep(20); };

test("a sentence is rendered once, however many ask, and comes back from the database after", async () => {
  const [a, b, a2] = await speech(["The tower is old.", "It has a ramp.", "The tower is old."]);
  expect(a?.text).toBe("The tower is old.");
  expect(a?.words.map((w) => w.offset)).toEqual([0, 4, 10, 13]);
  expect(Buffer.from(a!.mp3, "base64").toString()).toBe("mp3:The tower is old.");
  expect(a2?.mp3).toBe(a!.mp3);
  expect(b?.skip).toBe(1681);
  const again = await speech(["The tower is old."]);
  expect(again[0]?.mp3).toBe(a!.mp3);
  expect(asked().filter((t) => t === "The tower is old.").length).toBe(1);
});

test("a sentence a phone is waiting for goes ahead of the rendering ahead", async () => {
  renderAhead(["Ahead one.", "Ahead two.", "Ahead three.", "Ahead four."]);
  const [now] = await speech(["Needed now."]);
  expect(now?.text).toBe("Needed now.");
  const order = asked();
  // at most the one already being rendered came first
  expect(order.indexOf("Needed now.")).toBeLessThan(order.indexOf("Ahead three.") < 0 ? Infinity : order.indexOf("Ahead three."));
  await idle();
  expect(asked()).toContain("Ahead four.");
});

test("one that can't be made is null and isn't kept: the phone says it itself", async () => {
  const [bad, good] = await speech(["FAIL this one.", "But this works."]);
  expect(bad).toBeNull();
  expect(good?.text).toBe("But this works.");
  await speech(["FAIL this one."]);
  expect(asked().filter((t) => t === "FAIL this one.").length).toBe(2);
});

test("a block's story is rendered ahead as the phone will ask for it: whole sentences, markers gone, every handoff phrasing", async () => {
  const story = [{ text: "The [[church:church]] was built in 1630. It burned twice." }, { text: "Look up! There will be more action at The Round Tower." }];
  renderGuideAhead({ story } as any);
  await idle();
  const said = asked();
  expect(said).toContain("The church was built in 1630.");
  expect(said).toContain("It burned twice.");
  expect(said).toContain("Look up!");
  expect(said).toContain("You should check out the Round Tower next.");
  expect(said.filter((t) => t.includes("Round Tower")).length).toBe(HANDOFF_PHRASES.length);
  expect(partSentences(story[1].text)).not.toContain("There will be more action at The Round Tower.");
});

test("sentences: whole sentences with where they start, closing quotes kept, an unfinished tail is one too", () => {
  expect(sentences(" He said “go.” Then left… and")).toEqual([{ text: "He said “go.”", at: 1 }, { text: "Then left…", at: 15 }, { text: "and", at: 26 }]);
  expect(sentences("")).toEqual([]);
});
