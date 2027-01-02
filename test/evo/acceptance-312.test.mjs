import test from 'node:test';
import assert from 'node:assert/strict';
import {lab, put} from './helpers.mjs';
import {remember, permit, revoke} from '../../lib/evo/memory.mjs';
import {cardPreview, distill} from '../../lib/evo/brain.mjs';
import {reviewInfo, reviewBatch, inbox, undoReview} from '../../lib/evo/review.mjs';
import {inject, recall} from '../../lib/evo/recall.mjs';
import {contextFor, evidenceText, attention} from '../../lib/evo/adaptive.mjs';
import {manual} from '../../lib/evo/manual.mjs';
import {api as direct} from '../../lib/evo/api.mjs';
import {api as panel} from './panel-api.mjs';
import {now} from '../../lib/evo/db.mjs';
import {model, profile} from '../../lib/evo/vectors.mjs';
import {configure, settings} from '../../lib/evo/options.mjs';

test('验收312-A：四态/历史追认与可参考性，批量审核拒绝越权动作并保留撤销轨迹', async t => {
  const {lib, s} = lab(t);
  const hist = s.add({kind:'fact',claim:'历史规则',body:'历史规则：演练只在隔离副本进行。',source:'reviewer',status:'active',truth:'reported',confidence:.49});
  const pend = remember(s,{kind:'fact',claim:'待核规则',body:'待核规则：演练前核对。'}).item;
  const pref = remember(s,{kind:'preference',claim:'演练偏好',body:'先写结论。'},true).item;
  const conflict = remember(s,{kind:'preference',claim:'演练偏好',body:'先列过程细节。'},true).item;
  assert.equal(conflict.conflict,true);

  let inf = inbox(s);
  const h = inf.memories.find(x => x.id === hist.id);
  assert.ok(h);
  assert.equal(h.reviewState, 'historical');
  assert.equal(h.action, 'ratify');
  assert.equal(h.allowed, true);
  assert.equal(h.eligible, true);
  const p = inf.memories.find(x => x.id === pend.id);
  assert.ok(p);
  assert.equal(p.reviewState, 'pending');
  assert.equal(p.action, 'confirm');
  assert.equal(p.allowed, true);
  assert.equal(p.eligible, false);

  assert.equal(reviewInfo(s, pref).eligible, true);
  attention(s,{context:true,goals:true,cards:true,preferences:false});
  assert.equal(reviewInfo(s, pref).eligible, false);
  attention(s,{context:true,goals:true,cards:true,preferences:true});
  assert.equal(reviewInfo(s, pref).eligible, true);

  const ci = reviewInfo(s, conflict);
  assert.equal(ci.reviewState, 'conflict');
  assert.equal(ci.allowed, false);
  assert.equal(ci.eligible, false);

  const before = JSON.stringify(s.item(hist.id));
  for (const action of ['correct','core','archive','protect','tune','focus','resolve']) {
    const r = reviewBatch(s,[{id:hist.id,version:hist.version,action}]).results[0];
    assert.equal(r.ok, false, action + ' 不应被 review-batch 接受');
    assert.match(r.reason, /不支持的审核动作/);
  }
  assert.equal(JSON.stringify(s.item(hist.id)), before);
  const wrongKind = reviewBatch(s,[{id:hist.id,version:hist.version,action:'approve-card'}]).results[0];
  assert.equal(wrongKind.ok, false);
  const stale = reviewBatch(s,[{id:hist.id,version:hist.version + 123,action:'ratify'}]).results[0];
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /版本|不存在/);

  await assert.rejects(direct(lib,'approve',{id:'x'},{operator:true}), /工作台/);
  await assert.rejects(direct(lib,'review-batch',{items:[{id:hist.id,version:hist.version,action:'ratify'}]},{operator:true}), /工作台/);

  const op = {items:[{id:hist.id,version:hist.version,action:'ratify'}]};
  const res = (await panel(lib,'review-batch',op,{operator:true})).results[0];
  assert.ok(res.ok);
  const x2 = s.item(hist.id);
  assert.equal(res.version, x2.version);
  assert.equal(s.approval(x2).action, 'ratify');
  assert.equal(s.approval(x2).actor, 'workbench');
  assert.ok(s.approval(x2).at > 0);
  assert.equal(reviewInfo(s, x2).reviewState, 'ratified');
  const dup = (await panel(lib,'review-batch',op,{operator:true})).results[0];
  assert.equal(dup.ok, false);
  assert.ok(s.one("SELECT count(*) n FROM audit WHERE op='approval'").n >= 1);

  const undone = await panel(lib,'review-undo',{id:res.id,version:res.version},{operator:true});
  assert.equal(s.approval(s.item(hist.id)), null);
  const afterUndo = reviewInfo(s, s.item(hist.id));
  assert.equal(afterUndo.reviewState, 'historical');
  assert.equal(afterUndo.action, 'ratify');
  assert.equal(afterUndo.allowed, true);
  assert.equal(s.one('SELECT reason FROM versions WHERE id=? AND version=?', hist.id, undone.version).reason, 'review-undo');
  assert.equal(s.one("SELECT count(*) n FROM audit WHERE op='review-undo'").n, 1);

  const rp = (await panel(lib,'review-batch',{items:[{id:pend.id,version:pend.version,action:'confirm'}]},{operator:true})).results[0];
  assert.ok(rp.ok);
  assert.equal(reviewInfo(s, s.item(pend.id)).reviewState, 'approved');
  assert.equal(reviewInfo(s, s.item(pend.id)).eligible, true);
  const up = undoReview(s,{id:pend.id,version:rp.version});
  assert.equal(up.status, 'pending');
  assert.equal(reviewInfo(s, up).reviewState, 'pending');
  assert.equal(reviewInfo(s, up).eligible, false);

  // 同批中旧版本项被拒时，其他有效项仍独立成功且不被回滚/重复执行
  const fresh = remember(s,{kind:'fact',claim:'并批规则',body:'并批规则：有效项独立处理。'}).item;
  const histVer = s.item(hist.id).version;
  const batch = (await panel(lib,'review-batch',{items:[
    {id:hist.id,version:histVer - 1,action:'ratify'},
    {id:fresh.id,version:fresh.version,action:'confirm'},
  ]},{operator:true})).results;
  assert.equal(batch[0].ok, false);
  assert.equal(batch[1].ok, true);
  assert.equal(s.item(fresh.id).status, 'active');
  assert.equal(s.approval(s.item(hist.id)), null);
});

