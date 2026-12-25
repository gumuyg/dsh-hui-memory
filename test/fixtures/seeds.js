/**
 * 合成单元生成器（用于测试验收）
 * 
 * 生成 200 条合成单元，覆盖各种状态和 emotion 级别
 */

import { randomUUID } from 'crypto';

/**
 * 生成一条合成单元
 */
export function makeUnit(options = {}) {
  const {
    emotion = 0,
    strength = 0.3,
    status = 'live',
    anchored = 0,
    confidence = 1.0,
    temporal = 'present',
    source = 'test'
  } = options;
  
  return {
    id: randomUUID(),
    claim: options.claim || `Synthetic unit ${Date.now()}`,
    body: options.body || `This is a synthetic unit body for testing purposes.`,
    body_sha: '',  // 实际使用时需要计算 SHA-256
    strength,
    emotion,
    anchored,
    confidence,
    status,
    valid_until: options.validUntil || null,
    temporal,
    encoded_at: Math.floor(Date.now() / 1000),
    last_seen_at: null,
    source,
    created_at: Math.floor(Date.now() / 1000)
  };
}

/**
 * 生成 200 条合成单元
 * 分布：
 *   - 120 live (emotion=0)
 *   - 40 important (emotion=+1)
 *   - 20 profound (emotion=+2)
 *   - 10 deep (s<0.2)
 *   - 5 fixed (s>=0.8, emotion>=1)
 *   - 5 conflict (数值冲突)
 */
export function generateSyntheticUnits(count = 200) {
  const units = [];
  
  // 120 live, emotion=0
  for (let i = 0; i < 120; i++) {
    units.push(makeUnit({
      emotion: 0,
      strength: 0.3 + Math.random() * 0.4,
      claim: `Live unit ${i + 1}: ${generateClaim()}`,
      body: generateBody()
    }));
  }
  
  // 40 important, emotion=+1
  for (let i = 0; i < 40; i++) {
    units.push(makeUnit({
      emotion: 1,
      strength: 0.5 + Math.random() * 0.3,
      claim: `Important unit ${i + 1}: ${generateClaim()}`,
      body: generateBody()
    }));
  }
  
  // 20 profound, emotion=+2
  for (let i = 0; i < 20; i++) {
    units.push(makeUnit({
      emotion: 2,
      strength: 0.6 + Math.random() * 0.2,
      claim: `Profound unit ${i + 1}: ${generateClaim()}`,
      body: generateBody()
    }));
  }
  
  // 10 deep, s<0.2
  for (let i = 0; i < 10; i++) {
    units.push(makeUnit({
      emotion: 0,
      strength: 0.05 + Math.random() * 0.15,
      status: 'deep',
      claim: `Deep unit ${i + 1}: ${generateClaim()}`,
      body: generateBody()
    }));
  }
  
  // 5 fixed, s>=0.8, emotion>=1
  for (let i = 0; i < 5; i++) {
    units.push(makeUnit({
      emotion: 2,
      strength: 0.8 + Math.random() * 0.15,
      status: 'fixed',
      anchored: 1,
      claim: `Fixed unit ${i + 1}: ${generateClaim()}`,
      body: generateBody()
    }));
  }
  
  // 5 conflict, 数值冲突
  for (let i = 0; i < 5; i++) {
    units.push(makeUnit({
      emotion: 0,
      strength: 0.5,
      status: 'conflict',
      claim: `Conflict unit ${i + 1}: port ${3000 + i}`,
      body: `This unit has a conflicting numeric value: port ${3000 + i}.`
    }));
  }
  
  return units;
}

/**
 * 生成随机 claim
 */
function generateClaim() {
  const templates = [
    '用户喜欢', '用户偏好', '用户正在', '用户讨厌',
    '系统配置', '项目设置', '开发环境', '测试用例',
    '记忆单元', '知识条目', '事实记录', '经验总结'
  ];
  const random = templates[Math.floor(Math.random() * templates.length)];
  const num = Math.floor(Math.random() * 1000);
  return `${random} #${num}`;
}

/**
 * 生成随机 body
 */
function generateBody() {
  const sentences = [
    '这是测试数据的正文内容。',
    '用于验证插件的召回和回放功能。',
    '包含一些关键信息用于匹配。',
    '这是一条合成记忆单元。',
    '用户曾经提到过相关内容。',
    '用于验收测试的数据。'
  ];
  const count = 2 + Math.floor(Math.random() * 3);
  const selected = [];
  for (let i = 0; i < count; i++) {
    selected.push(sentences[Math.floor(Math.random() * sentences.length)]);
  }
  return selected.join(' ');
}

export default {
  makeUnit,
  generateSyntheticUnits
};
