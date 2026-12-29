import { readFileSync, realpathSync, statSync } from 'fs';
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
      const realDir = realpathSync(uploadDir);
      if (!statSync(realDir).isDirectory()) {
        warnings.push(`[yuki-mcp] Warning: YUKI_UPLOAD_DIR is set but is not a directory.`);
      }
    } catch {
      warnings.push(`[yuki-mcp] Warning: YUKI_UPLOAD_DIR is set but is not a readable directory.`);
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

/**
 * Read a local PDF for `upload_document_from_path`.
 *
 * When `YUKI_UPLOAD_DIR` is set, `filePath` is resolved with realpath (symlinks
 * followed) and must land inside the real path of that directory. The file must
 * be a regular file no larger than `YUKI_UPLOAD_MAX_BYTES`, with a `.pdf`
 * extension and a `%PDF` header.
 */
export function readPdfUpload(filePath: string, env: NodeJS.ProcessEnv = process.env): Buffer {
  if (!filePath || !hasPdfExtension(filePath)) {
    throw new Error('The requested file is not a PDF');
  }

  const uploadDir = resolveUploadDir(env);
  let realFile: string;
  try {
    realFile = realpathSync(resolve(filePath));
  } catch {
    unavailable();
  }

  if (uploadDir) {
    let realDir: string;
    try {
      realDir = realpathSync(uploadDir);
    } catch {
      throw new Error('YUKI_UPLOAD_DIR is not a readable directory');
    }
    if (!statSync(realDir).isDirectory()) {
      throw new Error('YUKI_UPLOAD_DIR is not a readable directory');
    }
    if (!isInsideDir(realDir, realFile)) {
      unavailable();
    }
  }

  // The resolved name is the file that will be read, so it must be a PDF too.
  if (!hasPdfExtension(realFile)) {
    throw new Error('The requested file is not a PDF');
  }

  let stats;
  try {
    stats = statSync(realFile);
  } catch {
    unavailable();
  }

  if (!stats.isFile()) {
    throw new Error('The requested path is not a regular file');
  }

  const maxBytes = resolveUploadMaxBytes(env);
  if (stats.size > maxBytes) {
    throw new Error(`The requested file exceeds the maximum upload size of ${maxBytes} bytes`);
  }

  let buffer: Buffer;
  try {
    buffer = readFileSync(realFile);
  } catch {
    unavailable();
  }

  if (buffer.length > maxBytes) {
    throw new Error(`The requested file exceeds the maximum upload size of ${maxBytes} bytes`);
  }

  if (!hasPdfMagic(buffer)) {
    throw new Error('The requested file does not appear to be a PDF');
  }

  return buffer;
}