test('验收312-B：改字/过期/冲突/撤权阻断派生引用，来源恢复不自动重获核准', async t => {
  const {lib, s} = lab(t);

  const a = remember(s,{kind:'fact',claim:'演练规则甲',body:'演练规则甲：仅用于隔离副本的完整规则正文。',confidence:1},true).item;
  const pa = cardPreview(s,[a.id],'演练甲');
  assert.ok(pa.allowed);
  const ca = distill(s,[a.id],'演练甲',{approve:true,stamp:pa.stamp});
  assert.equal(ca.status, 'active');
  assert.ok(s.current(ca));
  manual(s,{action:'edit',id:a.id,version:a.version,body:'演练规则甲：修订后的正文。'});
  assert.equal(s.current(ca), false);
  const edited = s.item(a.id);
  const staleInfo = reviewInfo(s, s.item(ca.id));
  assert.equal(staleInfo.reviewState, 'stale');
  assert.equal(staleInfo.action, 'approve-card');
  assert.equal(staleInfo.allowed, false);
  assert.equal(staleInfo.eligible, false);
  assert.ok(inbox(s).cards.some(c => c.id === ca.id && c.reviewState === 'stale' && c.allowed === false));

  manual(s,{action:'undo',id:a.id,version:edited.version});
  assert.ok(s.current(s.item(a.id)));
  assert.equal(s.current(ca), false, '来源恢复后旧卡不得自动恢复生效');

  const b = remember(s,{kind:'fact',claim:'演练规则乙',body:'演练规则乙：用于归档恢复测试。',confidence:1},true).item;
  const pb = cardPreview(s,[b.id],'演练乙');
  const cb = distill(s,[b.id],'演练乙',{approve:true,stamp:pb.stamp});
  manual(s,{action:'archive',id:b.id,version:b.version,confirm:true});
  assert.equal(s.current(cb), false);
  manual(s,{action:'undo',id:b.id,version:b.version + 1});
  assert.ok(s.current(s.item(b.id)));
  assert.equal(s.current(cb), false, '来源归档后再撤销，旧卡不得自动恢复核准');

  const c = remember(s,{kind:'fact',claim:'演练规则丙',body:'演练规则丙：用于冲突测试。',confidence:1},true).item;
  const pc = cardPreview(s,[c.id],'演练丙');
  const cc = distill(s,[c.id],'演练丙',{approve:true,stamp:pc.stamp});
  s.update(c.id,c.version,{conflict:true},'classify');
  assert.equal(s.current(cc), false, '冲突应立即阻断派生引用');

  const d = remember(s,{kind:'fact',claim:'演练规则丁',body:'演练规则丁：用于有效期测试。',confidence:1},true).item;
  const pd = cardPreview(s,[d.id],'演练丁');
  const cd = distill(s,[d.id],'演练丁',{approve:true,stamp:pd.stamp});
  s.update(d.id,d.version,{until:now() - 1},'classify');
  assert.equal(s.current(cd), false, '过期应立即阻断派生引用');

  const e = remember(s,{kind:'fact',claim:'跨空间规则',body:'跨空间规则：仅在本空间授权期限内可注入。',confidence:1},true).item;
  lib.create('reader','Reader');
  const reader = lib.space('reader');
  const grant = permit(s,{reader:'reader',ids:[e.id],scope:'inject',expires:now() + 1000});
  let out = await inject(reader,'跨空间规则',{workspace:'w',session:'r1',task:'t1',once:true,plan:{tokens:1600,resident:0}});
  assert.ok(out.text.includes(e.body));
  revoke(s, grant);
  out = await inject(reader,'跨空间规则',{workspace:'w',session:'r2',task:'t2',once:true,plan:{tokens:1600,resident:0}});
  assert.equal(out.text.includes(e.body), false, '撤权后不得继续注入');
});

