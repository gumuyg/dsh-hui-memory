import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {lab} from './helpers.mjs';
import {remember} from '../../lib/evo/memory.mjs';
import {cardPreview, distill} from '../../lib/evo/brain.mjs';
import {serve} from '../../lib/evo/http.mjs';

function loadDesk(fetchImpl) {
  const scene = readFileSync(new URL('../../lib/ui/03-scene.js', import.meta.url), 'utf8');
  const wb = readFileSync(new URL('../../lib/evo/workbench.js', import.meta.url), 'utf8');
  const pages = readFileSync(new URL('../../lib/evo/pages.js', import.meta.url), 'utf8');
  const libs = readFileSync(new URL('../../lib/evo/libraries.js', import.meta.url), 'utf8');
  const journal = readFileSync(new URL('../../lib/evo/journal.js', import.meta.url), 'utf8');
  const dash = readFileSync(new URL('../../lib/evo/dashboard.js', import.meta.url), 'utf8');
  const panels = readFileSync(new URL('../../lib/evo/panels.js', import.meta.url), 'utf8');
  const map = readFileSync(new URL('../../lib/evo/map.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../lib/evo/style.css', import.meta.url), 'utf8');
  const sceneFns = scene.slice(scene.indexOf('function hashSeed'), scene.indexOf('class Scene3D'));
  const store = new Map();
  const ctx = {
    fetch: fetchImpl, AbortController, DOMException, Error, URLSearchParams, crypto: globalThis.crypto,
    location: { search: '', hash: '', pathname: '/' },
    sessionStorage: { getItem: () => '', setItem: () => {} },
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)) },
    history: { replaceState: () => {} }, setTimeout, clearTimeout, setInterval, clearInterval, css,
    document: { hidden: false, createElement: () => ({}), activeElement: null },
    prompt: () => null, confirm: () => true, edgeName: k => k,
  };
  return vm.runInNewContext(`
    const module={exports:{}},React=null;
    ${sceneFns}
    ${wb}
    ${pages}
    ${libs}
    ${journal}
    ${dash}
    ${panels}
    ${map}
    ({Desk});
  `, ctx);
}

function classList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...xs) => xs.forEach(x => set.add(x)), remove: (...xs) => xs.forEach(x => set.delete(x)),
    toggle: (x, force) => { if (force === undefined) { if (set.has(x)) { set.delete(x); return false; } set.add(x); return true; } if (force) set.add(x); else set.delete(x); return !!force; },
    contains: x => set.has(x),
  };
}

function makeDesk(Desk, { token, overrides = {} } = {}) {
  const toast = { classList: classList(), textContent: '' };
  const bar = { innerHTML: '', querySelector: () => null };
  const strip = { innerHTML: '', querySelector: () => null };
  const main = { innerHTML: '', classList: classList(), querySelector: () => null };
  const detail = { innerHTML: '', hidden: true, querySelector: () => null, scrollIntoView() {} };
  const shell = { clientWidth: 1280, classList: classList(['shell']), inert: false };
  const ver = { textContent: '' };
  const focus0 = { focused: 0, focus() { this.focused++; } };
  const check = { checked: false, disabled: false, focused: 0, focus() { this.focused++; } };
  const confirmBtn = { disabled: false, focus() {} };
  const cancelBtn = { disabled: false, focus() {} };
  const modal = {
    hidden: true, innerHTML: '',
    querySelector(sel) { if (sel === '#hui-modal-check') return check; if (sel === '#hui-modal-confirm') return confirmBtn; return null; },
    querySelectorAll() { return [check, cancelBtn, confirmBtn]; },
  };
  const topicInput = { value: '' };
  const box = { innerHTML: '' };
  const submitBtn = { textContent: '', disabled: false };
  const delegateCount = { value: '1' };
  const delegateTtl = { value: '900' };
  const el = { activeElement: focus0, querySelectorAll: () => [], host: { attrs: {}, setAttribute() {} } };
  const map = {
    '#hui-modal': modal, '.shell': shell, '.toast': toast, '.bar': bar, '.statstrip': strip, main, '#detail': detail,
    '#version': ver, '#hui-modal-check': check, '#card-preview-box': box, '#card-submit-btn': submitBtn,
    '#card-approve-check': check, '#add-card input[name="topic"]': topicInput,
    '#delegate-count': delegateCount, '#delegate-ttl': delegateTtl,
  };
  const d = Object.create(Desk.prototype);
  Object.assign(d, {
    rev: 1, embedded: false, library: 'local', space: 'default', edit: true, page: 'reflection', evoTab: 'inbox', theme: 'starfield',
    inboxTab: 'memories', inboxSel: new Set(), _inboxData: null, _inboxResult: null, _modal: null, _modalReturnFocus: null,
    cardDraft: null, _cardPreviewSeq: 0, _cardPreviewTimer: 0,
    filter: {}, map: {}, rows: [], views: new Map(), traceTrail: [], traceCtx: null, focusPlanId: null, lastAttentionChange: null,
    _pendingWrite: null, _pendingWriteAuth: null, _lastWriteOutcome: null, _lastWriteDetail: '', _refreshStage: '', _lastLoadedPlans: null,
    _pendingDocPrefill: null, _docUpdateSourceId: null, _docUpdateLock: null, _troubleCtx: null, _returnFromTrouble: null,
    _connCheck: null, _lastSystem: null, _lastSearchSnap: null, catalog: null, info: null, abort: new AbortController(),
    followSession: false, token, el, $: sel => map[sel] || null, ...overrides,
  });
  return { d, toast, bar, strip, main, detail, shell, modal, check, confirmBtn, cancelBtn, focus0, box, submitBtn, topicInput, el, delegateCount, delegateTtl };
}

