/** 孤立单元自动连边（PPR 的前置）：给度数 0 或 1 的单元找语义最近邻，建 kind='auto' 的边。
 *  只写边，不改 strength、不写单元 —— 符合「权重只在回放里改」。
 */

import { THRESHOLD_DEFAULTS } from './config.js';
import { scanAutoLink } from './replay-steps.js';

/**
 * 兼容入口：现在真正的实现住在 lib/replay-steps.js（与引擎第 8 步同源，O16 入口唯一）。
 * 保留这个壳是为了不打断既有调用方（service.autoLink / 老测试）。
 */
export function autoLinkOrphans(svc, { minCos = null, maxPerUnit = 2, limit = 200, maxLinks = 40, apply = false } = {}) {
  const store = svc.store;
  // 阈值单一来源（R14）：默认读 cfg.thresholds.autoLinkMinCos
  const ths = (svc.cfg && svc.cfg.thresholds) || {};
  const out = scanAutoLink(store, svc.cfg || {}, { apply, minCos, maxPerUnit, limit, maxLinks });
  return {
    lonely: out.lonely,
    candidates: out.candidates,
    written: out.written,
    apply: out.apply,
    sample: out.sample
  };
}