test('验收312-C：同名卡增加同文依据也要重审，预览给出增删差异与指纹失效', t => {
  const {s} = lab(t);
  const a = put(s,'同名卡甲','同名卡相同正文。'), b = put(s,'同名卡乙','同名卡相同正文。');
  const p1 = cardPreview(s,[a.id],'同名主题');
  assert.ok(p1.allowed);
  const c = distill(s,[a.id],'同名主题',{approve:true,stamp:p1.stamp});
  assert.equal(c.version, 1);
  assert.equal(c.status, 'active');

  const p2 = cardPreview(s,[b.id],'同名主题');
  assert.ok(p2.previous);
  assert.deepEqual(p2.previous.added, [b.id]);
  assert.deepEqual(p2.previous.removed, []);
  assert.equal(p2.body, p1.body, '正文相同也必须因证据集合变化重新核准');
  assert.ok(p2.allowed);
  assert.notEqual(p2.stamp, p1.stamp);

  assert.throws(() => distill(s,[b.id],'同名主题',{stamp:p2.stamp,approve:false}), /已有生效卡|预览/);
  assert.equal(s.item(c.id).version, 1);
  assert.throws(() => distill(s,[b.id],'同名主题',{stamp:p1.stamp,approve:true}), /选择或依据已更新/);

  const c2 = distill(s,[b.id],'同名主题',{stamp:p2.stamp,approve:true});
  assert.equal(c2.version, 2);
  assert.equal(c2.evidence.length, 2);
  assert.equal(c2.status, 'active');
  assert.ok(s.current(c2));

  manual(s,{action:'edit',id:a.id,version:a.version,body:'同名卡正文已修订。'});
  const info = reviewInfo(s, s.item(c2.id));
  assert.equal(info.reviewState, 'stale');
  assert.equal(info.allowed, false);
  assert.equal(info.eligible, false);
});

