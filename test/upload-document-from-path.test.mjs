// Runs against the build: `npm run build` first, or `npm test`, which does both.
// No request leaves the machine: axios.post is replaced by a simulated Yuki.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import axios from 'axios';
import { YukiClient } from '../dist/yuki-client.js';
import { registerDocumentTools } from '../dist/tools/documents.js';
import { DEFAULT_UPLOAD_MAX_BYTES, UPLOAD_FILE_UNAVAILABLE } from '../dist/upload-file.js';

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

function envelope(body) {
  return `<Envelope><Body>${body}</Body></Envelope>`;
}

function setup(t) {
  const calls = [];
  t.mock.method(axios, 'post', async (url, body, config) => {
    const method = config.headers.SOAPAction.split('/').pop().replace('"', '');
    calls.push({ method, url, body });
    if (method === 'Authenticate') {
      return {
        data: envelope(
          '<AuthenticateResponse><AuthenticateResult>session-1</AuthenticateResult></AuthenticateResponse>',
        ),
      };
    }
    return {
      data: envelope(`<${method}Response><${method}Result>uploaded</${method}Result></${method}Response>`),
    };
  });
  const client = new YukiClient('default-key', 'admin-1', new Map(), 'https://nl.example/ws/');
  const handlers = {};
  const server = {
    registerTool(name, _schema, handler) {
      handlers[name] = handler;
    },
  };
  registerDocumentTools(server, client);
  return { calls, handlers };
}

