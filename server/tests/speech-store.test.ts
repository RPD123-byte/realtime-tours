import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { SPEECH_VOICE } from "@shared/speech";
import { speechKey } from "../src/media/speech";
import { TourStore } from "../src/storage/db";

test("speech clips are stored atomically on disk with metadata in SQLite, and missing files report absent", () => {
  const dir = mkdtempSync(`${tmpdir()}/speech-store-`);
  const store = new TourStore({ dbPath: `${dir}/tours.sqlite`, speechDir: `${dir}/speech` });
  try {
    const text = "The spire rises above the old square.";
    const key = speechKey(text);
    const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4, 5]);

    store.saveSpeech(SPEECH_VOICE, key, { text, duration: 2.5, skip: 1681, words: [{ offset: 0, start: 0 }], mp3 });

    const filePath = store.speechFiles.pathFor(SPEECH_VOICE, key);
    expect(existsSync(filePath)).toBe(true);
    expect(store.hasSpeech(SPEECH_VOICE, key)).toBe(true);
    const got = store.getSpeech(SPEECH_VOICE, key);
    expect(got?.text).toBe(text);
    expect(Buffer.from(got!.mp3)).toEqual(Buffer.from(mp3));

    // If the file on disk disappears, hasSpeech/getSpeech report absent rather than returning empty audio.
    unlinkSync(filePath);
    expect(store.hasSpeech(SPEECH_VOICE, key)).toBe(false);
    expect(store.getSpeech(SPEECH_VOICE, key)).toBeNull();
  } finally {
    store.close();
  }
});