test('验收312-D：多张长卡整卡取舍与逐卡字节差额，不记正文，无关问句 0 B', async t => {
  const {s} = lab(t);
  const longA = '规则正文'.repeat(32) + '甲';
  const longB = '规则正文'.repeat(32) + '乙';
  const a = remember(s,{kind:'fact',claim:'长卡预算甲',body:longA,confidence:1},true).item;
  const b = remember(s,{kind:'fact',claim:'长卡预算乙',body:longB,confidence:1},true).item;
  const pa = cardPreview(s,[a.id],'长卡预算甲');
  const pb = cardPreview(s,[b.id],'长卡预算乙');
  assert.ok(pa.allowed && pb.allowed);
  const ca = distill(s,[a.id],'长卡预算甲',{approve:true,stamp:pa.stamp});
  const cb = distill(s,[b.id],'长卡预算乙',{approve:true,stamp:pb.stamp});

  const q = '长卡预算';
  const out = await inject(s,q,{workspace:'w',session:'s1',task:'t1',once:true,plan:{tokens:1000,resident:0}});
  const shownIds = out.shown.map(r => r.id);
  assert.equal([ca.id, cb.id].filter(id => shownIds.includes(id)).length, 1, '小预算下只应整卡选中一张');
  const traces = inbox(s).traces;
  const rows = traces[0].rows.filter(r => r.id === ca.id || r.id === cb.id);
  assert.equal(rows.length, 2);
  const selected = rows.find(r => r.stage === 'selected');
  const skipped = rows.find(r => r.stage === 'skipped');
  assert.ok(selected && skipped);
  assert.equal(skipped.bytes, 0);
  assert.ok(skipped.need > skipped.available && skipped.available >= 0);
  assert.match(skipped.reason, /预算不足|主题预算关闭/);
  assert.equal(JSON.stringify(skipped).includes(longA) || JSON.stringify(skipped).includes(longB), false, '追踪只记预算元数据，不复制正文');
  const picked = selected.id === ca.id ? ca : cb;
  const dropped = selected.id === ca.id ? cb : ca;
  assert.ok(out.text.includes(picked.body));
  assert.equal(out.text.includes(dropped.body), false);
  assert.equal(out.text.split(picked.body).length, 2, '整卡正文只能出现一份');

  // 逐轮线索也按同一完整卡口径与 900 B 共享上限取舍，并记录逐卡缺口
  const frame = contextFor(s,q,{tokens:1000,resident:0,free:1000},true);
  const frameRows = frame.rows.filter(r => r.id === ca.id || r.id === cb.id);
  assert.equal(frameRows.length, 2);
  assert.equal(frameRows.filter(r => r.stage === 'skipped' && r.need > r.available).length, 1);
  const evText = evidenceText(s, frame);
  const framePicked = frame.selected.some(r => r.id === ca.id) ? ca : cb;
  assert.ok(evText.includes(framePicked.body));
  assert.equal(evText.split(framePicked.body).length, 2);

  const miss = await inject(s,'今天天气不错',{workspace:'w',session:'s2',task:'t2',once:true,plan:{tokens:1600,resident:0}});
  assert.equal(miss.bytes, 0);
  assert.equal(miss.shown.length, 0);
  assert.equal(miss.text, '');
});

test('验收312-E：先保留高相关事实最低份额，长卡只借明确闲置量并报告差额', async t => {
  const {s} = lab(t);
  const long = '规则正文'.repeat(32);
  const src = remember(s,{kind:'fact',claim:'长卡预算丙',body:long,confidence:1},true).item;
  const fact = remember(s,{kind:'fact',claim:'预算规则摘要',body:'预算规则摘要：保留关键事实。',confidence:1},true).item;
  const p = cardPreview(s,[src.id],'长卡预算丙');
  assert.ok(p.allowed);
  const c = distill(s,[src.id],'长卡预算丙',{approve:true,stamp:p.stamp});
  const out = await inject(s,'预算规则',{workspace:'w',session:'s1',task:'t1',once:true,plan:{tokens:800,resident:0}});
  assert.ok(out.text.includes(fact.body), '高相关事实的最低份额应先被保留');
  assert.equal(out.text.includes(long), false, '预算不足时整卡暂缓，不能挤掉事实');
  const row = inbox(s).traces[0].rows.find(r => r.id === c.id);
  assert.ok(row && row.stage === 'skipped' && row.bytes === 0);
  assert.ok(row.need > p.bytes - 1 && row.available < row.need);
  assert.match(row.reason, /预算不足/);
});

