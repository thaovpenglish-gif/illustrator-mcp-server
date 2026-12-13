/**
 * Path allow-list (src/utils/path-policy.ts) and its enforcement in the tools that read or write files.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('../../src/executor/jsx-runner.js', () => ({
  executeJsx: vi.fn().mockResolvedValue({ success: true }),
  executeJsxHeavy: vi.fn().mockResolvedValue({ success: true }),
}));

import { executeJsx, executeJsxHeavy } from '../../src/executor/jsx-runner.js';
import { ALLOWED_DIRS_ENV, checkAllowedPath, getAllowedRoots } from '../../src/utils/path-policy.js';
import { register as registerOpenDocument } from '../../src/tools/modify/open-document.js';
import { register as registerPlaceImage } from '../../src/tools/modify/place-image.js';
import { register as registerImportSvg } from '../../src/tools/modify/import-svg-as-editable.js';
import { register as registerManageLinkedImages } from '../../src/tools/modify/manage-linked-images.js';
import { register as registerManageDatasets } from '../../src/tools/modify/manage-datasets.js';
import { register as registerSaveDocument } from '../../src/tools/modify/save-document.js';
import { register as registerExport } from '../../src/tools/export/export.js';
import { register as registerExportPdf } from '../../src/tools/export/export-pdf.js';

// Layout:
//   base/allowed/            <- the only allowed root
//   base/allowed/doc.ai
//   base/allowed/escape -> base/outside   (symlink pointing out of the root)
//   base/outside/secret.csv
const base = realpathSync(mkdtempSync(join(tmpdir(), 'path-policy-test-')));
const allowed = join(base, 'allowed');
const outside = join(base, 'outside');
mkdirSync(allowed);
mkdirSync(outside);
writeFileSync(join(allowed, 'doc.ai'), 'x');
writeFileSync(join(outside, 'secret.csv'), 'a,b\n1,2\n');
symlinkSync(outside, join(allowed, 'escape'));

const env = { [ALLOWED_DIRS_ENV]: allowed };

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('checkAllowedPath', () => {
  it('accepts an existing file inside a root and returns its canonical path', () => {
    expect(checkAllowedPath(join(allowed, 'doc.ai'), 'path', { env })).toEqual({ path: join(allowed, 'doc.ai') });
  });

  it('accepts a new file (and new subfolders) inside a root', () => {
    expect(checkAllowedPath(join(allowed, 'new', 'deep', 'out.pdf'), 'output_path', { env }).path).toBe(
      join(allowed, 'new', 'deep', 'out.pdf'),
    );
  });

  it('rejects a path outside every root, naming the env var', () => {
    const r = checkAllowedPath(join(outside, 'secret.csv'), 'file_path', { env });
    expect(r.path).toBeUndefined();
    expect(r.error).toContain('file_path is outside');
    expect(r.error).toContain(ALLOWED_DIRS_ENV);
    expect(checkAllowedPath('/etc/passwd', 'file_path', { env }).error).toBeDefined();
  });

  it('rejects a `..` escape', () => {
    expect(checkAllowedPath(join(allowed, '..', 'outside', 'secret.csv'), 'file_path', { env }).error).toBeDefined();
    expect(checkAllowedPath(`${allowed}/../outside/new.pdf`, 'output_path', { env }).error).toBeDefined();
  });

  it('allows a `..` that stays inside the root and returns the normalised path', () => {
    expect(checkAllowedPath(`${allowed}/sub/../doc.ai`, 'path', { env }).path).toBe(join(allowed, 'doc.ai'));
  });

  it('rejects a symlink escape for existing and new files', () => {
    expect(checkAllowedPath(join(allowed, 'escape', 'secret.csv'), 'file_path', { env }).error).toBeDefined();
    expect(checkAllowedPath(join(allowed, 'escape', 'new.pdf'), 'output_path', { env }).error).toBeDefined();
  });

  it('rejects a symlinked file that points outside', () => {
    const link = join(allowed, 'link.csv');
    symlinkSync(join(outside, 'secret.csv'), link);
    try {
      expect(checkAllowedPath(link, 'file_path', { env }).error).toBeDefined();
    } finally {
      rmSync(link);
    }
  });

  it('rejects a prefix look-alike folder (allowed-evil is not inside allowed)', () => {
    expect(checkAllowedPath(`${allowed}-evil/x.ai`, 'path', { env }).error).toBeDefined();
  });

  it('rejects relative paths and NUL bytes', () => {
    expect(checkAllowedPath('doc.ai', 'path', { env }).error).toContain('absolute');
    expect(checkAllowedPath(`${allowed}/a\0.ai`, 'path', { env }).error).toBeDefined();
  });

  it('uses ~/Documents, ~/Desktop, ~/Downloads, ~/Pictures by default', () => {
    const home = join(base, 'home');
    mkdirSync(join(home, 'Documents'), { recursive: true });
    const roots = getAllowedRoots({ env: {}, homedir: home });
    expect(roots).toEqual(['Documents', 'Desktop', 'Downloads', 'Pictures'].map((d) => join(home, d)));
    expect(checkAllowedPath(join(home, 'Documents', 'a.ai'), 'path', { env: {}, homedir: home }).path).toBe(
      join(home, 'Documents', 'a.ai'),
    );
    expect(checkAllowedPath(join(home, '.ssh', 'id_ed25519'), 'path', { env: {}, homedir: home }).error).toBeDefined();
  });

  it('env override replaces the defaults, supports several roots and ~', () => {
    const home = join(base, 'home2');
    mkdirSync(join(home, 'Work'), { recursive: true });
    const override = { [ALLOWED_DIRS_ENV]: `~/Work:${outside}:relative/ignored` };
    expect(getAllowedRoots({ env: override, homedir: home })).toEqual([join(home, 'Work'), outside]);
    expect(checkAllowedPath(join(outside, 'secret.csv'), 'file_path', { env: override, homedir: home }).path).toBeDefined();
    expect(checkAllowedPath(join(home, 'Work', 'a.ai'), 'path', { env: override, homedir: home }).path).toBeDefined();
    // the default ~/Documents is no longer allowed once the env var is set
    expect(checkAllowedPath(join(home, 'Documents', 'a.ai'), 'path', { env: override, homedir: home }).error).toBeDefined();
  });

  it('fails closed when the env var contains no usable root', () => {
    expect(getAllowedRoots({ env: { [ALLOWED_DIRS_ENV]: 'relative:also/relative' } })).toEqual([]);
    expect(checkAllowedPath(join(allowed, 'doc.ai'), 'path', { env: { [ALLOWED_DIRS_ENV]: 'relative' } }).error).toBeDefined();
  });
});

type Handler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

function capture(register: (server: McpServer) => void) {
  let handler: Handler | undefined;
  let shape: Record<string, z.ZodTypeAny> = {};
  const server = {
    registerTool: vi.fn((_n: string, cfg: { inputSchema: Record<string, z.ZodTypeAny> }, h: Handler) => {
      handler = h;
      shape = cfg.inputSchema;
    }),
  } as unknown as McpServer;
  register(server);
  if (!handler) throw new Error('not registered');
  const h = handler;
  return (raw: Record<string, unknown>) => h(z.object(shape).parse(raw) as Record<string, unknown>);
}

describe('tools enforce the allow-list before calling Illustrator', () => {
  const saved = process.env[ALLOWED_DIRS_ENV];
  beforeEach(() => {
    process.env[ALLOWED_DIRS_ENV] = allowed;
    vi.mocked(executeJsx).mockClear();
    vi.mocked(executeJsxHeavy).mockClear();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env[ALLOWED_DIRS_ENV];
    else process.env[ALLOWED_DIRS_ENV] = saved;
  });

  const secret = join(outside, 'secret.csv');
  const viaLink = join(allowed, 'escape', 'secret.csv');

  it.each([
    ['open_document', registerOpenDocument, { path: secret }],
    ['place_image', registerPlaceImage, { file_path: viaLink }],
    ['import_svg_as_editable', registerImportSvg, { file_path: join(outside, 'a.svg') }],
    ['manage_linked_images', registerManageLinkedImages, { uuid: 'u', action: 'relink', new_path: secret }],
    ['manage_datasets import_csv', registerManageDatasets, { action: 'import_csv', file_path: secret }],
    ['manage_datasets import', registerManageDatasets, { action: 'import', file_path: join(allowed, '..', 'outside', 'v.xml') }],
    ['manage_datasets export', registerManageDatasets, { action: 'export', file_path: join(outside, 'v.xml') }],
    ['save_document save_as', registerSaveDocument, { mode: 'save_as', path: join(outside, 'x.ai') }],
    ['export', registerExport, { target: 'artboard:0', format: 'png', output_path: join(outside, 'x.png') }],
    ['export_pdf', registerExportPdf, { output_path: viaLink.replace(/\.csv$/, '.pdf') }],
  ] as const)('%s rejects a path outside the allowed folders', async (_name, register, args) => {
    const res = await capture(register)(args as Record<string, unknown>);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(ALLOWED_DIRS_ENV);
    expect(executeJsx).not.toHaveBeenCalled();
    expect(executeJsxHeavy).not.toHaveBeenCalled();
  });

  it('passes the canonical path inside the root to Illustrator', async () => {
    await capture(registerOpenDocument)({ path: `${allowed}/sub/../doc.ai` });
    expect(vi.mocked(executeJsx).mock.calls[0][1]).toMatchObject({ path: join(allowed, 'doc.ai') });

    await capture(registerManageDatasets)({ action: 'export', file_path: join(allowed, 'vars.xml') });
    expect(vi.mocked(executeJsx).mock.calls[1][1]).toMatchObject({ file_path: join(allowed, 'vars.xml') });
  });
});