async function startServer(t, lib, simulation = false) {
  const { origin, token, server } = await serve(lib, 0, simulation);
  t.after(() => { try { server.closeAllConnections?.(); } catch {} return new Promise(r => server.close(() => r())); });
  return { origin, token, server };
}

function proxyFetch(origin, token) {
  return (url, init) => fetch(origin + url, { ...init, headers: { ...(init?.headers || {}), 'x-hui-review': token } });
}

test('验收312-UI1：收件箱四态渲染、显式确认弹窗、追认后撤销并实时刷新', async t => {
  const { lib, s } = lab(t);
  const hist = s.add({kind:'fact',claim:'历史规则',body:'历史规则：演练只在隔离副本进行。',source:'reviewer',status:'active',truth:'reported',confidence:.49});
  const pend = remember(s,{kind:'fact',claim:'待核规则',body:'待核规则：演练前核对。'}).item;
  const src = remember(s,{kind:'fact',claim:'演练主题规则',body:'演练主题规则：完整正文。',confidence:1},true).item;
  const p = cardPreview(s,[src.id],'演练主题');
  const card = distill(s,[src.id],'演练主题',{stamp:p.stamp,approve:false});
  assert.equal(card.status,'pending');
  const { origin, token } = await startServer(t, lib);
  const { Desk } = loadDesk(proxyFetch(origin, token));
  const h = makeDesk(Desk, { token });
  await h.d.refresh();
  assert.ok(h.main.innerHTML.includes('待你过目 · 统一审核收件箱'));
  assert.ok(h.main.innerHTML.includes('data-testid="quota-bar"'));
  assert.ok(h.main.innerHTML.includes('已用 0 / 上限 5'));
  assert.ok(h.main.innerHTML.includes('历史规则'));
  assert.ok(h.main.innerHTML.includes('当前可参考'));
  assert.ok(h.main.innerHTML.includes('暂不可参考'));
  assert.ok(h.main.innerHTML.includes('待核主题卡 (1)'));

  // 未勾选不可确认；旧版本/未确认弹窗不会写入
  await h.d.action('inboxSingle',{id:hist.id,version:hist.version,action:'ratify'});
  assert.equal(h.modal.hidden, false);
  assert.equal(h.shell.inert, true);
  assert.ok(h.modal.innerHTML.includes('role="dialog"'));
  assert.ok(h.modal.innerHTML.includes('aria-modal="true"'));
  assert.ok(h.modal.innerHTML.includes('aria-labelledby="hui-modal-title"'));
  assert.ok(h.modal.innerHTML.includes('确认追认历史审核'));
  assert.ok(h.modal.innerHTML.includes('id="hui-modal-check"'));
  assert.ok(h.modal.innerHTML.includes('disabled'));
  assert.equal(s.approval(s.item(hist.id)), null);
  await h.d.action('modalConfirm',{});
  assert.equal(s.approval(s.item(hist.id)), null, '未勾选明确确认不得写入');
  assert.ok(h.toast.textContent.includes('请先勾选'));
  h.check.checked = true;
  await h.d.action('modalConfirm',{});
  assert.equal(h.modal.hidden, true);
  assert.equal(h.shell.inert, false);
  const approved = s.item(hist.id);
  assert.ok(s.approval(approved));
  assert.ok(h.main.innerHTML.includes('最近一次批量处理结果'));
  assert.ok(h.main.innerHTML.includes('撤销核准'));
  assert.ok(h.d._inboxResult.results[0].ok);
  const r = h.d._inboxResult.results[0];

  // 撤销后刷新：审批痕迹消失、记录回到待追认收件箱、结果条清除
  await h.d.action('inboxUndo',{id:r.id,version:r.version});
  assert.equal(h.modal.hidden, false);
  assert.ok(h.modal.innerHTML.includes('撤销本次核准'));
  assert.ok(h.modal.innerHTML.includes('将恢复审核前的状态'));
  await h.d.action('modalConfirm',{});
  assert.equal(s.approval(s.item(hist.id)), null);
  assert.equal(h.d._inboxResult, null);
  assert.equal(h.main.innerHTML.includes('最近一次批量处理结果'), false);
  assert.ok(h.main.innerHTML.includes('历史规则'));
  assert.ok(h.main.innerHTML.includes('追认历史审核'));

  // 撤销的键盘路径：Esc 关闭并恢复焦点，Tab 循环留在弹窗内
  h.check.checked = false;
  await h.d.action('inboxSingle',{id:hist.id,version:s.item(hist.id).version,action:'ratify'});
  h.focus0.focused = 0;
  h.d.modalKey({ key: 'Escape', preventDefault() {} });
  assert.equal(h.modal.hidden, true);
  assert.equal(h.shell.inert, false);
  assert.equal(h.focus0.focused, 1);
  await h.d.action('inboxSingle',{id:hist.id,version:s.item(hist.id).version,action:'ratify'});
  h.el.activeElement = h.confirmBtn;
  h.d.modalKey({ key: 'Tab', shiftKey: false, preventDefault() {} });
  assert.equal(h.check.focused >= 1, true);
  h.el.activeElement = h.check;
  h.d.modalKey({ key: 'Tab', shiftKey: true, preventDefault() {} });
  assert.ok(h.confirmBtn.focus);
  h.d.closeModal();
});

