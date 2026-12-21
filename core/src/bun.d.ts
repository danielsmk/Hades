/** Declarații minime Bun/Node pentru typecheck strict fără dependențe. */
declare const Bun: {
  serve(options: {
    hostname: string;
    port: number;
    fetch: (req: Request) => Promise<Response> | Response;
  }): { port: number; stop(closeActiveConnections?: boolean): void };
  sleep(ms: number): Promise<void>;
  which(cmd: string): string | null;
  spawn(argv: string[], opts?: {
    cwd?: string; stdout?: string; stderr?: string;
    stdio?: Array<"inherit" | "pipe" | "ignore" | number>;
    env?: Record<string, string | undefined>;
  }): {
    stdout: ReadableStream<Uint8Array>;
    stderr: ReadableStream<Uint8Array>;
    exited: Promise<number>;
    kill(signal?: number | string): void;
  };
};
declare const process: {
  platform: string;
  getuid(): number;
  env: Record<string, string | undefined>;
  argv: string[];
  exit(code?: number): never;
  stdout: { write(s: string): void };
  stdin: {
    setEncoding(enc: string): void;
    on(event: string, fn: (chunk: string) => void): void;
  };
  stderr: { write(s: string): void };
};
declare const console: {
  log(...args: unknown[]): void;
  error(...args: unknown[]): void;
};
interface ImportMeta {
  dir: string;
}

interface Buffer extends Uint8Array {
  toString(enc?: string, start?: number, end?: number): string;
  subarray(start?: number, end?: number): Buffer;
  includes(v: number): boolean;
  equals(other: Uint8Array): boolean;
  write(s: string, offset?: number, enc?: string): number;
  writeUInt32BE(v: number, offset: number): number;
  writeUInt16BE(v: number, offset: number): number;
  writeUInt16LE(v: number, offset: number): number;
  readUInt32BE(offset: number): number;
  readUInt16BE(offset: number): number;
  readUInt16LE(offset: number): number;
}
declare const Buffer: {
  byteLength(s: string, enc?: string): number;
  from(s: string | Uint8Array | number[], enc?: string): Buffer;
  alloc(n: number): Buffer;
  concat(list: Uint8Array[], total?: number): Buffer;
};
declare module "node:crypto" {
  export function createHash(algo: string): { update(data: string | Uint8Array): { digest(enc: string): string } };
  export function randomUUID(): string;
  export function randomBytes(n: number): Uint8Array;
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}
declare module "node:fs" {
  export const constants: {
    O_RDONLY: number; O_WRONLY: number; O_CREAT: number; O_TRUNC: number; O_EXCL: number; O_NONBLOCK: number;
    O_DIRECTORY: number; O_NOFOLLOW: number;
  };
  export function appendFileSync(path: string, data: string): void;
  export function chmodSync(path: string, mode: number): void;
  export function closeSync(fd: number): void;
  export function copyFileSync(src: string, dest: string): void;
  export function existsSync(path: string): boolean;
  export function fstatSync(fd: number): { size: number; nlink: number; mode: number; dev: number; ino: number; uid: number; isFile(): boolean; isDirectory(): boolean };
  export function fchmodSync(fd: number, mode: number): void;
  export function lstatSync(path: string): { nlink: number; mode: number; dev: number; ino: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean };
  export function realpathSync(path: string): string;
  export function mkdirSync(path: string, opts?: { recursive?: boolean; mode?: number }): void;
  export function openSync(path: string, flags: string | number, mode?: number): number;
  export function readFileSync(path: string): Uint8Array;
  export function readFileSync(path: string, enc: string): string;
  export function readFileSync(fd: number, enc: string): string;
  export function readFileSync(fd: number): Buffer;
  export function rmSync(path: string, opts?: { recursive?: boolean; force?: boolean }): void;
  export function readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null): number;
  export function readdirSync(path: string): string[];
  export function readdirSync(path: string, opts: { withFileTypes: true }): Array<{ name: string; isDirectory(): boolean }>;
  export function statSync(path: string): { size: number; mode: number; mtimeMs: number; isFile(): boolean };
  export function linkSync(existingPath: string, newPath: string): void;
  export function symlinkSync(target: string, path: string, type?: string): void;
  export function unlinkSync(path: string): void;
  export function writeFileSync(path: string, data: string | Uint8Array, opts?: { mode?: number }): void;
  export function writeFileSync(fd: number, data: string | Uint8Array): void;
  export function writeSync(fd: number, data: string): number;
  export function renameSync(oldPath: string, newPath: string): void;
  export function mkdtempSync(prefix: string): string;
}
declare module "node:path" {
  export function dirname(p: string): string;
  export function basename(p: string): string;
  export function isAbsolute(p: string): boolean;
  export function join(...parts: string[]): string;
  export function normalize(p: string): string;
  export function relative(from: string, to: string): string;
  export function resolve(...parts: string[]): string;
  export const sep: string;
}
declare module "node:os" {
  export function tmpdir(): string;
}
/** bun:sqlite — doar suprafața folosită de indexul FTS5 (built-in, zero deps). */
declare module "bun:sqlite" {
  export class Database {
    constructor(path: string);
    run(sql: string, params?: unknown[]): void;
    query(sql: string): { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown };
    close(): void;
  }
}
