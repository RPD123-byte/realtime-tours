import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const DEFAULT_SPEECH_DIR = resolve(new URL("../../data/speech", import.meta.url).pathname);

/**
 * File-backed storage for rendered MP3 narration clips:
 *   <root>/<voice>/<key[0..2]>/<key>.mp3
 *
 * Sharding by the first 2 hex characters keeps directory sizes small (~100 files/dir for 27k clips),
 * and atomic temp-file + rename writes guarantee readers never observe partial MP3 files.
 */
export class SpeechFileStore {
  private createdDirs = new Set<string>();

  constructor(public readonly rootDir: string = DEFAULT_SPEECH_DIR) {}

  pathFor(voice: string, key: string): string {
    const safeVoice = voice.replace(/[^A-Za-z0-9._-]/g, "_");
    const safeKey = key.replace(/[^A-Za-z0-9._-]/g, "_");
    const shard = safeKey.slice(0, 2) || "00";
    return join(this.rootDir, safeVoice, shard, `${safeKey}.mp3`);
  }

  has(voice: string, key: string): boolean {
    return existsSync(this.pathFor(voice, key));
  }

  read(voice: string, key: string): Uint8Array | null {
    const file = this.pathFor(voice, key);
    if (!existsSync(file)) return null;
    try {
      const buf = readFileSync(file);
      return buf.byteLength > 0 ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : null;
    } catch {
      return null;
    }
  }

  write(voice: string, key: string, mp3: Uint8Array): string {
    const file = this.pathFor(voice, key);
    const dir = dirname(file);
    if (!this.createdDirs.has(dir)) {
      mkdirSync(dir, { recursive: true });
      this.createdDirs.add(dir);
    }
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      writeFileSync(tmp, mp3);
      renameSync(tmp, file);
    } catch (err) {
      try { unlinkSync(tmp); } catch { /* ignore */ }
      throw err;
    }
    return file;
  }
}