test('验收312-UI2：主题卡实时预览展示完整正文、带包装字节、同名差异与待核草稿/核准切换', async t => {
  const { lib, s } = lab(t);
  const body = '预览规则正文。'.repeat(20);
  const a = remember(s,{kind:'fact',claim:'预览规则',body,confidence:1},true).item;
  const b = remember(s,{kind:'fact',claim:'预览补充',body,confidence:1},true).item;
  const big = remember(s,{kind:'fact',claim:'超大规则',body:'超大正文。'.repeat(50),confidence:1},true).item;
  const pa = cardPreview(s,[a.id],'预览主题');
  assert.ok(pa.allowed);
  const first = distill(s,[a.id],'预览主题',{stamp:pa.stamp,approve:true});
  assert.equal(first.status,'active');
  const { origin, token } = await startServer(t, lib);
  const { Desk } = loadDesk(proxyFetch(origin, token));
  const h = makeDesk(Desk, { token, overrides: { page: 'brain' } });
  h.d.catalog = await h.d.req('libraries');
  h.d.cardDraft = { ids: [a.id, b.id], items: new Map(), candidates: [], preview: null };
  h.topicInput.value = '预览主题';
  await h.d.refreshCardPreview();
  const p2 = h.d.cardDraft.preview;
  assert.ok(p2.allowed);
  assert.ok(h.box.innerHTML.includes('完整卡片正文预览'));
  assert.ok(h.box.innerHTML.includes('带包装 UTF-8 字节预算'));
  assert.ok(h.box.innerHTML.includes(`${p2.bytes} / 640 B`));
  assert.ok(h.box.innerHTML.includes(body));
  assert.ok(h.box.innerHTML.includes('同名旧卡合并对比'));
  assert.ok(h.box.innerHTML.includes('新增 1 条'));
  assert.ok(h.box.innerHTML.includes(String(p2.stamp).slice(0,16)));
  assert.equal(h.box.innerHTML.includes(body.slice(70)), true);

  h.check.checked = true;
  h.d.syncCardSubmitState();
  assert.equal(h.submitBtn.textContent, '核准并生效主题卡');
  assert.equal(h.check.disabled, false);

  h.d.cardDraft = { ids: [big.id], items: new Map(), candidates: [], preview: null };
  h.topicInput.value = '超大主题';
  await h.d.refreshCardPreview();
  assert.equal(h.d.cardDraft.preview.allowed, false);
  assert.ok(h.box.innerHTML.includes('阻断原因'));
  assert.ok(h.box.innerHTML.includes('超过'));
  assert.equal(h.check.disabled, true);
  assert.equal(h.check.checked, false);
  assert.equal(h.submitBtn.textContent, '存为待核草稿');
});

