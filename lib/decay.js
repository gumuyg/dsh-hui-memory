/**
 * 衰减/强化公式实现（规格 §4）
 */

import { DEDUP_SIMILARITY_FLOOR } from './config.js';

// ─── 常量 ───────────────────────────────────────────────────
const LAMBDA_BASE = 0.00016; // 每小时衰减率，半衰期 ≈ 4332 小时 ≈ 180 天
const INTERFERENCE_CAP = 0.6;
// 近似重复合并的相似度下限：阈值单一来源在 lib/config.js（R14）
const DEDUP_THRESHOLD = DEDUP_SIMILARITY_FLOOR;

// ─── 情感系数 ───────────────────────────────────────────────
const EMOTION_FACTOR = {
  2: 0.5,   // 深刻：衰减最慢
  1: 0.75,  // 重要：衰减较慢
  0: 1.0,   // 普通：正常衰减
  '-1': 1.25 // 中性：衰减最快
};

// ─── 成熟度函数 A(t) ───────────────────────────────────────
/**
 * 成熟度：决定能否显式注入
 * @param {number} encodedAt - 编码时间戳（秒）
 * @param {number} now - 当前时间戳（秒）
 * @param {number} emotion - 情感级别
 * @returns {number} 成熟度 0..1
 */
export function calculateMaturity(encodedAt, now, emotion) {
  // emotion >= 1 直接视为成熟
  if (emotion >= 1) return 1.0;
  
  const tHours = (now - encodedAt) / 3600;
  // A(t) = 1 / (1 + exp(-(t - 168) / 48))
  // 168小时 = 7天，48小时 = 2天
  return 1 / (1 + Math.exp(-(tHours - 168) / 48));
}

// ─── 有效衰减率 ─────────────────────────────────────────────
/**
 * 计算有效衰减率
 * lambda_eff = lambda0 * f_emotion(emotion) * (1 - min(I, 0.6))
 * 
 * @param {object} unit - 单元
 * @param {number[]} interference - 干扰项数组 [{w, sim, bias}]
 * @returns {number} 有效衰减率
 */
export function calculateLambdaEff(unit, interference = []) {
  const emotionFactor = EMOTION_FACTOR[unit.emotion] ?? 1.0;
  
  // 计算干扰项 I
  let interferenceSum = 0;
  for (const item of interference) {
    interferenceSum += item.w * item.sim * item.bias;
  }
  const I = Math.min(interferenceSum, INTERFERENCE_CAP);
  
  return LAMBDA_BASE * emotionFactor * (1 - I);
}

// ─── 衰减计算 ───────────────────────────────────────────────
/**
 * 计算衰减后的 strength
 * s' = s * exp(-lambda_eff * delta_h)
 * 
 * @param {number} strength - 当前强度
 * @param {number} lambdaEff - 有效衰减率
 * @param {number} deltaHours - 时间差（小时）
 * @returns {number} 衰减后强度
 */
export function calculateDecay(strength, lambdaEff, deltaHours) {
  return strength * Math.exp(-lambdaEff * deltaHours);
}

// ─── 强化计算 ───────────────────────────────────────────────
/**
 * 计算强化后的 strength
 * s' = min(1.0, s + (1 - s) * 0.15 * conf_attr)
 * 
 * @param {number} strength - 当前强度
 * @param {number} confAttr - 归因置信度 (0.3 / 0.7 / 1.0)
 * @returns {number} 强化后强度
 */
export function calculateStrengthen(strength, confAttr = 1.0) {
  return Math.min(1.0, strength + (1 - strength) * 0.15 * confAttr);
}

// ─── 状态迁移 ───────────────────────────────────────────────
/**
 * 根据 strength 和 emotion 确定状态
 * 
 * @param {number} strength - 强度
 * @param {number} emotion - 情感
 * @param {boolean} anchored - 是否锚定
 * @returns {string} 状态: 'live' | 'deep' | 'fixed'
 */
export function determineStatus(strength, emotion, anchored = false) {
  if (anchored && strength >= 0.8 && emotion >= 1) {
    return 'fixed';
  }
  if (strength < 0.2) {
    return 'deep';
  }
  return 'live';
}

// ─── 导出 ───────────────────────────────────────────────────
export default {
  LAMBDA_BASE,
  INTERFERENCE_CAP,
  DEDUP_THRESHOLD,
  EMOTION_FACTOR,
  calculateMaturity,
  calculateLambdaEff,
  calculateDecay,
  calculateStrengthen,
  determineStatus
};