test('验收312-F：冷态首查独立计时，降级事件不被后续成功覆盖，缺项标未知', async t => {
  const {lib, s} = lab(t);
  remember(s,{kind:'fact',claim:'冷启动规则',body:'冷启动规则：演练查询计时。',confidence:1},true);
  const cfg = settings(s).resources;
  configure(lib, s, {resources:{...cfg, online:1}}, true);
  s.set('generation',{id:'trial-gen',profile});
  const originalFetch = globalThis.fetch;
  let embedCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/api/tags')) {
      return new Response(JSON.stringify({models:[{name:model.model,digest:model.digest}]}),{status:200,headers:{'Content-Type':'application/json'}});
    }
    if (String(url).endsWith('/api/embed')) {
      embedCalls++;
      if (embedCalls === 1) return new Response('busy',{status:503});
      return new Response(JSON.stringify({embeddings:[Array.from({length:1024},() => 0)],load_duration:5_000_000,prompt_eval_duration:2_000_000, prompt_eval_count:7,total_duration:9_000_000}),{status:200,headers:{'Content-Type':'application/json'}});
    }
    throw new Error('unexpected fetch ' + url);
  };
  try {
    const cold = await recall(s,'冷启动规则',{task:'cold-first'});
    assert.equal(cold.stats.degraded, true);
    assert.ok(cold.stats.timing.failedAtMs >= 0);
    const ok = await recall(s,'冷启动规则',{task:'cold-warm'});
    assert.equal(ok.stats.degraded, false);
    assert.ok(ok.stats.timing.queueMs >= 0);
    assert.ok(ok.stats.timing.tagsMs >= 0);
    assert.ok(ok.stats.timing.httpMs >= 0);
    assert.ok(ok.stats.timing.rankMs >= 0);
    assert.equal(ok.stats.timing.loadMs, 5);
    assert.equal(ok.stats.timing.computeMs, 2);
    assert.ok(ok.stats.ms >= ok.stats.timing.rankMs);
    const events = s.rows('SELECT payload FROM events ORDER BY seq').map(r => JSON.parse(r.payload))
      .filter(e => e.module === 'recall' && ['cold-first','cold-warm'].includes(e.task));
    assert.equal(events.length, 2);
    assert.equal(events[0].type, 'degraded');
    assert.ok(events[0].result.timing.failedAtMs >= 0);
    assert.equal(events[1].type, 'result');
    assert.ok(events[1].result.timing.httpMs >= 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('验收312-G：环境标识仅由服务端显式隔离模拟开关决定，普通库不冒充隔离副本', async t => {
  const {lib} = lab(t);
  const plain = await direct(lib,'summary',{space:'default'},{operator:true});
  assert.equal(plain.env, undefined);
  assert.equal(typeof plain.db, 'string');
  const sim = await direct(lib,'summary',{space:'default'},{operator:true,simulation:true});
  assert.equal(sim.env?.isolated, true);
  assert.match(sim.env.label, /隔离试用/);
  assert.match(sim.env.label, /不会写入正式库/);
  assert.equal(typeof sim.env.path, 'string');
});

test('验收312-H：正文相同的不同主题卡不得被静默去重，首轮与逐轮都逐卡记预算', async t => {
  const { s } = lab(t);
  const body = '同文正文。'.repeat(30);
  const a = remember(s,{kind:'fact',claim:'同文卡甲',body,confidence:1},true).item;
  const b = remember(s,{kind:'fact',claim:'同文卡乙',body,confidence:1},true).item;
  const pa = cardPreview(s,[a.id],'同文主题甲');
  const pb = cardPreview(s,[b.id],'同文主题乙');
  assert.ok(pa.allowed && pb.allowed);
  assert.equal(pa.body, pb.body);
  const ca = distill(s,[a.id],'同文主题甲',{approve:true,stamp:pa.stamp});
  const cb = distill(s,[b.id],'同文主题乙',{approve:true,stamp:pb.stamp});
  const q = '同文主题';
  const out = await inject(s,q,{workspace:'w',session:'s1',task:'t1',once:true,plan:{tokens:1000,resident:0}});
  const rows = inbox(s).traces[0].rows.filter(r => r.id === ca.id || r.id === cb.id);
  assert.equal(rows.length, 2, '两张不同主题的卡都应有逐卡追踪');
  assert.ok(rows.some(r => r.stage === 'selected'));
  assert.ok(rows.some(r => r.stage === 'skipped' && r.need > r.available));
  assert.ok(out.text.includes(pa.body));
  const frame = contextFor(s,q,{tokens:1000,resident:0,free:1000},true);
  const frows = frame.rows.filter(r => r.id === ca.id || r.id === cb.id);
  assert.equal(frows.length, 2, '逐轮线索同样不能把另一主题卡静默去重');
  assert.ok(frows.some(r => r.stage === 'skipped' && r.need > r.available));
});