test('验收312-UI3：顶栏环境标识来自服务端核验，普通库不冒充隔离副本', async t => {
  const { lib, s } = lab(t);
  const pend = remember(s,{kind:'fact',claim:'环境核验样例',body:'环境核验样例正文。'}).item;
  const sim = await startServer(t, lib, true);
  const { Desk } = loadDesk(proxyFetch(sim.origin, sim.token));
  const h = makeDesk(Desk, { token: sim.token });
  await h.d.refresh();
  assert.ok(h.strip.innerHTML.includes('隔离试用 · 不会写入正式库'));
  assert.ok(h.strip.innerHTML.includes('查看路径'));
  const modalHtml = h.d.buildReviewModalHtml([{id:pend.id,version:pend.version,action:'confirm'}]);
  assert.ok(modalHtml.includes('目标环境：'));
  assert.ok(modalHtml.includes('隔离试用 · 不会写入正式库'));
  assert.ok(modalHtml.includes('quota-bar'));
  // 同一库用普通服务打开时只显示数据库路径，不标隔离
  const plain = await startServer(t, lib, false);
  const h2 = makeDesk(loadDesk(proxyFetch(plain.origin, plain.token)).Desk, { token: plain.token });
  await h2.d.refresh();
  assert.ok(h2.strip.innerHTML.includes('当前数据库路径'));
  assert.equal(h2.strip.innerHTML.includes('隔离试用 · 不会写入正式库'), false);
  const plainModal = h2.d.buildReviewModalHtml([{id:pend.id,version:pend.version,action:'confirm'}]);
  assert.equal(plainModal.includes('隔离试用 · 不会写入正式库'), false);
});

test('验收312-UI4：受控代办由工作台显式签发、显示剩余次数与期限并可撤销', async t => {
  const { lib, s } = lab(t);
  const p = remember(s,{kind:'fact',claim:'界面委托规则',body:'界面委托规则正文。'}).item;
  const h = s.add({kind:'fact',claim:'界面历史规则',body:'界面历史规则正文。',source:'reviewer',status:'active',truth:'reported',confidence:.49});
  const { origin, token } = await startServer(t, lib);
  const { Desk } = loadDesk(proxyFetch(origin, token));
  const hd = makeDesk(Desk, { token, overrides: {
    followSession: true, hostSessionId: 'sess-ui', boundSessionId: 'sess-ui',
    boundTarget: { library: 'local', space: 'default' },
  } });
  await hd.d.refresh();
  assert.ok(hd.main.innerHTML.includes('为勾选签发受控代办'));
  hd.d.inboxSel.add(`${h.id}|${h.version}|ratify`);
  await hd.d.action('inboxDelegate',{});
  assert.equal(hd.modal.hidden, false);
  assert.ok(hd.modal.innerHTML.includes('签发受控代办（1 项）'));
  assert.ok(hd.modal.innerHTML.includes('id="delegate-count"'));
  assert.ok(hd.modal.innerHTML.includes('id="delegate-ttl"'));
  assert.ok(hd.modal.innerHTML.includes('仅授权') || hd.modal.innerHTML.includes('限时限次'));
  hd.check.checked = true;
  hd.delegateCount.value = '1';
  hd.delegateTtl.value = '900';
  await hd.d.action('modalConfirm',{});
  assert.equal(hd.modal.hidden, true);
  const grants = s.get('reviewGrants', []);
  assert.equal(grants.length, 1);
  assert.equal(grants[0].sessionId, 'sess-ui');
  assert.equal(grants[0].count, 1);
  assert.equal(grants[0].targets[0].id, h.id);
  assert.equal(grants[0].targets[0].action, 'ratify');
  assert.ok(grants[0].expiresAt > Math.floor(Date.now() / 1000));
  assert.ok(hd.main.innerHTML.includes('受控代办授权'));
  assert.ok(hd.main.innerHTML.includes('撤销委托'));

  await hd.d.action('inboxRevokeGrant',{id: grants[0].id});
  assert.equal(hd.modal.hidden, false);
  await hd.d.action('modalConfirm',{});
  assert.equal(hd.modal.hidden, true);
  assert.equal(s.get('reviewGrants',[])[0].revoked, true);
  assert.ok(hd.main.innerHTML.includes('已撤销'));
});
