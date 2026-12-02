// Ambient types for the Bun runtime APIs used by the server (keeps server/ zero-dependency).
interface ImportMeta {
  readonly main: boolean;
}

interface Console {
  [Symbol.asyncIterator](): AsyncIterableIterator<string>;
}

declare module "bun" {
  export interface ServerWebSocket<T = undefined> {
    data: T;
    send(data: string | ArrayBuffer | Uint8Array): number;
    close(code?: number, reason?: string): void;
  }

  export interface SocketAddress {
    address: string;
    port: number;
    family: "IPv4" | "IPv6";
  }

  export interface Server<T = undefined> {
    readonly port: number;
    readonly hostname: string;
    readonly url: URL;
    stop(closeActiveConnections?: boolean): void;
    requestIP(req: Request): SocketAddress | null;
    upgrade(req: Request, options?: { data?: T }): boolean;
  }

  export interface FileSink {
    write(chunk: string | Uint8Array): number;
    flush(): void | Promise<void>;
    end(): void | Promise<void>;
  }

  export interface Subprocess<
    In extends "pipe" | "ignore" | "inherit" = "ignore",
    Out extends "pipe" | "ignore" | "inherit" = "pipe",
    Err extends "pipe" | "ignore" | "inherit" = "pipe",
  > {
    readonly pid: number;
    readonly stdin: In extends "pipe" ? FileSink : undefined;
    readonly stdout: Out extends "pipe" ? ReadableStream<Uint8Array> : undefined;
    readonly stderr: Err extends "pipe" ? ReadableStream<Uint8Array> : undefined;
    readonly exited: Promise<number>;
    kill(signal?: number | NodeJS.Signals): void;
  }

  export interface ServeOptions<T> {
    port?: number;
    hostname?: string;
    fetch(req: Request, server: Server<T>): Response | Promise<Response> | undefined | Promise<undefined>;
    websocket?: {
      idleTimeout?: number;
      maxPayloadLength?: number;
      open?(ws: ServerWebSocket<T>): void;
      message(ws: ServerWebSocket<T>, message: string | Buffer): void;
      close?(ws: ServerWebSocket<T>, code: number, reason: string): void;
    };
  }
}

declare module "bun:sqlite" {
  export interface Statement<T = unknown> {
    get(...params: unknown[]): T | null;
    all(...params: unknown[]): T[];
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  }

  export class Database {
    constructor(filename?: string, options?: { readonly?: boolean; create?: boolean; readwrite?: boolean });
    exec(sql: string): void;
    query<T = unknown>(sql: string): Statement<T>;
    transaction<Args extends unknown[], R>(fn: (...args: Args) => R): (...args: Args) => R;
    close(throwOnError?: boolean): void;
  }
}

declare module "bun:test" {
  export function test(name: string, fn: () => unknown, timeout?: number): void;
  export function describe(name: string, fn: () => void): void;
  export function beforeEach(fn: () => unknown): void;
  export function afterEach(fn: () => unknown): void;
  export function afterAll(fn: () => unknown): void;
  export function expect(actual: unknown): any;
  export const mock: {
    <T extends (...args: any[]) => any>(fn?: T): T & { mock: { calls: unknown[][] } };
    module(specifier: string, factory: () => Record<string, unknown>): void;
  };
}

declare namespace Bun {
  const main: string;
  function serve<T = undefined>(options: import("bun").ServeOptions<T>): import("bun").Server<T>;
  function spawn<
    In extends "pipe" | "ignore" | "inherit" = "ignore",
    Out extends "pipe" | "ignore" | "inherit" = "pipe",
    Err extends "pipe" | "ignore" | "inherit" = "pipe",
  >(
    cmd: string[],
    options?: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      stdin?: In;
      stdout?: Out;
      stderr?: Err;
    },
  ): import("bun").Subprocess<In, Out, Err>;
  function file(path: string | URL): Blob;
  function sleep(ms: number): Promise<void>;
}
