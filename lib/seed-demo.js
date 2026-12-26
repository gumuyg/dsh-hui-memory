/**
 * 演示数据：24 个单元 + 连接 + 待结算观测 + 一份 soul.md。
 *
 *   node lib/seed-demo.js            # 写入 <cwd>/.hui/hui.db
 *   node lib/seed-demo.js --reset     # 先清空再写
 *   node lib/seed-demo.js --no-embed  # 跳过 Ollama 向量化（FTS 仍可用）
 *
 * 数据本身讲的就是「洄」这一个项目，所以拿它自己的规格当材质。
 */

import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Store } from './store.js';
import { resolveConfig } from './config.js';
import { Embedder } from './embedder.js';

const now = () => Math.floor(Date.now() / 1000);
const H = 3600;

function sha(text) {
  return createHash('sha256').update(String(text).trim()).digest('hex');
}

/** 每条：claim ≤60 字 + body 原话 */
const UNITS = [
  ['u01', '洄只在回放里改权重，平时只读', '平时只写 observations，权重只在回放事务里变。这是整库最重要的约束：没有第二条路径能改 strength。', 2, 0.92, 'fixed', 1, 0],
  ['u02', 'strength 是唯一权重真值，评分制已取消', 'v6 把两套口径合成一个物理量。任何「分」都是派生值，只用于排序展示，不落库。', 1, 0.78, 'live', 0, 0],
  ['u03', '衰减 λeff = 0.001/h × f_emotion × (1−I)', '半衰期 ln2/λ0 ≈ 693 小时 ≈ 28.9 天；干扰项直接乘进衰减率，上限 0.6。', 1, 0.71, 'live', 0, 0],
  ['u04', 'emotion +2 衰减打五折，−1 放大到 1.25 倍', 'f_emotion 取值表：{+2:0.5, +1:0.75, 0:1.0, −1:1.25}。情感越重，衰减越慢。', 0, 0.6, 'live', 0, 0],
  ['u05', '强化 s′ = s + (1−s) × 0.15 × conf_attr', 'conf_attr 按归因置信度取 0.3 / 0.7 / 1.0，回放时按 observation 批量结算。', 0, 0.66, 'live', 0, 0],
  ['u06', '焊核只看 strength≥0.8 且 emotion≥1', '成熟度不再参与焊核。v5 让 emotion≥1 跳过沉默期，导致条件恒真、形同空转，v6 直接删掉这一项。', 1, 0.89, 'fixed', 1, 0],
  ['u07', '成熟度 A(t) 只决定能否显式注入', 'A(t)=1/(1+e^−((t−168)/48))；A<0.5 不显式注入，只做助记并把排序乘 0.85。', 0, 0.63, 'live', 0, 0],
  ['u08', '召回复合分：0.6cos + 0.25strength + 0.15recency − 0.2×(deep|conflict)', '三项加权再减一个惩罚项；固定层额外 +0.08，因为它优先级最高。', 1, 0.8, 'live', 0, 0],
  ['u09', '候选池 = 向量 top24 ∪ FTS5 top24 + 单跳扩展', '单跳扩展要求 w≥0.3，每个节点最多带 3 个邻居；来源不同的候选按 cos 合并去重。', 0, 0.68, 'live', 0, 0],
  ['u10', '注入每条只给 claim（≤60 字）+ 摘句（≤80 字）', '正文全留在库里，注入层只给指针。最多 12 条，超过就按复合分截断。', 0, 0.72, 'live', 0, 0],
  ['u11', 'Soul 硬预算 2048 字节：soul.md → 主题卡 → 召回层', 'soul.md 先占预算，主题卡在自己的 ≤1024 字节里挑固定层，剩下的才轮到召回。超了按行截断。', 2, 0.9, 'fixed', 1, 0],
  ['u12', '嵌入走本机 Ollama，默认 nomic-embed-text-v2-moe 768 维', '只允许 localhost / 127.0.0.1 / ::1；要连远程必须显式设 HUI_ALLOW_REMOTE_EMBEDDING。', 0, 0.64, 'live', 0, 0],
  ['u13', '换 embedding 模型必须整库 reindex，维度不一致就拒绝召回', '模型名与维度写进 meta 绑定；查询向量维度对不上时整轮召回失败并提示重算，不静默降级。', 1, 0.74, 'live', 0, 0],
  ['u14', '数值字段冲突时标 conflict，不自动合并', '相似度过线但数值对不上，两边都留着浮在深水区，回放时摆给模型裁决。这是「不擅自改记忆」的底线。', 1, 0.58, 'conflict', 0, 0],
  ['u15', 'body 原文只增不删，claim 可以重写', '去重只合并索引与连接，正文全留；真忘了只写一条 tombstone，证明「这件事存在过」。', 1, 0.82, 'live', 0, 0],
  ['u16', 'observations 是环形表，5000 行封顶，永不进 prompt', '一行一次归因：recall / mention / attribution。回放消费后打点，未消费的就是待强化。', 0, 0.5, 'live', 0, 0],
  ['u17', '知识库用 MOC 索引 + 双向链接 + 原子笔记', '先立大纲，再拆原子笔记，最后打开关系图看连接；不要一上来就堆卡片。', 1, 0.84, 'fixed', 1, 0],
  ['u18', '界面要一眼看到权重，不要只给一张表', '图谱上节点大小＝strength、线宽＝连接强度；点一下能在右边读到原文与邻居。', 1, 0.7, 'live', 0, 0],
  ['u19', '偏好玻璃拟态淡粉紫配色、16px 圆角、细边框', '整体要轻，像雾面玻璃压在浅粉紫渐变上；激活态用白底 + 玫瑰色文字。', 0, 0.55, 'live', 0, 0],
  ['u20', 'DSH 客户端插件用 window.__ModuleLoader__.load 出厂', '不需要打包步骤：一个手写纯 DOM 的 client.js 就能挂进宿主，靠 data 属性接管中间栏。', 0, 0.52, 'live', 0, 0],
  ['u21', '工作台接管中间栏，侧边栏只放入口按钮', '侧边栏按 data-dsh-part="new-session" 定位插入一个切换按钮，MutationObserver 自愈。', 0, 0.48, 'live', 0, 0],
  ['u22', '存储走 node:sqlite 的 DatabaseSync，不引第三方依赖', 'Node ≥22.13 自带；不装 better-sqlite3，也就不需要编译链。', 0, 0.6, 'live', 0, 0],
  ['u23', '回放窗口：空闲 30 分钟触发，一天最多 6 次', '窗口之外只允许手动触发；dryRun 默认开启，先看「将要发生什么」再落库。', 0, 17 / 50, 'deep', 0, 0],
  ['u24', '早期试过指数衰减 + 评分制双口径，互相打架', '两边都在改权重，数对不上、也解释不清。v6 直接砍掉评分制，只留 strength。', -1, 0.24, 'deep', 0, 1]
];

