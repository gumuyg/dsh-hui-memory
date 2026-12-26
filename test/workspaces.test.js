import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceStore, normalizeCwd } from '../lib/workspaces.js';

test('workspace normalization preserves platform root, POSIX case and Windows/UNC form', () => {
  assert.equal(normalizeCwd('/home/User/project/'), '/home/User/project');
  assert.equal(normalizeCwd('/'), '/');
  assert.equal(normalizeCwd('d:/Apps/demo/'), 'D:\\Apps\\demo');
  assert.equal(normalizeCwd('d:/'), 'D:\\');
  assert.equal(normalizeCwd('//server/share/folder/'), '\\\\server\\share\\folder');
  assert.equal(normalizeCwd('relative'), '');
});

test('workspace registry deduplicates Windows but not POSIX case and persists pin', t => {
  const home = mkdtempSync(join(tmpdir(), 'hui-workspace-'));
  t.after(() => rmSync(home,{force:true,recursive:true}));
  const registry = createWorkspaceStore({home,defaultCwd:'/default',dbPathOf:dir=>join(dir,'.hui/hui.db')});
  registry.recordCwd('/home/User');registry.recordCwd('/home/user');registry.recordCwd('d:/Projects/X');registry.recordCwd('D:\\projects\\x');
  assert.equal(registry.cwdInfo().recent.length,3);
  assert.equal(registry.pinCwd('/home/User').current,'/home/User');
  assert.equal(createWorkspaceStore({home}).currentCwd(),'/home/User');
  assert.throws(()=>registry.pinCwd('../other'), /绝对路径/);
  assert.equal(registry.pinCwd(null).pinned,null);
});