function withEnv(t, vars) {
  const previous = {};
  for (const [key, value] of Object.entries(vars)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function tempWorkspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'yuki-upload-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const uploadDir = join(root, 'uploads');
  const outsideDir = join(root, 'outside');
  mkdirSync(uploadDir);
  mkdirSync(outsideDir);
  return { root, uploadDir, outsideDir };
}

function writePdf(dir, name, bytes = PDF_BYTES) {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

async function upload(handlers, filePath) {
  const response = await handlers.upload_document_from_path({
    filePath,
    administrationId: 'admin-1',
  });
  return { response, result: JSON.parse(response.content[0].text) };
}

test('a valid PDF inside YUKI_UPLOAD_DIR is uploaded through the SOAP client', async (t) => {
  const { uploadDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const filePath = writePdf(uploadDir, 'invoice.pdf');
  const { calls, handlers } = setup(t);

  const { response, result } = await upload(handlers, filePath);

  assert.equal(response.isError, undefined);
  assert.equal(result.success, true);
  assert.equal(result.fileName, 'invoice.pdf');
  assert.equal(result.fileSizeBytes, PDF_BYTES.length);
  assert.deepEqual(
    calls.map((c) => c.method),
    ['Authenticate', 'UploadDocumentWithData'],
  );
  assert.ok(calls[1].body.includes(PDF_BYTES.toString('base64')));
  assert.match(calls[1].body, /<fileName>invoice\.pdf<\/fileName>/);
});

test('a ../ path that leaves YUKI_UPLOAD_DIR is rejected with a neutral error', async (t) => {
  const { uploadDir, outsideDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  writePdf(outsideDir, 'secret.pdf');
  const traversal = join(uploadDir, '..', 'outside', 'secret.pdf');
  const { calls, handlers } = setup(t);

  const { response, result } = await upload(handlers, traversal);

  assert.equal(response.isError, true);
  assert.equal(result.success, false);
  assert.equal(result.error, UPLOAD_FILE_UNAVAILABLE);
  assert.equal(result.error.includes(traversal), false);
  assert.equal(calls.length, 0);
});

test('an absolute path outside YUKI_UPLOAD_DIR is rejected with a neutral error', async (t) => {
  const { uploadDir, outsideDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const outside = writePdf(outsideDir, 'secret.pdf');
  const { calls, handlers } = setup(t);

  const { response, result } = await upload(handlers, outside);

  assert.equal(response.isError, true);
  assert.equal(result.error, UPLOAD_FILE_UNAVAILABLE);
  assert.equal(result.error.includes(outside), false);
  assert.equal(calls.length, 0);
});

test('a symlink inside YUKI_UPLOAD_DIR that points outside is rejected', async (t) => {
  const { uploadDir, outsideDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const outside = writePdf(outsideDir, 'secret.pdf');
  const link = join(uploadDir, 'escape.pdf');
  symlinkSync(outside, link);
  const { calls, handlers } = setup(t);

  const { response, result } = await upload(handlers, link);

  assert.equal(response.isError, true);
  assert.equal(result.error, UPLOAD_FILE_UNAVAILABLE);
  assert.equal(calls.length, 0);
});

test('a missing path and a path outside the upload dir share the same error', async (t) => {
  const { uploadDir, outsideDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const missing = join(uploadDir, 'missing.pdf');
  const outside = writePdf(outsideDir, 'secret.pdf');
  const { handlers } = setup(t);

  const missingResult = await upload(handlers, missing);
  const outsideResult = await upload(handlers, outside);

  assert.equal(missingResult.result.error, UPLOAD_FILE_UNAVAILABLE);
  assert.equal(outsideResult.result.error, missingResult.result.error);
  assert.equal(missingResult.result.error.includes('missing.pdf'), false);
});

test('an unreadable file is reported with the same neutral error', async (t) => {
  const { uploadDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const filePath = writePdf(uploadDir, 'locked.pdf');
  chmodSync(filePath, 0);
  t.after(() => {
    try {
      chmodSync(filePath, 0o644);
    } catch {
      // The temp directory may already have been removed.
    }
  });
  const { handlers } = setup(t);

  const { result } = await upload(handlers, filePath);

  // Root can still read mode 000; skip the assertion in that environment.
  if (process.getuid?.() === 0) return;
  assert.equal(result.error, UPLOAD_FILE_UNAVAILABLE);
});

test('a file larger than YUKI_UPLOAD_MAX_BYTES is rejected before it is uploaded', async (t) => {
  const { uploadDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: '32' });
  const filePath = writePdf(uploadDir, 'big.pdf', Buffer.concat([PDF_BYTES, Buffer.alloc(64, 0x20)]));
  const { calls, handlers } = setup(t);

  const { response, result } = await upload(handlers, filePath);

  assert.equal(response.isError, true);
  assert.match(result.error, /maximum upload size of 32 bytes/);
  assert.equal(calls.length, 0);
});

test('the default maximum upload size is 25 MiB', () => {
  assert.equal(DEFAULT_UPLOAD_MAX_BYTES, 25 * 1024 * 1024);
});

test('a directory named like a PDF is rejected as a non-regular file', async (t) => {
  const { uploadDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const dirPath = join(uploadDir, 'folder.pdf');
  mkdirSync(dirPath);
  const { calls, handlers } = setup(t);

  const { response, result } = await upload(handlers, dirPath);

  assert.equal(response.isError, true);
  assert.equal(result.error, 'The requested path is not a regular file');
  assert.equal(calls.length, 0);
});

test('a FIFO is rejected as a non-regular file', async (t) => {
  const { uploadDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const fifoPath = join(uploadDir, 'pipe.pdf');
  execFileSync('mkfifo', [fifoPath]);
  const { calls, handlers } = setup(t);

  const { response, result } = await upload(handlers, fifoPath);

  assert.equal(response.isError, true);
  assert.equal(result.error, 'The requested path is not a regular file');
  assert.equal(calls.length, 0);
});

test('a non-PDF extension is rejected even when the content starts with %PDF', async (t) => {
  const { uploadDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const filePath = writePdf(uploadDir, 'invoice.txt');
  const { calls, handlers } = setup(t);

  const { response, result } = await upload(handlers, filePath);

  assert.equal(response.isError, true);
  assert.equal(result.error, 'The requested file is not a PDF');
  assert.equal(calls.length, 0);
});

test('a .pdf file whose content is not a PDF is rejected', async (t) => {
  const { uploadDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const filePath = join(uploadDir, 'invoice.pdf');
  writeFileSync(filePath, 'not a pdf');
  const { calls, handlers } = setup(t);

  const { response, result } = await upload(handlers, filePath);

  assert.equal(response.isError, true);
  assert.equal(result.error, 'The requested file does not appear to be a PDF');
  assert.equal(calls.length, 0);
});

test('a .PDF extension is accepted', async (t) => {
  const { uploadDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const filePath = writePdf(uploadDir, 'invoice.PDF');
  const { handlers } = setup(t);

  const { result } = await upload(handlers, filePath);

  assert.equal(result.success, true);
  assert.equal(result.fileName, 'invoice.PDF');
});

test('without YUKI_UPLOAD_DIR a PDF outside any upload directory can still be read', async (t) => {
  const { outsideDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: undefined, YUKI_UPLOAD_MAX_BYTES: undefined });
  const filePath = writePdf(outsideDir, 'legacy.pdf');
  const { calls, handlers } = setup(t);

  const { result } = await upload(handlers, filePath);

  assert.equal(result.success, true);
  assert.equal(calls.at(-1).method, 'UploadDocumentWithData');
});

test('without YUKI_UPLOAD_DIR a PDF whose name has no extension can still be read', async (t) => {
  const { outsideDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: undefined, YUKI_UPLOAD_MAX_BYTES: undefined });
  const filePath = writePdf(outsideDir, 'download-8f3a');
  const { calls, handlers } = setup(t);

  const { result } = await upload(handlers, filePath);

  assert.equal(result.success, true);
  assert.equal(calls.at(-1).method, 'UploadDocumentWithData');
});

test('an invalid YUKI_UPLOAD_DIR returns the same error for missing and existing paths', async (t) => {
  const { root, outsideDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: join(root, 'missing-dir'), YUKI_UPLOAD_MAX_BYTES: undefined });
  const existing = writePdf(outsideDir, 'secret.pdf');
  const missing = join(outsideDir, 'no-such.pdf');
  const { calls, handlers } = setup(t);

  const existingResult = await upload(handlers, existing);
  const missingResult = await upload(handlers, missing);

  assert.equal(existingResult.result.error, 'YUKI_UPLOAD_DIR is not a readable directory');
  assert.equal(missingResult.result.error, existingResult.result.error);
  assert.equal(calls.length, 0);
});

test('a UNC path is rejected on Windows before the filesystem is touched', async (t) => {
  if (process.platform !== 'win32') return;
  const { uploadDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: uploadDir, YUKI_UPLOAD_MAX_BYTES: undefined });
  const { calls, handlers } = setup(t);

  for (const filePath of ['\\\\evil\\share\\invoice.pdf', '//evil/share/invoice.pdf']) {
    const { response, result } = await upload(handlers, filePath);
    assert.equal(response.isError, true);
    assert.equal(result.error, UPLOAD_FILE_UNAVAILABLE);
  }
  assert.equal(calls.length, 0);
});

test('a path starting with // is still accepted on POSIX', async (t) => {
  if (process.platform === 'win32') return;
  const { outsideDir } = tempWorkspace(t);
  withEnv(t, { YUKI_UPLOAD_DIR: undefined, YUKI_UPLOAD_MAX_BYTES: undefined });
  const filePath = writePdf(outsideDir, 'legacy.pdf');
  const doubled = `/${filePath}`;
  const { calls, handlers } = setup(t);

  const { result } = await upload(handlers, doubled);

  assert.equal(result.success, true);
  assert.equal(calls.at(-1).method, 'UploadDocumentWithData');
});

test('startup warns on stderr when YUKI_UPLOAD_DIR is unset', async () => {
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, ['dist/index.js'], {
    env: { ...process.env, YUKI_API_KEY: 'ci-placeholder', YUKI_UPLOAD_DIR: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const stdout = [];
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stdin.write(
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}\n',
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`startup timed out; stderr: ${stderr}`)), 5000);
    child.stdout.once('data', () => {
      clearTimeout(timer);
      resolve();
    });
    child.once('error', reject);
  });
  child.kill();
  assert.match(stderr, /YUKI_UPLOAD_DIR is not set/);
  assert.equal(Buffer.concat(stdout).toString('utf8').includes('YUKI_UPLOAD_DIR'), false);
});
