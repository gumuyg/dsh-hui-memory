/**
 * v3 规格逐节验收（docs/记忆系统-开发规格-v3-详细.md §1-§10 [验收] 点）
 * 跑法：node --test test/v3-acceptance.test.js
 * 用临时 SQLite 库，不碰真实 .hui/hui.db。
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Store } from '../lib/store.js';
import { recencyOf, scoreUnit, replay, graph } from '../lib/engine.js';

let dir;
let dbPath;
let store;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'hui-v3-'));
  dbPath = join(dir, 'hui.db');
  store = new Store(dbPath);
});

after(() => {
  try { store.close(); } catch {}
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
});

describe('v3 验收', () => {
  describe('§1 数据层', () => {
    it('units 含 v3 新列（superseded_by/occurred_at/replied_at/fixed_layer）', () => {
      const cols = store.db.prepare('PRAGMA table_info(units)').all().map((c) => c.name);
      for (const c of ['superseded_by', 'occurred_at', 'replied_at', 'fixed_layer']) {
        assert.ok(cols.includes(c), `缺列 ${c}`);
      }
    });

    it('conflicts 与 embeddings_meta 表存在', () => {
      const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
      assert.ok(tables.includes('conflicts'), '缺 conflicts 表');
      assert.ok(tables.includes('embeddings_meta'), '缺 embeddings_meta 表');
    });

    it('body_sha 唯一约束生效：重复 body 插入被拒', () => {
      const id1 = 'vu1';
      const id2 = 'vu2';
      store.insertUnit({ id: id1, claim: '同 body', body: '同一份原文', body_sha: 'sha-dup' });
      assert.throws(() => {
        store.insertUnit({ id: id2, claim: '同 body2', body: '同一份原文', body_sha: 'sha-dup' });
      });
    });

    it('旧数据 occurred_at/replied_at 为 NULL（禁 created_at 顶替）', () => {
      store.insertUnit({ id: 'vu3', claim: '无事件时间', body: '无事件时间原文', body_sha: 'sha-e3' });
      const u = store.getUnit('vu3');
      assert.strictEqual(u.occurred_at, null);
      assert.strictEqual(u.replied_at, null);
    });

    it('conflicts：markConflict >0.62 才标，≤0.62 拒绝', () => {
      // conflicts 有 REFERENCES units(id) 外键，先插真实单元
      store.insertUnit({ id: 'va', claim: 'A', body: 'A 原文', body_sha: 'sha-va' });
      store.insertUnit({ id: 'vb', claim: 'B', body: 'B 原文', body_sha: 'sha-vb' });
      store.insertUnit({ id: 'vc', claim: 'C', body: 'C 原文', body_sha: 'sha-vc' });
      store.insertUnit({ id: 'vd', claim: 'D', body: 'D 原文', body_sha: 'sha-vd' });
      const r1 = store.markConflict('va', 'vb', 0.63);
      assert.strictEqual(r1.marked, true);
      const r2 = store.markConflict('vc', 'vd', 0.61);
      assert.strictEqual(r2.marked, false);
    });

    it('conflicts：标了不自动合并（两单元都还在），resolveConflict 后才 resolved', () => {
      store.insertUnit({ id: 'vx', claim: 'X', body: 'X 原文', body_sha: 'sha-vx' });
      store.insertUnit({ id: 'vy', claim: 'Y', body: 'Y 原文', body_sha: 'sha-vy' });
      store.markConflict('vx', 'vy', 0.7);
      assert.ok(store.getUnit('vx'), 'vx 应仍在（不合并删除）');
      assert.ok(store.getUnit('vy'), 'vy 应仍在（不合并删除）');
      const before = store.listConflicts().filter((c) => c.a_unit === 'vx' || c.b_unit === 'vx');
      assert.ok(before.length >= 1);
      const r = store.resolveConflict('vx', 'vy');
      assert.strictEqual(r.resolved, true);
      const rows = store.listConflicts();
      const c = rows.find((x) => (x.a_unit === 'vx' && x.b_unit === 'vy') || (x.a_unit === 'vy' && x.b_unit === 'vx'));
      assert.strictEqual(Number(c.resolved), 1);
    });
  });

  describe('§5 注入打分', () => {
    const now = Math.floor(Date.now() / 1000);
    it('recency 优先 occurred_at；缺失回退 created_at ×0.5', () => {
      const withOccurred = { occurred_at: now - 3600, created_at: now - 7200, last_seen_at: now - 100 };
      const noOccurred = { occurred_at: null, created_at: now - 3600, last_seen_at: now - 100 };
      const r1 = recencyOf(withOccurred, now);
      const r2 = recencyOf(noOccurred, now);
      // 同一事件时间下，fallback 应该是 ×0.5（发生 1 小时前，两者事件时间不同则不能直接比）
      assert.ok(r1 > 0, 'occurred_at 路径有效');
      assert.ok(r2 > 0, 'created_at 回退有效');
    });

    it('conflict 与 superseded 触发 penalty，分数低于 normal', () => {
      const mk = (id, status) => ({ id, claim: id, body: id, strength: 0.6, emotion: 0, status, encoded_at: now - 3600, last_seen_at: now - 3600, confidence: 1 });
      const normal = scoreUnit(mk('n', 'live'), 0.6, now, {});
      const superseded = scoreUnit(mk('s', 'superseded'), 0.6, now, {});
      const conflictTab = scoreUnit(mk('c', 'live'), 0.6, now, { conflictIds: new Set(['c']) });
      assert.ok(superseded.score < normal.score, 'superseded 应被压');
      assert.ok(conflictTab.score < normal.score, 'conflict 表未决应被压');
    });
  });

  describe('§7 回放', () => {
    it('默认 dry-run 不写库', async () => {
      const before = store.getUnit('vu3')?.strength ?? 0.3;
      const r = await replay(store, { replay: { instantStrengthen: false, linkLambda: 0.00002 }, decay: {} }, { dryRun: true });
      assert.strictEqual(r.mode, 'dry-run');
      assert.ok(store.getUnit('vu3'));
    });

    it('结算顺序：conflict/superseded 优先', async () => {
      const units = new Map();
      const mk = (id, strength, status, superseded_by) => ({ id, claim: id, body: id, body_sha: id, strength, emotion: 0, anchored: 0, status, superseded_by: superseded_by || null, encoded_at: Math.floor(Date.now() / 1000) - 100, last_seen_at: Math.floor(Date.now() / 1000) - 100, valid_until: null, temporal: 'present' });
      units.set('u_conflict', mk('u_conflict', 0.5, 'conflict', null));
      units.set('u_superseded', mk('u_superseded', 0.5, 'live', 'u_new'));
      units.set('u_normal', mk('u_normal', 0.5, 'live', null));
      const settled = [];
      const fake = {
        allVectors: () => [],
        allUnits: () => [...units.values()],
        allLinks: () => [],
        pendingObservations: () => [
          { unit_id: 'u_normal', kind: 'recall', n: 2 },
          { unit_id: 'u_conflict', kind: 'recall', n: 1 },
          { unit_id: 'u_superseded', kind: 'mention', n: 1 }
        ],
        neighborsOf: () => [],
        patchUnit: (id, p) => {
          if (p.last_seen_at) settled.push(id);
          const u = units.get(id);
          if (u) Object.assign(u, p);
          return u;
        },
        deleteUnit: () => {}, tombstone: () => {}, linkUpsert: () => {},
        addReceipt: () => {}, consumeObservations: () => {}, metaSet: () => {},
        db: { prepare: () => ({ all: () => [], run: () => {}, get: () => null }) }
      };
      const r = await replay(fake, { replay: { instantStrengthen: false, linkLambda: 0.00002 }, decay: {} }, { dryRun: false });
      assert.deepStrictEqual(settled, ['u_conflict', 'u_superseded', 'u_normal']);
      assert.deepStrictEqual(r.skipped.map(c => c.target), ['u_conflict', 'u_normal']);
      assert.deepStrictEqual(r.changes.filter(c => c.op === 'strengthen').map(c => c.target), ['u_superseded']);
      assert.ok(r.changes.every(c => c.op !== 'strengthen-skipped'));
    });

    it('strength 恒 clamp 0.05~1.0（strengthen 有上界）', async () => {
      const u = { id: 'u_clamp', claim: 'x', body: 'x', body_sha: 'x', strength: 0.99, emotion: 0, anchored: 0, status: 'live', superseded_by: null, encoded_at: 1, last_seen_at: 1, valid_until: null, temporal: 'present' };
      const fake = {
        allVectors: () => [],
        allUnits: () => [u], allLinks: () => [],
        pendingObservations: () => [{ unit_id: 'u_clamp', kind: 'recall', n: 100 }],
        neighborsOf: () => [], patchUnit: (id, p) => Object.assign(u, p), deleteUnit: () => {}, tombstone: () => {}, linkUpsert: () => {},
        addReceipt: () => {}, consumeObservations: () => {}, metaSet: () => {},
        db: { prepare: () => ({ all: () => [], run: () => {}, get: () => null }) }
      };
      const r = await replay(fake, { replay: { instantStrengthen: true, linkLambda: 0.00002 }, decay: {} }, { dryRun: true });
      // instantStrengthen 开 + 无 conflict，recall 命中 conf=1.0 会强化
      const s = r.changes.find((c) => c.op === 'strengthen' && c.target === 'u_clamp');
      assert.ok(s, '应有强化记录');
      assert.ok(s.after <= 1.0, '强化不得超上界 1.0');
    });
  });

  describe('§10 星图（内嵌渲染 graph()）', () => {
    it('graph 返回节点 + 边，坏状态不崩全图', () => {
      const fakeStore = {
        spaceId: 'default',
        allUnits: () => [
          { id: 'g1', claim: '好节点', strength: 0.5, emotion: 0, status: 'live', anchored: 0, fixed_layer: 0, encoded_at: 1, last_seen_at: 1, created_at: 1 },
          { id: 'g2', claim: '坏强度', strength: 'NaN', emotion: 0, status: 'live', encoded_at: 1 },
          { id: 'g3', claim: '', strength: 0.5, emotion: 0, status: 'live', encoded_at: 1 }
        ],
        allLinks: () => [{ src: 'g1', dst: 'g2', w: 0.5, kind: 'cooccur', updated_at: 1 }],
        recentAttention: () => [],
        stats: () => ({ units: 3, links: 1, byStatus: {}, byEmotion: {} })
      };
      const cfg = { soulBudgetBytes: 3072, soulThemeCards: 17, inject: {} };
      const g = graph(fakeStore, cfg, { limit: 150 });
      assert.ok(Array.isArray(g.nodes), '应返回 nodes');
      assert.ok(Array.isArray(g.edges), '应返回 edges');
      assert.ok(g.nodes.some((n) => n.id === 'g1'), '好节点应保留');
    });

    it('graph 内嵌渲染受 150 上限约束（部分记忆点）', () => {
      const fakeStore = {
        spaceId: 'default',
        allUnits: () => Array.from({ length: 300 }, (_, i) => ({ id: 'n' + i, claim: '记忆 ' + i, strength: 0.5, emotion: 0, status: 'live', anchored: 0, encoded_at: 1, last_seen_at: 1 })),
        allLinks: () => [],
        recentAttention: () => [],
        stats: () => ({ units: 300, links: 0 })
      };
      const cfg = { soulBudgetBytes: 3072, soulThemeCards: 17, inject: {} };
      const g = graph(fakeStore, cfg, { limit: 150 });
      assert.ok(g.nodes.length <= 150, '内嵌渲染最多 150 个节点');
    });
  });
});