/** 连接：[src, dst, w, kind] */
const LINKS = [
  ['u01', 'u02', 0.9, 'causal'],
  ['u01', 'u05', 0.7, 'causal'],
  ['u01', 'u06', 0.6, 'causal'],
  ['u02', 'u03', 0.8, 'entity'],
  ['u02', 'u24', 0.5, 'causal'],
  ['u03', 'u04', 0.85, 'entity'],
  ['u03', 'u23', 0.45, 'cooccur'],
  ['u04', 'u06', 0.6, 'entity'],
  ['u05', 'u06', 0.55, 'causal'],
  ['u05', 'u16', 0.7, 'causal'],
  ['u06', 'u11', 0.75, 'causal'],
  ['u07', 'u08', 0.6, 'causal'],
  ['u07', 'u10', 0.5, 'causal'],
  ['u08', 'u09', 0.8, 'entity'],
  ['u08', 'u10', 0.65, 'causal'],
  ['u09', 'u12', 0.8, 'causal'],
  ['u09', 'u14', 0.4, 'cooccur'],
  ['u10', 'u11', 0.72, 'causal'],
  ['u11', 'u17', 0.55, 'entity'],
  ['u12', 'u13', 0.9, 'causal'],
  ['u13', 'u09', 0.5, 'causal'],
  ['u14', 'u15', 0.6, 'causal'],
  ['u14', 'u24', 0.55, 'causal'],
  ['u15', 'u02', 0.45, 'entity'],
  ['u16', 'u01', 0.65, 'causal'],
  ['u17', 'u18', 0.7, 'causal'],
  ['u17', 'u19', 0.5, 'cooccur'],
  ['u18', 'u19', 0.75, 'entity'],
  ['u18', 'u10', 0.4, 'cooccur'],
  ['u19', 'u21', 0.5, 'cooccur'],
  ['u20', 'u21', 0.85, 'causal'],
  ['u20', 'u22', 0.4, 'cooccur'],
  ['u21', 'u22', 0.35, 'cooccur'],
  ['u22', 'u12', 0.3, 'cooccur'],
  ['u23', 'u01', 0.55, 'causal'],
  ['u11', 'u17', 0.35, 'cooccur'],
  ['u10', 'u17', 0.3, 'cooccur'],
  ['u06', 'u15', 0.4, 'cooccur'],
  ['u07', 'u23', 0.3, 'cooccur'],
  ['u13', 'u11', 0.35, 'cooccur']
];

