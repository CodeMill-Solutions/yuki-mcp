import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'fs';
import { extname, isAbsolute, relative, resolve, sep } from 'path';

/** Default cap for `upload_document_from_path`: 25 MiB. */
export const DEFAULT_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Shared client-facing error for a path that cannot be uploaded because it is
 * missing, unreadable, or outside `YUKI_UPLOAD_DIR`. The wording does not say
 * which of those is true, and it does not include the path.
 */
export const UPLOAD_FILE_UNAVAILABLE = 'The requested file could not be read';

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46]; // %PDF
const UPLOAD_DIR_UNREADABLE = 'YUKI_UPLOAD_DIR is not a readable directory';

/** Trimmed `YUKI_UPLOAD_DIR`, or undefined when uploads are unrestricted. */
export function resolveUploadDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env['YUKI_UPLOAD_DIR']?.trim();
  return value ? value : undefined;
}

/**
 * Maximum upload size in bytes. Unset or empty uses {@link DEFAULT_UPLOAD_MAX_BYTES}.
 * A set value must be a positive integer.
 */
export function resolveUploadMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['YUKI_UPLOAD_MAX_BYTES']?.trim();
  if (!raw) return DEFAULT_UPLOAD_MAX_BYTES;
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error('YUKI_UPLOAD_MAX_BYTES must be a positive integer number of bytes');
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new Error('YUKI_UPLOAD_MAX_BYTES must be a positive integer number of bytes');
  }
  return value;
}

/**
 * Startup messages for stderr. Empty when `YUKI_UPLOAD_DIR` is set and readable.
 * Warnings never go to stdout: that stream is reserved for JSON-RPC.
 */
export function uploadStartupWarnings(env: NodeJS.ProcessEnv = process.env): string[] {
  const warnings: string[] = [];
  const uploadDir = resolveUploadDir(env);
  if (!uploadDir) {
    warnings.push(
      '[yuki-mcp] Warning: YUKI_UPLOAD_DIR is not set — upload_document_from_path can read any PDF ' +
        'the server process can access. Set YUKI_UPLOAD_DIR to restrict uploads to one directory.',
    );
  } else {
    try {
      resolveAllowedDir(uploadDir);
    } catch {
      warnings.push(`[yuki-mcp] Warning: ${UPLOAD_DIR_UNREADABLE}.`);
    }
  }

  try {
    resolveUploadMaxBytes(env);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    warnings.push(`[yuki-mcp] Warning: ${message}`);
  }

  return warnings;
}

function hasPdfExtension(filePath: string): boolean {
  return extname(filePath).toLowerCase() === '.pdf';
}

function isInsideDir(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  if (rel === '' || isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

function unavailable(): never {
  throw new Error(UPLOAD_FILE_UNAVAILABLE);
}

function hasPdfMagic(buffer: Buffer): boolean {
  return buffer.length >= PDF_MAGIC.length && PDF_MAGIC.every((byte, i) => buffer[i] === byte);
}

/** Windows UNC and device paths, rejected before any filesystem call. */
function isUncOrDevicePath(filePath: string): boolean {
  if (process.platform !== 'win32') return false;
  const normalized = filePath.replace(/\//g, '\\');
  return normalized.startsWith('\\\\');
}

function resolveAllowedDir(uploadDir: string): string {
  try {
    const realDir = realpathSync(uploadDir);
    if (!statSync(realDir).isDirectory()) {
      throw new Error(UPLOAD_DIR_UNREADABLE);
    }
    return realDir;
  } catch (err) {
    if (err instanceof Error && err.message === UPLOAD_DIR_UNREADABLE) throw err;
    throw new Error(UPLOAD_DIR_UNREADABLE);
  }
}

function openFlags(): number {
  let flags = constants.O_RDONLY;
  if (typeof constants.O_NOFOLLOW === 'number') flags |= constants.O_NOFOLLOW;
  // Non-blocking so a FIFO cannot stall the open; fstat then rejects it.
  if (typeof constants.O_NONBLOCK === 'number') flags |= constants.O_NONBLOCK;
  return flags;
}

function readBounded(fd: number, maxBytes: number): Buffer {
  const chunks: Buffer[] = [];
  let total = 0;
  const scratch = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1));
  while (total <= maxBytes) {
    const want = Math.min(scratch.length, maxBytes + 1 - total);
    const n = readSync(fd, scratch, 0, want, null);
    if (n === 0) break;
    chunks.push(Buffer.from(scratch.subarray(0, n)));
    total += n;
  }
  if (total > maxBytes) {
    throw new Error(`The requested file exceeds the maximum upload size of ${maxBytes} bytes`);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Read a local PDF for `upload_document_from_path`.
 *
 * When `YUKI_UPLOAD_DIR` is set, the directory is validated first, then
 * `filePath` is resolved with realpath (symlinks followed) and must land
 * inside the real path of that directory. The file must be a regular file no
 * larger than `YUKI_UPLOAD_MAX_BYTES` and must start with `%PDF`. A `.pdf`
 * extension is required only when `YUKI_UPLOAD_DIR` is set, so unrestricted
 * setups keep accepting PDF files whose names have no extension.
 */
export function readPdfUpload(filePath: string, env: NodeJS.ProcessEnv = process.env): Buffer {
  if (!filePath) unavailable();

  const uploadDir = resolveUploadDir(env);
  // Validate the configured directory before touching the requested path, so a
  // bad YUKI_UPLOAD_DIR cannot be used to probe whether a file exists.
  const realDir = uploadDir ? resolveAllowedDir(uploadDir) : undefined;

  if (isUncOrDevicePath(filePath)) unavailable();

  if (realDir && !hasPdfExtension(filePath)) {
    throw new Error('The requested file is not a PDF');
  }

  let realFile: string;
  try {
    realFile = realpathSync(resolve(filePath));
  } catch {
    unavailable();
  }

  if (realDir && !isInsideDir(realDir, realFile)) {
    unavailable();
  }

  // The resolved name is the file that will be read, so it must be a PDF too.
  if (realDir && !hasPdfExtension(realFile)) {
    throw new Error('The requested file is not a PDF');
  }

  const maxBytes = resolveUploadMaxBytes(env);
  let fd: number | undefined;
  try {
    try {
      fd = openSync(realFile, openFlags());
    } catch {
      unavailable();
    }

    let stats;
    try {
      stats = fstatSync(fd);
    } catch {
      unavailable();
    }

    if (!stats.isFile()) {
      throw new Error('The requested path is not a regular file');
    }

    if (stats.size > maxBytes) {
      throw new Error(`The requested file exceeds the maximum upload size of ${maxBytes} bytes`);
    }

    let buffer: Buffer;
    try {
      buffer = readBounded(fd, maxBytes);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('The requested file exceeds the maximum upload size')) {
        throw err;
      }
      unavailable();
    }

    if (!hasPdfMagic(buffer)) {
      throw new Error('The requested file does not appear to be a PDF');
    }

    return buffer;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
