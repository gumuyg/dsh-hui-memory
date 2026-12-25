/**
 * 嵌入模型切换验收：
 *   1) 换成 bge-m3（1024 维）后，不 reindex 直接召回必须被拒绝（维度不一致）
 *   2) reindex 后维度变 1024、召回恢复
 *   3) 切回 nomic（768）再 reindex，一切照旧
 *
 * 全程不删库，只改 embedding_vectors。
 */
import { resolveConfig } from '../lib/config.js';
import { HuiService } from '../lib/service.js';

const DB = 'D:/DSH-work/长记忆存储开发/.hui/hui.db';
const q = '我该怎么改记忆的权重？';

function makeCfg(model, dim) {
  return resolveConfig({ dbPath: DB, embedding: { model, dim } }, 'D:/DSH-work/长记忆存储开发');
}

async function step(label, model, dim, doReindex) {
  const service = new HuiService(makeCfg(model, dim));
  console.log(`\n=== ${label}（${model} / dim ${dim}）===`);
  const metaDim = service.store.metaGet('embedding_dim');
  console.log('  meta.embedding_dim =', metaDim, '｜向量数 =', service.store.vectorCount());

  const res = await service.recall(q).catch((err) => ({ error: String(err.message || err) }));
  if (res.error) {
    console.log('  召回：被拒绝 →', res.error);
  } else if (res.debug.dimMismatch) {
    console.log('  召回：被拒绝 →', res.debug.dimMismatch);
  } else {
    const top = res.hits[0];
    console.log('  召回：ok  top1 =', top ? `${top.claim}（score ${top.score}）` : '无');
    console.log('  debug =', JSON.stringify(res.debug));
  }

  if (doReindex) {
    const out = await service.fillVectors({ force: true });
    console.log('  reindex =', JSON.stringify(out));
    const again = await service.recall(q);
    const top = again.hits[0];
    console.log('  reindex 后 top1 =', top ? `${top.claim}（score ${top.score}，cos ${top.cos}）` : '无');
    console.log('  meta 现在 =', service.store.metaGet('embedding_model'), '/', service.store.metaGet('embedding_dim'));
  }
  service.close();
}

await step('1. 直接换成 bge-m3（未 reindex）', 'bge-m3', 1024, false);
await step('2. bge-m3 + reindex', 'bge-m3', 1024, true);
await step('3. 切回 nomic + reindex', 'nomic-embed-text-v2-moe', 768, true);
await step('4. 稳态复核', 'nomic-embed-text-v2-moe', 768, false);