const SOUL = `# 我是谁

- 我叫洄。我记东西的方式不是「存条目」，是让连接变强。
- 我只在回放里改权重：平时多读、少写。
- 说话先给结论，再给依据；不确定就说不确定。
- 数值冲突我不擅自合并，把两边都摆出来让人选。
`;

function main() {
  const args = process.argv.slice(2);
  const reset = args.includes('--reset');
  const noEmbed = args.includes('--no-embed');
  const dbArgIdx = args.indexOf('--db');
  const soulArgIdx = args.indexOf('--soul');
  const dbPath = dbArgIdx >= 0 ? args[dbArgIdx + 1] : null;
  if ((dbArgIdx >= 0 && (!dbPath || dbPath.startsWith('--'))) || (soulArgIdx >= 0 && (!args[soulArgIdx + 1] || args[soulArgIdx + 1].startsWith('--')))) throw new Error('缺少 --db 或 --soul 路径');
  if (reset && !dbPath) throw new Error('--reset 必须显式提供 --db <独立演示库>，禁止清空默认记忆库');
  const cfg = resolveConfig({ ...(dbPath ? {dbPath} : {}), ...(soulArgIdx >= 0 ? {soulPath: args[soulArgIdx + 1]} : {}) }, process.cwd());
  if (reset && existsSync(cfg.dbPath)) {
    const check = new Store(cfg.dbPath, {readOnly:true});
    try {
      const ids = new Set(UNITS.map(u => u[0]));
      if (check.metaGet('seed') !== 'demo-24' || check.allUnits().some(u => !ids.has(u.id) || u.space_id !== 'default' || u.source !== 'import')) {
        throw new Error('--reset 只允许已标记且不含非演示单元的独立演示库');
      }
    } finally { check.close(); }
  }

  console.log('[seed] db :', cfg.dbPath);
  const store = new Store(cfg.dbPath);

  if (reset) {
    // 仅对经过上述验证的演示库执行重置；事务保证错误时完整回滚。
    store.db.exec('BEGIN IMMEDIATE');
    try {
      store.db.exec('DELETE FROM links; DELETE FROM observations; DELETE FROM receipts; DELETE FROM embedding_vectors; DELETE FROM units;');
      store.db.exec('COMMIT');
    } catch (err) { store.db.exec('ROLLBACK'); throw err; }
    console.log('[seed] reset: 已清空 units/links/observations/receipts/vectors');
  }

  const t = now();
  const at = (h) => t - h * H;
  // 编码时间分布：0.5h .. 21 天前
  const encodedHours = [0.5, 1.5, 3, 6, 9, 12, 18, 24, 30, 36, 48, 60, 72, 96, 120, 144, 168, 192, 240, 288, 336, 384, 432, 504];

  let inserted = 0;
  UNITS.forEach(([id, claim, body, emotion, strength, status, anchored, temporalPast], i) => {
    const encoded = at(encodedHours[i] ?? 24);
    const lastSeen = at(Math.max(0.5, encodedHours[i] * 0.35));
    const exists = store.getUnit(id);
    if (!exists) {
      store.insertUnit({
        id,
        claim,
        body,
        body_sha: sha(body + id),
        strength,
        emotion,
        anchored,
        confidence: 1,
        status,
        valid_until: null,
        temporal: temporalPast ? 'past' : 'present',
        encoded_at: encoded,
        last_seen_at: lastSeen,
        source: 'import',
        created_at: encoded
      });
      inserted++;
    }
  });

  let linkCount = 0;
  for (const [a, b, w, kind] of LINKS) {
    if (!store.getUnit(a) || !store.getUnit(b)) continue;
    store.linkUpsert(a, b, w, kind);
    store.linkUpsert(b, a, Math.round(w * 0.85 * 100) / 100, kind);
    linkCount++;
  }

  const obsCount = store.db.prepare('SELECT COUNT(*) AS n FROM observations').get().n || 0;
  if (obsCount === 0) {
    const session = 'demo-a678dd';
    const recalled = ['u01', 'u03', 'u11', 'u17', 'u08'];
    recalled.forEach((id, i) => {
      store.recordObservation({ unit_id: id, kind: 'recall', session, weight: 1, at: at(3 - i * 0.1) });
    });
    store.recordObservation({ unit_id: 'u06', kind: 'mention', session, weight: 1.2, at: at(2) });
    store.recordObservation({ unit_id: 'u14', kind: 'attribution', session, weight: 0.7, at: at(1) });
  }

  store.metaSet('schema_version', '6');
  store.metaSet('embedding_model', cfg.embedding.model);
  store.metaSet('embedding_dim', String(cfg.embedding.dim));
  store.metaSet('created_at', String(store.metaGet('created_at', t) || t));
  store.metaSet('last_migrate_at', String(t));
  store.metaSet('seed', 'demo-24');

  // soul.md：只在还是占位空文件时写
  let soulWritten = false;
  try {
    const cur = existsSync(cfg.soulPath) ? readFileSync(cfg.soulPath, 'utf8') : '';
    if (!cur.trim() || cur.includes('等待回放填充') || cur.includes('空白')) {
      writeFileSync(cfg.soulPath, SOUL, 'utf8');
      soulWritten = true;
    }
  } catch (err) {
    console.warn('[seed] soul.md 写入失败:', err.message);
  }

  console.log(`[seed] units +${inserted}/${UNITS.length}, links ${linkCount * 2}, soul.md ${soulWritten ? '已写' : '已存在，跳过'}`);

  if (!noEmbed) {
    // 有 Ollama 就把 claim+body 真正嵌进去，向量通道才是活的
    const emb = new Embedder(cfg.embedding);
    emb
      .probe()
      .then(async (probe) => {
        if (!probe.ok) {
          console.warn('[seed] 跳过向量化：', probe.error);
          return;
        }
        console.log(`[seed] ollama ok, dim=${probe.dim}`);
        let n = 0;
        for (const [id, claim, body] of UNITS) {
          const unit = store.getUnit(id);
          if (!unit) continue;
          if (store.getVector(id)) continue;
          try {
            const v = await emb.embed(`${claim}\n${body}`, 'document');
            store.setVector(id, v);
            n++;
          } catch (err) {
            console.warn(`[seed] embed ${id} 失败: ${err.message}`);
            break;
          }
        }
        store.metaSet('embedding_dim', String(probe.dim));
        console.log(`[seed] vectors +${n}`);
        console.log('[seed] done', JSON.stringify(store.stats().byStatus));
        store.close();
      })
      .catch((err) => {
        console.warn('[seed] 向量化异常:', err.message);
        store.close();
      });
  } else {
    console.log('[seed] done (no-embed)', JSON.stringify(store.stats().byStatus));
    store.close();
  }
}

main();
