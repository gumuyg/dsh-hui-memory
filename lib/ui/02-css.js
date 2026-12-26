/* ──────────────────────────────────────────────────────────────
 * 洄 · 样式规范（oil-ui 迁移：单层，不再叠版本覆盖）
 *
 * 北极星：一层墨 + 一处玫瑰。
 *   明度 = 记忆的重量（越固化越亮，越沉底越暗）；
 *   玫瑰只出现在三处：主动作、当前选中、焦点环。其余一律中性。
 *
 * 段落顺序即优先级，后面的段不重写前面的段，只补前面没覆盖的局部：
 *   1 token · 2 排版 · 3 控件语法 · 4 容器与版面 · 5 动效
 *   6 星图 · 7 各页结构
 * 新增样式的唯一合法位置是它所属的那一段。不要再开「vNN 配色」整块覆盖。
 * ────────────────────────────────────────────────────────────── */

const CSS = `
/* ══ 1 · token ══════════════════════════════════════════════
   token 要挂在每一个「渲染根」上：弹窗在 .hui-root 内、切库浮层 / 悬浮入口 /
   全屏 overlay / 错误卡片直接挂在 body 上，都落在 .hui-shell 之外。
   漏掉任何一个，那个节点上的 var(--) 会全部解析失败 → 边框消失、文字发虚。 */
.hui-root,.hui-shell,.hui-modal-back,.db-pop,.hui-launch,.hui-overlay,.hui-error-box{
  --ink-0:#0a101a; --ink-1:#101a29; --ink-2:#172337; --ink-3:#203047;
  --hair:rgba(190,210,244,.13); --hair-2:rgba(190,210,244,.26);
  --t-1:#f4f6fb; --t-2:#d3ddeb; --t-3:#a4b6ce; --t-4:#879db8;
  --rose:#f6a9cc; --rose-2:#ffd1e5; --rose-ink:#391b37; --rose-soft:rgba(246,169,204,.13); --rose-line:rgba(246,169,204,.58);
  --st-fixed:#f4f6fb; --st-live:#9fb4d8; --st-conflict:#f0b46a; --st-deep:#6b7280;
  --ok:#79e0b0; --warn:#f0b46a; --bad:#ff8f9a;
  --sp-1:4px; --sp-2:8px; --sp-3:12px; --sp-4:16px; --sp-5:24px; --sp-6:32px;
  --r-1:8px; --r-2:12px; --r-3:16px;
  --f-xs:12px; --f-sm:14px; --f-md:16px; --f-lg:20px;
  --z-1:10; --z-2:20; --z-3:30; --z-4:50;
  --focus:0 0 0 2px var(--ink-0),0 0 0 4px var(--rose-line);
  /* 旧变量名继续可用，指向同一套 token */
  --hui-bg:var(--ink-0); --hui-panel:var(--ink-1); --hui-line:var(--hair); --hui-line-strong:var(--hair-2);
  --hui-text:var(--t-1); --hui-dim:var(--t-2); --hui-faint:var(--t-3);
  --hui-rose:var(--rose); --hui-blue:var(--st-live); --hui-amber:var(--st-conflict);
  --bg-page:var(--ink-0); --bg-card:var(--ink-2); --bg-inset:var(--ink-1); --hin-rose:var(--rose);
}
.hui-shell{
  position:relative;display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;container-type:inline-size;color-scheme:dark;
  background:radial-gradient(1200px 720px at 50% -14%,rgba(255,95,158,.07),transparent 62%),
             radial-gradient(1000px 640px at 92% 108%,rgba(120,160,255,.06),transparent 66%),
             linear-gradient(135deg,#142136 0%,var(--ink-0) 65%,#101728 100%);
  color:var(--t-1);
  font-family:-apple-system,"PingFang SC","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif;
  font-size:var(--f-sm);line-height:1.65;-webkit-font-smoothing:antialiased;
}
.hui-shell *{box-sizing:border-box}
.hui-shell ::-webkit-scrollbar{width:10px;height:10px}
.hui-shell ::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14);border-radius:8px;border:3px solid transparent;background-clip:padding-box}
.hui-shell ::-webkit-scrollbar-thumb:hover{background:rgba(255,255,255,.26);background-clip:padding-box}
.hui-shell ::-webkit-scrollbar-track{background:transparent}
.hui-shell :focus{outline:none}
.hui-shell :focus-visible{box-shadow:var(--focus);border-radius:var(--r-1)}
.hui-shell button{font-family:inherit}
.hui-shell [role="button"]{cursor:pointer}
.hui-root{position:relative;display:flex;flex-direction:column;height:100%;min-height:0}

/* ══ 2 · 排版 ══════════════════════════════════════════════
   角色固定：display 页头 / title 块标题 / body 正文 / meta 辅助 / num 数据。
   这是每天长时间使用的高密度工具，正文 13–14px 起，不靠 9–11px 细字营造精致。 */
.view-head{display:flex;flex-direction:column;gap:8px;margin:0 0 var(--sp-3);padding:14px 2px 18px;border-bottom:1px solid var(--hair)}
.view-title{font-size:clamp(22px,2.5vw,32px);font-weight:650;letter-spacing:.01em;line-height:1.3;color:var(--t-1)}
.view-intro{font-size:var(--f-sm);line-height:1.7;color:var(--t-3);max-width:76ch;text-wrap:pretty}
.card-title{font-size:var(--f-md);font-weight:600;letter-spacing:.01em;line-height:1.4;color:var(--t-1)}
.card-hint{font-size:var(--f-sm);line-height:1.7;color:var(--t-3);max-width:78ch;text-wrap:pretty}
.hui-sub,.rail-sub,.pmeta,.note-meta,.doc-meta{font-size:var(--f-xs);line-height:1.6;color:var(--t-3)}
.hui-shell code,.hui-pre,.log-box{font-family:ui-monospace,"Cascadia Mono","JetBrains Mono",Consolas,monospace}
.hui-pre{font-size:var(--f-sm);line-height:1.7;max-height:280px;overflow:auto;white-space:pre-wrap;
  word-break:break-word;padding:var(--sp-3);border-radius:var(--r-2);background:var(--ink-1);border:1px solid var(--hair)}
.hui-num,.mem-num,.note-s,.rg-s,.lr-w,.sum-v,.sea-num b,.hui-stat-num b,.space-kv .v,
.mem-cell,.rail-s,.hui-tbl-cell.n{font-variant-numeric:tabular-nums;font-feature-settings:"tnum"}

/* ══ 3 · 控件语法 ═════════════════════════════════════════
   一套逻辑贯穿按钮 / 胶囊 / 输入 / 开关 / 行 / 空态：圆角 --r-2、高度 ≥30px、
   120ms 短促过渡、按下有回应、选中用会移动的底板而不是「旧的熄灭新的点亮」。 */
.hui-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;
  min-height:32px;padding:0 var(--sp-4);border-radius:var(--r-2);
  border:1px solid var(--hair);background:var(--ink-3);color:var(--t-2);
  font-size:var(--f-sm);white-space:nowrap;cursor:pointer;
  transition:background .12s ease,border-color .12s ease,color .12s ease,transform .12s ease}
.hui-btn:hover{background:#1c2230;border-color:var(--hair-2);color:var(--t-1)}
.hui-btn:active{transform:translateY(1px)}
.hui-btn:disabled{opacity:.4;cursor:not-allowed;transform:none}
.hui-btn.primary{background:var(--rose);border-color:transparent;color:var(--rose-ink);font-weight:600}
.hui-btn.primary:hover{background:var(--rose-2)}
.hui-btn.ghost{background:transparent;border-color:var(--hair);color:var(--t-3)}
.hui-btn.ghost:hover{background:rgba(255,255,255,.05);color:var(--t-1)}
.hui-btn.danger{background:transparent;border-color:rgba(255,143,154,.34);color:var(--bad)}
.hui-btn.danger:hover{background:rgba(255,143,154,.1);border-color:rgba(255,143,154,.55);color:#ffb9c1}
.hui-btn.sm{min-height:28px;padding:0 10px;font-size:var(--f-xs);border-radius:var(--r-1)}
.hui-btn.tiny{min-height:26px;padding:0 9px;font-size:var(--f-xs);border-radius:var(--r-1)}
.hui-btn.icon{width:32px;min-height:32px;height:32px;padding:0;font-size:var(--f-md);border-radius:var(--r-2)}
.hui-btn.icon.on{background:var(--rose-soft);border-color:var(--rose-line);color:var(--rose-2)}
.hui-link{background:none;border:0;padding:0;min-height:0;height:auto;color:var(--rose-2);font-size:var(--f-sm);cursor:pointer}
.hui-link:hover{text-decoration:underline;color:#ffc4dd}

.hui-chip{display:inline-flex;align-items:center;gap:6px;min-height:24px;padding:0 10px;border-radius:999px;
  border:1px solid var(--hair);background:transparent;color:var(--t-3);font-size:var(--f-xs);white-space:nowrap}
.hui-chip b{color:var(--t-1);font-weight:600}
button.hui-chip{cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease}
button.hui-chip:hover{background:rgba(255,255,255,.06);color:var(--t-1)}
.hui-chip.on,.hui-chip.active{background:var(--rose-soft);border-color:var(--rose-line);color:var(--rose-2)}
.hui-chip.warn{border-color:rgba(240,180,106,.4);color:var(--warn)}
.hui-chip.s-fixed{color:var(--st-fixed);border-color:rgba(255,255,255,.3)}
.hui-chip.s-live{color:var(--st-live);border-color:rgba(159,180,216,.28)}
.hui-chip.s-conflict{color:var(--st-conflict);border-color:rgba(240,180,106,.34)}
.hui-chip.s-deep{color:var(--st-deep);border-color:rgba(107,114,128,.3)}
.hui-chip.s-tombstone{color:var(--st-deep);border-style:dashed}
.hui-chip.s-superseded{color:var(--t-4);border-color:transparent}
.hui-chip.pin{color:var(--rose-2);border-color:rgba(255,143,190,.26)}
.on-chip{background:var(--rose-soft);border-color:var(--rose-line);color:var(--rose-2)}

.hui-seg{max-width:100%;overflow-x:auto;position:relative;display:inline-flex;gap:2px;padding:3px;border-radius:14px;
  border:1px solid var(--hair);background:var(--ink-1);flex:0 1 auto}
.hui-seg-thumb{position:absolute;left:0;top:3px;height:calc(100% - 6px);width:0;border-radius:11px;
  background:var(--rose-soft);border:1px solid var(--rose-line);opacity:0;pointer-events:none;
  transition:transform .26s cubic-bezier(.22,1,.36,1),width .26s cubic-bezier(.22,1,.36,1),opacity .18s}
.hui-seg-item{position:relative;z-index:1;min-height:28px;padding:0 12px;border:0;border-radius:11px;
  background:transparent;color:var(--t-3);font-size:var(--f-sm);cursor:pointer;white-space:nowrap;transition:color .14s ease}
.hui-seg-item:hover{color:var(--t-1)}
.hui-seg-item.on{color:var(--rose-2);font-weight:600}

.hui-input,.hui-select,.hui-textarea{width:100%;min-height:32px;padding:6px 11px;border-radius:var(--r-2);
  border:1px solid var(--hair);background:var(--ink-1);color:var(--t-1);
  font-size:var(--f-sm);font-family:inherit;outline:none;transition:border-color .12s ease,box-shadow .12s ease}
.hui-input::placeholder,.hui-textarea::placeholder,.hui-gsearch-input::placeholder{color:var(--t-4)}
.hui-input:hover,.hui-select:hover,.hui-textarea:hover{border-color:var(--hair-2)}
.hui-input:focus,.hui-select:focus,.hui-textarea:focus{border-color:var(--rose-line);box-shadow:0 0 0 3px rgba(255,95,158,.1)}
.hui-select{width:auto;padding-right:26px;appearance:none;
  background-image:linear-gradient(45deg,transparent 50%,var(--t-3) 50%),linear-gradient(135deg,var(--t-3) 50%,transparent 50%);
  background-position:calc(100% - 13px) 14px,calc(100% - 8px) 14px;background-size:5px 5px,5px 5px;background-repeat:no-repeat}
.hui-select.wide{flex:1;min-width:0}
.hui-select.tiny-select{min-height:28px;padding:0 24px 0 8px;font-size:var(--f-xs);background-position:calc(100% - 12px) 12px,calc(100% - 7px) 12px}
.hui-textarea{resize:vertical;line-height:1.75;min-height:120px;max-height:280px}
.hui-shell input[type=text],.hui-shell input[type=password],.hui-shell input[type=number]{
  background:var(--ink-1);border:1px solid var(--hair);border-radius:var(--r-2);color:var(--t-1);
  font-size:var(--f-sm);padding:6px 11px;outline:none;font-family:inherit;min-height:32px}
.hui-shell textarea{width:100%;resize:vertical;line-height:1.75}

.hui-toggle{position:relative;width:36px;height:20px;border-radius:999px;border:0;
  background:rgba(255,255,255,.14);cursor:pointer;transition:background .18s ease;flex:0 0 auto;padding:0}
.hui-toggle::after{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;
  background:#e8ecf5;transition:transform .18s cubic-bezier(.22,1,.36,1)}
.hui-toggle.on{background:var(--rose)}
.hui-toggle.on::after{transform:translateX(16px)}
.hui-check{display:inline-flex;align-items:center;gap:7px;font-size:var(--f-sm);color:var(--t-2);cursor:pointer;padding:4px 0}
.hui-check input{width:15px;height:15px;accent-color:var(--rose);cursor:pointer;margin:0}

.hui-meter,.hui-bar{height:4px;border-radius:999px;background:rgba(255,255,255,.1);overflow:hidden;flex:1 1 auto;min-width:40px}
.hui-meter > i,.hui-bar > i{display:block;height:100%;border-radius:999px;
  background:linear-gradient(90deg,rgba(255,255,255,.34),#fff);transition:width .3s cubic-bezier(.22,1,.36,1)}
.hui-bar.big{height:6px}
.hui-stat-num{display:flex;flex-direction:column;align-items:center;gap:1px;line-height:1.15}
.hui-stat-num b{font-size:var(--f-lg);font-weight:600;color:#fff}
.hui-stat-num i{font-style:normal;font-size:var(--f-xs);color:var(--t-3)}

.hui-list{display:flex;flex-direction:column;gap:2px}
.hui-row-item{display:flex;align-items:center;gap:var(--sp-2);padding:8px 10px;border-radius:var(--r-2);
  border:1px solid transparent;cursor:pointer;transition:background .12s ease,border-color .12s ease}
.hui-row-item:hover{background:rgba(255,255,255,.05);border-color:var(--hair)}
.hui-row-item.on{background:var(--rose-soft);border-color:var(--rose-line)}
.hui-row-item .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--f-sm)}
.hui-row-item .n{font-size:var(--f-xs);color:var(--t-3)}
.hui-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;box-shadow:0 0 8px currentColor}
.hui-row{display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap}
.row-inline{display:flex;gap:var(--sp-2);align-items:center;margin-top:10px}
.pick-row,.budget-row,.hui-seg-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.hui-tbl-wrap{display:flex;flex-direction:column;border:1px solid var(--hair);border-radius:var(--r-2);overflow:auto}
.hui-tbl-row{display:grid;grid-template-columns:var(--tbl-cols,minmax(0,1fr) 92px 150px 46px 84px);
  align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid rgba(255,255,255,.05);font-size:var(--f-sm)}
.hui-tbl-row:last-child{border-bottom:0}
.hui-tbl-head{background:rgba(255,255,255,.035);color:var(--t-3);font-size:var(--f-xs);letter-spacing:.05em;cursor:default}
.hui-tbl-cell{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hui-tbl-cell.n{text-align:right}
.hui-tbl{width:100%;border-collapse:collapse;font-size:var(--f-sm)}
.hui-tbl th,.hui-tbl td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--hair)}
.hui-tbl th{color:var(--t-3);font-weight:500;font-size:var(--f-xs)}
.hui-tbl td.num{font-variant-numeric:tabular-nums}

.hui-empty-state{background:var(--ink-1);display:flex;flex-direction:column;align-items:center;gap:var(--sp-2);
  padding:var(--sp-5);border:1px dashed var(--hair-2);border-radius:var(--r-3);color:var(--t-3);font-size:var(--f-sm);text-align:center}
.hui-empty-state b{color:var(--t-2);font-weight:500;font-size:var(--f-sm)}
.hui-empty-state .empty-hint{font-size:var(--f-xs);color:var(--t-4);max-width:52ch;line-height:1.7}
.hui-empty,.hui-empty-hint{border:1px dashed var(--hair-2);border-radius:var(--r-3);padding:18px;text-align:center;color:var(--t-3);font-size:var(--f-sm)}
.hui-empty-center{position:absolute;left:50%;top:54%;transform:translate(-50%,-50%);max-width:520px;
  padding:18px 22px;border:1px dashed var(--hair-2);border-radius:var(--r-3);background:rgba(10,12,18,.72);
  color:var(--t-2);font-size:var(--f-sm);line-height:1.7;text-align:center;z-index:6}
.hui-skel{position:relative;overflow:hidden;background:rgba(255,255,255,.05);border-radius:var(--r-1)}
.hui-skel::after{content:'';position:absolute;inset:0;transform:translateX(-100%);
  background:linear-gradient(90deg,transparent,rgba(255,255,255,.08),transparent);animation:hui-skel 1.2s infinite}
@keyframes hui-skel{to{transform:translateX(100%)}}
.hui-note-line{font-size:var(--f-xs);line-height:1.7;color:var(--t-3);padding:8px 10px;border-radius:var(--r-1);
  background:rgba(255,255,255,.03);border:1px solid var(--hair)}
.hui-err{color:var(--bad);font-size:var(--f-sm)}
.hui-ok{color:var(--ok);font-size:var(--f-sm)}
.hui-loading{display:inline-flex;gap:4px;align-items:center;color:var(--t-3);font-size:var(--f-xs)}
.hui-loading i{width:5px;height:5px;border-radius:50%;background:currentColor;animation:huiBlink 1.1s infinite}
.hui-loading i:nth-child(2){animation-delay:.16s}
.hui-loading i:nth-child(3){animation-delay:.32s}
@keyframes huiBlink{0%,100%{opacity:.25}50%{opacity:1}}
.pane-empty{margin-top:4px;padding:14px;border:1px dashed var(--hair-2);border-radius:var(--r-2);background:rgba(10,13,24,.5)}
.pane-empty .pe-title{font-size:var(--f-sm);font-weight:600;color:var(--t-2)}
.pane-empty .pe-hint{margin-top:4px;font-size:var(--f-xs);color:var(--t-3)}

/* ══ 4 · 容器与版面 ════════════════════════════════════════
   线只做一件事：粗线分版面、细线分栏；留白已经分开的地方不再补线。 */
.hui-card{border-radius:var(--r-3);padding:var(--sp-4);border:1px solid var(--hair);
  background:linear-gradient(142deg,var(--ink-2),var(--ink-1));
  box-shadow:inset 0 1px 0 rgba(255,255,255,.045),0 14px 32px -26px rgba(0,0,0,.9);
  display:flex;flex-direction:column;gap:var(--sp-2)}
.hui-card + .hui-card{margin-top:var(--sp-3)}
.hui-card.tight{padding:10px var(--sp-3)}
.hui-card.wide{width:100%}
.hui-card .hui-card,.hui-card.inner{background:transparent;border:0;border-top:1px solid var(--hair);
  border-radius:0;padding:var(--sp-3) 0 0;margin-top:var(--sp-3);box-shadow:none}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.card-right{display:flex;align-items:center;gap:6px;flex:0 0 auto}
.card-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-top:2px}
.card-count{font-size:var(--f-xs);color:var(--t-2)}
.card-acts,.card-parts{display:flex;gap:6px;flex-wrap:wrap}
.card-sep{height:1px;background:var(--hair);margin:2px 0}
.hui-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(268px,1fr));gap:var(--sp-3);align-items:stretch}
.hui-cards .hui-card{margin:0;min-width:0}
.hui-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(258px,1fr));gap:10px;padding:12px}
.grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:var(--sp-4);align-items:stretch}
.grid-2 .col{min-width:0;height:100%;display:flex;flex-direction:column;gap:var(--sp-3)}
.grid-2 .col > .hui-card:only-child{height:100%}
.hui-split{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:var(--sp-3);flex:1;min-height:0;padding:12px}

.hui-sec{display:flex;align-items:baseline;gap:7px;margin:var(--sp-5) 0 var(--sp-2);
  font-size:var(--f-xs);font-weight:600;letter-spacing:.08em;color:var(--t-3)}
.hui-sec:first-child{margin-top:0}
.hui-sec::before{content:'';width:2px;height:11px;border-radius:2px;background:var(--rose);transform:translateY(1px)}
.hui-sec .sec-hint{font-weight:400;letter-spacing:0;color:var(--t-4)}
.hui-sec .sp{margin-left:auto}
.hui-h{display:flex;align-items:center;gap:var(--sp-2)}
.hui-h b{font-size:var(--f-sm);font-weight:600;color:var(--t-1)}
.hui-h .sp{margin-left:auto}

.hui-kv{display:grid;grid-template-columns:76px 1fr;gap:4px 10px;font-size:var(--f-sm)}
.hui-kv > .k{color:var(--t-3);font-size:var(--f-xs)}
.hui-kv > .v{color:var(--t-1);min-width:0;word-break:break-word}
.hui-field{display:flex;align-items:flex-start;gap:10px;padding:7px 0}
.hui-field > .hui-field-k{width:96px;flex:0 0 96px;font-size:var(--f-xs);color:var(--t-3);padding-top:7px}
.hui-field > .hui-field-v{flex:1;min-width:0;font-size:var(--f-sm);display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap}
.hui-field-h{font-size:var(--f-xs);color:var(--t-4);flex:1 1 100%}
.kv-row{display:flex;gap:12px;align-items:baseline;padding:7px 0;border-bottom:1px dashed var(--hair)}
.kv-row:last-child{border-bottom:0}
.kv-k{flex:0 0 56px;font-size:var(--f-sm);color:var(--t-3)}
.kv-v{flex:1;min-width:0;font-size:var(--f-sm);word-break:break-all;font-family:ui-monospace,Menlo,Consolas,monospace}
.sum-row{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding:8px 0;border-bottom:1px solid var(--hair)}
.sum-row:last-of-type{border-bottom:0}
.sum-k{font-size:var(--f-sm);color:var(--t-3);flex:none}
.sum-v{font-size:var(--f-sm);color:var(--t-1);text-align:right;line-height:1.5}
.sum-list{display:flex;flex-direction:column}
.hui-card .sum-btn{width:auto}

.hui-top{display:flex;align-items:center;gap:12px;padding:12px 18px;flex-wrap:wrap;background:var(--ink-1);border-bottom:1px solid var(--hair)}
.top-right{margin-left:auto;display:flex;align-items:center;gap:var(--sp-2);flex:0 1 auto;flex-wrap:wrap;min-width:0}
.brand{display:flex;align-items:center;gap:7px}
.brand .brand-toggle{width:30px;height:30px;min-height:30px;padding:0;font-size:var(--f-md);color:var(--t-3);
  border-color:transparent;background:transparent}
.brand .brand-toggle:hover{color:var(--t-1);background:rgba(255,255,255,.07);border-color:var(--hair)}
.brand .brand-star{height:30px;min-height:30px;padding:0 12px;border-radius:var(--r-1);font-size:var(--f-sm);
  color:var(--t-2);border:1px solid var(--hair);background:var(--ink-3)}
.brand .brand-star:hover{background:#1c2230;border-color:var(--hair-2);color:var(--t-1)}
.hui-body{position:relative;display:flex;align-items:stretch;gap:12px;flex:1;min-height:0;padding:10px var(--sp-4) var(--sp-4)}
.hui-main{container-type:inline-size;flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;
  border:1px solid var(--hair);border-radius:var(--r-3);background:var(--ink-1);overflow:hidden}
.hui-pane,.hui-scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:var(--sp-4);
  display:flex;flex-direction:column;gap:var(--sp-3);overscroll-behavior:contain}
.hui-listhead{display:flex;gap:var(--sp-2);align-items:center;flex-wrap:wrap;padding:2px}
.hui-nav{flex:0 0 168px;display:flex;flex-direction:column;gap:2px;padding:10px 8px;
  border:1px solid var(--hair);border-radius:var(--r-3);background:var(--ink-1);overflow:auto}
.nav-item{display:flex;align-items:center;gap:var(--sp-2);padding:9px 10px;border-radius:var(--r-2);cursor:pointer;
  color:var(--t-3);font-size:var(--f-sm);transition:background .12s ease,color .12s ease}
.nav-item:hover{background:rgba(255,255,255,.055);color:var(--t-1)}
.nav-dot{width:24px;height:24px;display:grid;place-items:center;font-size:19px;line-height:1;opacity:.78;flex:none}
.nav-item.active,.nav-item.on{background:var(--rose-soft);color:var(--rose-2);font-weight:600}
.nav-item.active .nav-dot{opacity:1;box-shadow:0 0 8px currentColor}
.nav-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nav-foot{margin-top:auto;padding:10px 8px 2px;border-top:1px solid var(--hair)}
.nav-foot .nav-toggle{width:100%;justify-content:flex-start;color:var(--t-3)}
.nav-foot .nav-toggle:hover{color:var(--t-1);background:rgba(255,255,255,.06)}
.nav-hint{font-size:var(--f-xs);color:var(--t-4);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}
.hui-body.nav-collapsed .hui-nav{display:none}
.hui-body.nav-collapsed{gap:0}

.hui-rail{container-type:inline-size;display:flex;flex-direction:column;gap:var(--sp-3);min-height:0;position:relative;overflow:auto;
  border-left:1px solid var(--hair);padding:var(--sp-3) 2px var(--sp-3) var(--sp-3)}
.hui-rail-grip{position:absolute;left:-6px;top:0;bottom:0;width:12px;cursor:col-resize;z-index:3}
.hui-rail-grip:hover{background:linear-gradient(90deg,var(--rose-soft),transparent)}
.rail-head{display:flex;align-items:flex-start;gap:var(--sp-2);padding:2px 2px 8px}
.rail-head .rail-close{margin-left:auto}
.rail-title{font-size:var(--f-md);font-weight:600}
.rail-close{width:28px;height:28px;border-radius:var(--r-1);border:1px solid var(--hair);background:transparent;
  color:var(--t-3);font-size:var(--f-sm);line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.rail-close:hover{color:var(--t-1);background:rgba(255,255,255,.08)}
.rail-block{display:flex;flex-direction:column;gap:var(--sp-2);padding:var(--sp-3);border-radius:var(--r-2);
  border:1px solid var(--hair);background:rgba(255,255,255,.03)}
.rail-block .hui-btn{width:100%}
.rail-block.ops{flex-direction:row;flex-wrap:wrap;gap:6px}
.rail-block.ops .hui-btn{width:auto;flex:1 1 auto;min-width:88px;min-height:30px;padding:0 10px}
.rail-h{display:flex;align-items:center;gap:6px;font-size:var(--f-xs);letter-spacing:.08em;color:var(--t-3)}
.rail-h .rail-close{margin-left:auto}
.rail-claim{font-size:var(--f-sm);line-height:1.5;color:var(--t-1)}
.rail-ph{padding:14px;border-radius:var(--r-2);border:1px dashed var(--hair-2);color:var(--t-4);
  font-size:var(--f-sm);text-align:center;line-height:1.6}
.rail-region{display:flex;flex-direction:column;gap:4px}
.rail-region .rg-row{display:flex;align-items:center;gap:6px;font-size:var(--f-xs);color:var(--t-1);cursor:pointer;
  padding:4px 6px;border-radius:var(--r-1)}
.rail-region .rg-row:hover{background:rgba(255,255,255,.06)}
.rail-region .rg-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto}
.rail-region .rg-claim{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rail-region .rg-s{color:var(--t-3);font-size:var(--f-xs)}
.rail-soul{font-size:var(--f-sm);line-height:1.7;color:var(--t-2);white-space:pre-wrap;
  display:-webkit-box;-webkit-line-clamp:10;-webkit-box-orient:vertical;overflow:hidden}
.why-box{display:flex;flex-direction:column;gap:6px}
.why-line{font-size:var(--f-xs);line-height:1.6;color:var(--t-2)}
.why-line.dim{color:var(--t-3)}
.why-line.bad{color:var(--bad)}

.hui-modal-back{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;
  background:rgba(3,4,6,.66);backdrop-filter:blur(6px);opacity:0;transition:opacity .16s ease}
.hui-modal-back.show{opacity:1}
.hui-modal{width:min(440px,92vw);max-height:88vh;overflow:auto;padding:20px 20px 16px;border-radius:var(--r-3);
  border:1px solid var(--hair-2);background:linear-gradient(180deg,#14171f,#0b0d13);
  box-shadow:0 30px 80px -40px #000;display:flex;flex-direction:column;gap:var(--sp-2)}
.hui-modal-title{font-size:var(--f-md);font-weight:600;color:var(--t-1)}
.hui-modal-note{font-size:var(--f-sm);line-height:1.7;color:var(--t-3)}
.hui-modal .hui-field{display:flex;flex-direction:column;gap:6px;margin-top:var(--sp-3);padding:0}
.hui-modal .hui-field > .hui-field-k{width:auto;flex:none;padding:0;color:var(--t-2);font-size:var(--f-sm)}
.hui-modal-foot{display:flex;justify-content:flex-end;gap:var(--sp-2);margin-top:var(--sp-4)}
.hui-drawer{position:absolute;top:0;right:0;bottom:0;width:min(420px,86%);background:rgba(9,12,20,.96);
  border-left:1px solid var(--hair-2);display:flex;flex-direction:column;z-index:4;box-shadow:-24px 0 60px -30px #000}
.hui-drawer .dh{display:flex;align-items:center;gap:var(--sp-2);padding:12px 14px;border-bottom:1px solid var(--hair)}
.hui-drawer .dc{flex:1;overflow:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.hui-toast{position:absolute;left:50%;transform:translateX(-50%) translateY(10px);bottom:26px;z-index:var(--z-4);
  max-width:min(520px,86%);padding:9px 14px;border-radius:999px;border:1px solid var(--hair-2);
  background:rgba(16,19,27,.96);color:var(--t-1);font-size:var(--f-sm);opacity:0;pointer-events:none;
  transition:opacity .18s ease,transform .18s cubic-bezier(.22,1,.36,1)}
.hui-toast.show{opacity:1;transform:translateX(-50%) translateY(0)}

/* ══ 5 · 动效（三处：按下反馈 / 状态来路 / 首次出场）══════ */
@keyframes hui-reveal{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.hui-reveal{animation:hui-reveal .34s cubic-bezier(.22,1,.36,1) both;animation-delay:var(--hui-reveal-delay,0ms)}
@keyframes hui-pop{0%{transform:scale(.94)}60%{transform:scale(1.03)}100%{transform:scale(1)}}
.hui-pop{animation:hui-pop .26s cubic-bezier(.34,1.56,.64,1)}
@media (prefers-reduced-motion: reduce){
  .hui-shell *,.hui-modal,.hui-toast{animation-duration:.001ms !important;animation-iteration-count:1 !important;transition-duration:.001ms !important}
  .hui-reveal{opacity:1;transform:none}
}

/* ══ 6 · 星图（画布近黑，浮层实心，不跟节点叠字）════════ */
.hui-stage{container-type:inline-size;position:relative;flex:1;min-height:0;display:flex;border-radius:var(--r-3);overflow:hidden}
.hui-canvas-wrap{position:relative;flex:1;min-height:0;overflow:hidden;background:#040406}
.hui-canvas-wrap canvas{display:block;width:100%;height:100%;background:#040406}
.graph-box,.hui-graph{background:#040406}
.hui-scene-layer{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.hui-label{position:absolute;transform:translate(-50%,-100%);font-size:var(--f-xs);color:rgba(236,244,255,.92);
  white-space:nowrap;max-width:200px;overflow:hidden;text-overflow:ellipsis;padding:1px 6px;border-radius:6px;
  background:rgba(4,6,10,.62);text-shadow:0 1px 6px rgba(0,0,0,.95)}
.hui-label.dim{color:rgba(214,226,255,.45)}
.hui-label.faded{opacity:.06 !important}
.hui-label.att{color:#ffe6a8;font-weight:600}
.hui-label.hub{font-size:var(--f-sm);font-weight:600;padding:3px 10px;border-radius:999px;
  background:rgba(6,8,14,.8);border:1px solid var(--hair-2)}
.hui-label.hub.main{font-size:var(--f-md);padding:5px 14px;color:#fff;border-color:var(--rose-line);box-shadow:0 0 22px rgba(255,95,158,.3)}
.hui-shell.graph-shell,.hui-shell.graph-shell .hui-body,.hui-shell.graph-shell .hui-main,
.hui-shell.graph-shell .hui-top{background:var(--ink-0);background-image:none}
.hui-shell.graph-shell .hui-nav{background:var(--ink-1)}
.hui-body.graph-mode{padding:0;gap:0}
.hui-body.graph-mode .hui-nav{border-radius:0;border-right-color:var(--hair)}
.hui-main.graph-mode{border-radius:0;border:0;background:#040406}
.hui-scroll.graph-fill{padding:0;overflow:hidden}
.hui-sea-card{position:absolute;left:14px;top:12px;z-index:var(--z-2);min-width:196px;padding:10px 13px 9px;
  border-radius:var(--r-2);border:1px solid var(--hair-2);background:rgba(10,12,18,.92);box-shadow:0 10px 28px rgba(0,0,0,.4)}
.sea-title{font-size:var(--f-md);font-weight:600;color:var(--t-1)}
.sea-sub{margin-top:2px;font-size:var(--f-xs);color:var(--t-3)}
.sea-nums{display:flex;align-items:flex-end;gap:12px;margin-top:var(--sp-2)}
.sea-num{display:flex;flex-direction:column;align-items:center;gap:1px;line-height:1.15}
.sea-num b{font-size:var(--f-lg);font-weight:600;color:#fff}
.sea-num i{font-style:normal;font-size:var(--f-xs);color:var(--t-3)}
.sea-num + .sea-num{padding-left:12px;border-left:1px solid var(--hair)}
/* ui.stat 生成的格子同样要这道分隔线（统计卡改用工厂后类名变成 hui-stat-num） */
.sea-nums .hui-stat-num + .hui-stat-num{padding-left:12px;border-left:1px solid var(--hair)}
/* ui.stat 生成的格子同样要这道分隔线（统计卡改用工厂后类名变成 hui-stat-num） */
.sea-nums .hui-stat-num + .hui-stat-num{padding-left:12px;border-left:1px solid var(--hair)}
.sea-hint{position:absolute;right:16px;bottom:12px;z-index:var(--z-2);font-size:var(--f-xs);color:var(--t-4);
  letter-spacing:.02em;text-align:right;max-width:44%}
.hui-sea-tools{position:absolute;left:14px;bottom:58px;z-index:var(--z-2);display:flex;gap:6px}
.sea-tool{min-height:30px;padding:0 12px;border-radius:var(--r-1);font-size:var(--f-sm);cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--hair-2);
  background:rgba(10,12,18,.9);color:var(--t-2);transition:background .12s ease,color .12s ease,border-color .12s ease}
.sea-tool:hover{background:rgba(255,255,255,.09);border-color:var(--rose-line);color:#fff}
.sea-tool.on{background:var(--rose);border-color:transparent;color:var(--rose-ink);font-weight:600}
.sea-tool.sea-tool-primary{border-color:rgba(159,180,216,.4);color:var(--st-live)}
.sea-tool.sea-tool-primary:hover{background:rgba(159,180,216,.14);color:#cfe0f7}
.hui-legend{position:absolute;left:12px;bottom:12px;right:auto;max-width:52%;z-index:var(--z-2);display:flex;gap:10px;
  flex-wrap:wrap;padding:7px 11px;border-radius:var(--r-2);background:rgba(10,12,18,.9);border:1px solid var(--hair);
  font-size:var(--f-xs);color:var(--t-3)}
.hui-legend i{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:4px;vertical-align:middle}
.lg-title{color:var(--t-2)}
.lg-items-inline{display:inline-flex;align-items:center;gap:10px;flex-wrap:wrap}
.lg-item{cursor:help}
.lg-more{cursor:pointer;color:var(--rose-2);margin-left:2px}
.lg-more:hover{text-decoration:underline}
.hui-lg-regions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:4px;cursor:pointer;user-select:none}
.hui-lg-regions b{font-weight:600;color:var(--t-2);font-size:var(--f-xs)}
.hui-lg-regions .lg-sum{color:var(--t-3)}
.hui-tip{position:absolute;pointer-events:none;max-width:260px;padding:8px 10px;border-radius:var(--r-2);
  background:rgba(10,14,22,.96);border:1px solid var(--hair-2);font-size:var(--f-xs);line-height:1.6;
  box-shadow:0 16px 40px -14px rgba(0,0,0,.9);opacity:0;transition:opacity .12s;z-index:5}
.hui-tip.show{opacity:1}
.hui-tip .t{font-weight:600;margin-bottom:3px}
.hui-tip .m{color:var(--t-3)}
.hui-gsearch{position:absolute;right:14px;top:12px;z-index:var(--z-2);width:min(300px,46vw)}
.hui-gsearch-input{width:100%;padding:8px 11px;border-radius:var(--r-2);border:1px solid var(--hair-2);
  background:rgba(10,12,18,.92);color:var(--t-1);font-size:var(--f-sm);outline:none}
.hui-gsearch-input:focus{border-color:var(--rose-line);box-shadow:0 0 0 3px rgba(255,95,158,.1)}
.hui-gsearch-list{margin-top:6px;border-radius:var(--r-2);overflow:hidden;border:1px solid var(--hair-2);background:rgba(10,12,18,.96)}
.hui-gsearch-list:empty{display:none}
.hui-gsearch-item{padding:7px 11px;font-size:var(--f-sm);color:var(--t-2);cursor:pointer;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hui-gsearch-item:hover,.hui-gsearch-item.active{background:var(--rose-soft);color:#fff}
.hui-search{display:flex;align-items:center;gap:var(--sp-2);height:32px;padding:0 10px;border-radius:var(--r-2);
  border:1px solid var(--hair);background:var(--ink-1)}
.hui-search input{flex:1;min-width:0;background:transparent;border:0;outline:none;color:var(--t-1);font-size:var(--f-sm)}
.hui-wl{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:7px;font-size:var(--f-xs);
  color:var(--st-live);background:rgba(159,180,216,.1);border:1px solid rgba(159,180,216,.22);cursor:pointer;margin:0 4px 4px 0}
.hui-wl:hover{background:rgba(159,180,216,.22)}

/* ══ 7 · 各页结构（只补不重写）══════════════════════════ */
.mem-table{--mem-cols:minmax(0,1fr) 92px 150px 46px 84px;display:flex;flex-direction:column}
.mem-head,.mem-row{display:grid;grid-template-columns:var(--mem-cols);align-items:center;gap:10px;padding:0 4px}
.mem-head{position:sticky;top:0;z-index:var(--z-1);background:linear-gradient(180deg,rgba(10,12,18,.98),rgba(10,12,18,.9));
  color:var(--t-3);font-size:var(--f-xs);letter-spacing:.05em;height:32px;border-bottom:1px solid var(--hair)}
.mem-row{min-height:44px;border-radius:var(--r-2);position:relative;cursor:pointer;transition:background .12s ease}
.mem-row:hover{background:rgba(255,255,255,.045)}
.mem-row:hover::before{content:'';position:absolute;left:0;top:9px;bottom:9px;width:2px;border-radius:2px;background:var(--rose)}
.mem-row.sel{background:var(--rose-soft);box-shadow:inset 2px 0 0 var(--rose)}
.mem-cell{min-width:0;font-size:var(--f-sm)}
.mem-cell.c-claim{display:flex;align-items:center;gap:6px;min-width:0}
.mem-claim{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.45;
  word-break:break-word;color:var(--t-1)}
.mem-cell.c-st{display:flex;align-items:center;gap:6px;justify-self:start;overflow:hidden}
.mem-cell.c-s{display:flex;align-items:center;justify-content:flex-end;gap:8px;width:100%}
.mem-cell.c-s .hui-bar{width:96px;flex:none}
.mem-cell.c-emo,.mem-cell.c-time{justify-self:end;text-align:right;color:var(--t-3)}
.mem-num{font-size:var(--f-xs);color:var(--t-2)}
.mem-filter-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:var(--sp-2)}
.mem-filter-row .hui-chip{cursor:pointer}

.hui-note{border-radius:var(--r-3);padding:var(--sp-3);border:1px solid var(--hair);cursor:pointer;
  background:linear-gradient(180deg,rgba(255,255,255,.05),rgba(255,255,255,.015));
  display:flex;flex-direction:column;gap:7px;transition:border-color .16s ease,transform .16s ease}
.hui-note:hover{border-color:var(--rose-line);transform:translateY(-1px)}
.hui-note.s-fixed{border-left:2px solid var(--rose)}
.hui-note.s-conflict{border-left:2px solid var(--st-conflict)}
.hui-note.s-deep{opacity:.7;border-left:2px solid var(--st-deep)}
.hui-note .t{font-size:var(--f-md);font-weight:600;line-height:1.5}
.hui-note .b{font-size:var(--f-sm);color:var(--t-2);line-height:1.75;white-space:pre-wrap;word-break:break-word}
.hui-note .foot{display:flex;align-items:center;gap:8px;font-size:var(--f-xs);color:var(--t-3)}
.note-top{display:flex;gap:6px;align-items:flex-start}
.note-claim{font-size:var(--f-md);font-weight:600;line-height:1.45;flex:1;min-width:0}
.note-body{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:var(--f-sm);
  color:var(--t-3);line-height:1.65}
.note-foot{display:flex;align-items:center;gap:7px}
.note-foot .hui-bar{flex:1;margin:0;height:3px}
.note-s{font-size:var(--f-xs);color:var(--t-2)}
.hui-note-lg{border-radius:var(--r-3);padding:15px 16px;border:1px solid var(--hair);
  background:linear-gradient(180deg,rgba(255,255,255,.05),rgba(255,255,255,.015))}
.note-body-lg{font-size:var(--f-sm);line-height:1.8;color:var(--t-2);white-space:pre-wrap}
.hui-links2{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:var(--sp-3)}
.hui-linkcols{display:flex;flex-direction:column;gap:10px;overflow:auto}
.linkgroup{border-radius:var(--r-2);border:1px solid var(--hair);padding:10px 11px;background:rgba(255,255,255,.025)}
.linkgroup-h{font-size:var(--f-xs);letter-spacing:.07em;color:var(--t-3);margin-bottom:7px}
.linkgroup-empty{font-size:var(--f-sm);color:var(--t-4);padding:4px 2px}
.linkrow{display:flex;gap:var(--sp-2);align-items:center;padding:5px 2px;cursor:pointer;border-radius:var(--r-1)}
.linkrow:hover{background:rgba(255,255,255,.05)}
.lr-claim{flex:1;min-width:0;font-size:var(--f-sm);color:var(--t-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lr-w{font-size:var(--f-xs);color:var(--t-3)}
.attrow,.flowrow{display:flex;align-items:center;gap:var(--sp-2);padding:6px 4px;border-radius:var(--r-1);cursor:pointer}
.attrow:hover,.flowrow:hover{background:rgba(255,255,255,.05)}
.att-dot{width:7px;height:7px;border-radius:50%;flex:0 0 7px;box-shadow:0 0 10px currentColor}
.att-claim,.flow-claim{flex:1;min-width:0;font-size:var(--f-sm);color:var(--t-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.att-kind,.flow-idx{font-size:var(--f-xs);color:var(--t-3);flex:0 0 auto}
.flow-idx{width:16px;height:16px;border-radius:50%;background:var(--rose-soft);color:var(--rose-2);
  display:flex;align-items:center;justify-content:center}

.conflict-list{display:flex;flex-direction:column;gap:var(--sp-3)}
.conflict-card{border:1px solid var(--hair);border-radius:var(--r-3);padding:var(--sp-3);background:rgba(255,255,255,.025)}
.conflict-head{display:flex;align-items:center;gap:var(--sp-2);margin-bottom:var(--sp-2)}
.conflict-sim{font-size:var(--f-xs);color:var(--t-3)}
.conflict-side{padding:var(--sp-2) 10px;border-radius:var(--r-2);border:1px solid transparent;cursor:pointer}
.conflict-side:hover{background:rgba(255,255,255,.05);border-color:var(--hair)}
.conflict-claim{font-size:var(--f-sm);color:var(--t-1);line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;
  -webkit-box-orient:vertical;overflow:hidden}
.conflict-sub{margin-top:2px;font-size:var(--f-xs);color:var(--t-3)}
.conflict-vs{font-size:var(--f-xs);letter-spacing:.1em;color:var(--st-conflict);padding:4px 0;text-align:center}
.conflict-acts{display:flex;gap:6px;margin-top:var(--sp-2)}
.conflict-side.static{cursor:default;border-style:dashed}
.conflict-side.static:hover{background:rgba(255,255,255,.02);border-color:var(--hair)}
.conflict-list .hui-sec{margin-top:var(--sp-4)}

.space-hero{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:2px 2px 12px}
.space-hero-t{font-size:var(--f-md);font-weight:600;color:var(--t-1)}
.space-hero-s{font-size:var(--f-sm);color:var(--t-3);margin-top:2px}
.space-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:var(--sp-3)}
.space-tile{padding:14px;border-radius:var(--r-3);border:1px solid var(--hair);display:flex;flex-direction:column;gap:var(--sp-2);
  background:linear-gradient(180deg,rgba(255,255,255,.045),rgba(255,255,255,.015))}
.space-tile.on{border-color:var(--rose-line);box-shadow:inset 0 0 0 1px var(--rose-soft)}
.space-tile-top{display:flex;align-items:center;gap:var(--sp-2)}
.space-tile-name{font-size:var(--f-md);font-weight:600;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.space-tile-desc{font-size:var(--f-sm);color:var(--t-3);line-height:1.6}
.space-tile-meta{display:grid;grid-template-columns:repeat(3,1fr);gap:6px 10px}
.space-kv{display:flex;flex-direction:column;gap:1px;min-width:0}
.space-kv .k{font-size:var(--f-xs);color:var(--t-4);letter-spacing:.04em}
.space-kv .v{font-size:var(--f-sm);color:var(--t-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.space-tile-acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:6px}
.space-tip{margin-top:var(--sp-3)}
.space-rows{display:flex;flex-direction:column;gap:var(--sp-2)}
.space-row{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:var(--r-2);
  border:1px solid var(--hair);background:rgba(255,255,255,.02)}
.space-row.on{border-color:var(--rose-line);background:var(--rose-soft)}
.space-dot{width:8px;height:8px;border-radius:50%;flex:none}
.space-main{flex:1;min-width:0}
.space-name{font-size:var(--f-md);color:var(--t-1)}
.space-sub{margin-top:2px;font-size:var(--f-xs);color:var(--t-3)}
.space-desc{margin-top:3px;font-size:var(--f-sm);color:var(--t-2)}
.space-acts{display:flex;align-items:center;gap:6px;flex:none}
.space-new{display:flex;flex-direction:column;gap:var(--sp-2);max-height:min(62vh,560px);overflow:auto;padding-right:2px}
.sn-label{font-size:var(--f-sm);color:var(--t-2);margin-top:6px}
.sn-imp{display:flex;align-items:center;gap:var(--sp-2);padding:8px 10px;border-radius:var(--r-2);
  border:1px solid var(--hair);background:rgba(255,255,255,.03);cursor:pointer}
.sn-imp-t{font-size:var(--f-sm);color:var(--t-1)}
.sn-list{display:flex;flex-direction:column;gap:6px}
.sn-row{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:var(--r-2);
  border:1px solid transparent;background:rgba(255,255,255,.02);cursor:pointer}
.sn-row:hover{background:rgba(255,255,255,.05)}
.sn-row.on{border-color:var(--rose-line);background:var(--rose-soft)}
.sn-row-main{display:flex;flex-direction:column;gap:2px;min-width:0}
.sn-row-t{font-size:var(--f-sm);color:var(--t-1);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sn-row-sub{font-size:var(--f-xs);color:var(--t-3)}
.sn-pick{display:flex;align-items:center;gap:6px;margin:2px 0 6px}
.sn-pick-label{font-size:var(--f-sm);color:var(--t-3)}
.sn-pick-btn{background:transparent;border:1px solid var(--hair);color:var(--t-3);font-size:var(--f-sm);
  padding:3px 9px;border-radius:var(--r-1);cursor:pointer}
.sn-pick-btn.on{background:var(--rose);border-color:transparent;color:var(--rose-ink);font-weight:600}

.docs-wrap{display:flex;flex-direction:column;gap:14px}
.docs-2col{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr);gap:14px;align-items:start}
.docs-col{display:flex;flex-direction:column;gap:var(--sp-3);min-width:0}
.docs-empty{padding:18px;border:1px dashed var(--hair-2);border-radius:var(--r-3);color:var(--t-3);font-size:var(--f-sm);text-align:center}
.doc-row{display:flex;gap:10px;align-items:flex-start;padding:9px 10px;border-radius:var(--r-2);border:1px solid transparent}
.doc-row:hover{background:rgba(255,255,255,.045);border-color:var(--hair)}
.doc-main{flex:1;min-width:0;cursor:pointer}
.doc-main:hover .doc-title{color:var(--rose-2)}
.doc-title{font-size:var(--f-sm);color:var(--t-1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.doc-title .tag{margin-left:8px;padding:1px 7px;border-radius:999px;font-size:var(--f-xs);border:1px solid var(--hair-2);color:var(--t-3)}
.doc-title .tag.warn{border-color:rgba(240,180,106,.5);color:var(--warn);background:rgba(240,180,106,.1)}
.doc-list{display:flex;flex-direction:column;gap:2px}
.doc-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.doc-tag{font-size:var(--f-xs);color:var(--t-3)}
.doc-del{min-width:56px;height:30px;padding:0 12px;font-size:var(--f-sm);border-color:rgba(255,95,158,.28);color:var(--rose-2)}
.doc-del:hover{border-color:var(--rose-line);color:#fff;background:var(--rose-soft)}
.auto-list{display:flex;flex-direction:column;gap:6px;margin:8px 0 4px}
.auto-row{display:flex;align-items:center;gap:var(--sp-2);font-size:var(--f-sm);color:var(--t-2)}
.auto-name{min-width:76px}
.auto-hint{color:var(--t-3);font-size:var(--f-xs)}

.dream-out{display:flex;flex-direction:column;gap:7px;min-height:40px}
.dream-stats{display:flex;gap:7px;flex-wrap:wrap}
.dream-list{display:flex;flex-direction:column;gap:6px}
.dream-row{display:flex;gap:10px;align-items:center;padding:6px 8px;border-radius:var(--r-1);background:rgba(255,255,255,.035)}
.dr-t{flex:1;min-width:0;font-size:var(--f-sm);color:var(--t-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dr-d{font-size:var(--f-xs);color:var(--t-3);flex:0 0 auto}
.check-btn{align-self:flex-end;min-height:30px;padding:0 12px;background:transparent;border-color:var(--hair);color:var(--t-3)}
.log-title{font-size:var(--f-xs);letter-spacing:.06em;color:var(--t-3);margin:12px 0 6px}
.log-box{border:1px solid var(--hair);border-radius:var(--r-2);background:#06070b;padding:10px 12px;
  max-height:300px;overflow:auto;font-size:var(--f-xs);line-height:1.7;color:var(--t-2)}
.log-line{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.log-line.t-start{color:#8fd3ff}
.log-line.t-step{color:var(--t-2)}
.log-line.t-ok{color:var(--ok)}
.log-line.t-warn{color:var(--warn)}
.log-line.t-err{color:var(--bad)}
.log-tools{display:flex;gap:var(--sp-2);align-items:center;margin-top:8px}
.his-list{display:flex;flex-direction:column;gap:2px}
.his-row{display:flex;align-items:center;gap:var(--sp-2);padding:6px 8px;border-radius:var(--r-1)}
.his-row:hover{background:rgba(255,255,255,.04)}
.his-t{flex:1;min-width:0;font-size:var(--f-sm);color:var(--t-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.his-why{font-size:var(--f-xs);color:var(--t-3)}
.his-op{flex:0 0 auto}
.run-row{display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap}

.prow{display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid var(--hair)}
.prow:last-child{border-bottom:0}
.pinfo{flex:1;min-width:0}
.pname{font-size:var(--f-sm);font-weight:600;color:var(--t-1)}
.pform{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:var(--sp-2);align-items:center}
.pform .span2{grid-column:1/-1}
.pform .chips{grid-column:1/-1;display:flex;gap:6px;flex-wrap:wrap}
.hui-card.pane-fields{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(0,1fr);gap:var(--sp-2);align-content:start}
.hui-card.pane-fields > .card-title,.hui-card.pane-fields > .card-hint,.hui-card.pane-fields > .card-foot{grid-column:1/-1}

.db-pop{position:fixed;z-index:9999;min-width:280px;max-width:440px;padding:8px;border-radius:var(--r-2);
  background:rgba(16,19,27,.97);border:1px solid var(--hair-2);box-shadow:0 18px 44px rgba(0,0,0,.55)}
.db-pop-h{font-size:var(--f-xs);color:var(--t-3);padding:4px 8px 8px}
.db-pop-row{padding:8px 10px;border-radius:var(--r-1);cursor:pointer}
.db-pop-row:hover{background:rgba(255,255,255,.07)}
.db-pop-row.on{background:var(--rose-soft)}
.db-pop-t{font-size:var(--f-sm);color:var(--t-1);word-break:break-all}
.db-pop-s{font-size:var(--f-xs);color:var(--t-3);margin-top:2px}
.hui-btn.hui-db-chip{width:auto;min-width:0;max-width:42vw;flex:0 0 auto;overflow:hidden;text-overflow:ellipsis;
  white-space:nowrap;font-size:var(--f-xs);padding:0 10px;justify-content:flex-start}

/* 外壳与入口（宿主槽位 / 悬浮兜底 / 全屏面板） */
.hui-panel-host{display:flex;flex-direction:column;height:100%;min-height:0}
.hui-standalone{display:flex;flex-direction:column;height:100vh;min-height:0}
.hui-overlay{position:fixed;inset:0;z-index:9998;display:flex;align-items:center;justify-content:center;
  padding:26px;background:rgba(6,8,14,.66);backdrop-filter:blur(10px)}
.hui-overlay-panel{position:relative;width:min(1320px,96vw);height:min(880px,92vh);border-radius:var(--r-3);
  overflow:hidden;border:1px solid var(--hair-2);box-shadow:0 30px 90px rgba(0,0,0,.55);
  display:flex;flex-direction:column}
.hui-overlay-panel .hui-top{padding-right:150px}
.hui-overlay-close{position:absolute;top:12px;right:14px;z-index:6;cursor:pointer;display:inline-flex;
  align-items:center;gap:6px;height:30px;padding:0 15px;border-radius:999px;font-size:var(--f-sm);
  border:1px solid var(--hair-2);background:rgba(16,19,27,.9);color:var(--t-1);transition:background .16s ease,color .16s ease}
.hui-overlay-close:hover{background:var(--rose);color:var(--rose-ink);border-color:transparent}
.hui-launch{position:fixed;right:18px;bottom:18px;z-index:9997;width:44px;height:44px;border-radius:50%;
  display:flex;align-items:center;justify-content:center;border:1px solid var(--hair-2);
  background:rgba(16,19,27,.92);color:var(--rose-2);cursor:pointer;box-shadow:0 12px 30px -12px rgba(0,0,0,.8)}
.hui-launch:hover{border-color:var(--rose-line);color:#ffc4dd}
.hui-launch-glyph{font-size:var(--f-md);font-weight:700}
.hui-side-glyph,.hui-side-ring{display:inline-flex;align-items:center;justify-content:center}
.hui-side-ring{width:14px;height:14px;border-radius:50%;border:2px solid var(--rose);box-shadow:0 0 10px rgba(255,95,158,.5)}
.hui-side-entry{display:flex;align-items:center;gap:9px;padding:9px 10px;border-radius:var(--r-2);cursor:pointer;color:var(--t-2)}
.hui-side-entry:hover{background:rgba(255,255,255,.06);color:#fff}
.hui-side-dot{width:8px;height:8px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#ffd0e6,var(--rose) 65%);
  box-shadow:0 0 14px rgba(255,95,158,.5)}
.hui-panel{display:flex;flex-direction:column;height:100%;min-height:0}
.panel-fit{height:100%;min-height:0}
.panel-error{padding:var(--sp-4)}
.hui-error-box{padding:var(--sp-4);border:1px solid rgba(255,143,154,.3);border-radius:var(--r-3);background:rgba(255,143,154,.06)}
.hui-error-title{font-size:var(--f-md);font-weight:600;color:var(--bad)}
.hui-error-body{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:var(--f-xs);white-space:pre-wrap;
  word-break:break-all;color:var(--t-2);margin-top:var(--sp-2)}
.top-star{margin-left:10px;flex:0 0 auto;color:var(--rose-2);border-color:rgba(255,143,190,.3)}
.top-star:hover{background:rgba(255,95,158,.14);border-color:var(--rose-line);color:#ffc4dd}
.hui-tab{min-height:28px;padding:0 12px;border-radius:var(--r-1);border:1px solid transparent;background:transparent;
  color:var(--t-3);font-size:var(--f-sm);cursor:pointer;transition:background .12s ease,color .12s ease}
.hui-tab:hover{background:rgba(255,255,255,.06);color:var(--t-1)}
.hui-tab.on,.hui-tab.active{background:var(--rose-soft);border-color:var(--rose-line);color:var(--rose-2);font-weight:600}
.hui-tabs{display:flex;gap:2px;padding:0;flex:0 1 auto;overflow:hidden}
.hui-item{display:flex;align-items:center;gap:var(--sp-2);padding:7px 9px;border-radius:var(--r-1);cursor:pointer;
  border:1px solid transparent;transition:background .12s ease,border-color .12s ease}
.hui-item:hover{background:rgba(255,255,255,.06);border-color:var(--hair)}
.hui-item.on{background:var(--rose-soft);border-color:var(--rose-line)}
.hui-item .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--f-sm)}
.hui-item .n{font-size:var(--f-xs);color:var(--t-3)}
.hui-label.faded{opacity:.06 !important}
.hui-choice{margin-left:auto;display:flex;align-items:center;gap:8px}
.hui-brand{display:flex;align-items:baseline;gap:8px}
.hui-brand b{font-size:18px;font-weight:600;letter-spacing:.04em;color:var(--rose-2)}
.hui-brand span{font-size:var(--f-xs);color:var(--t-4);letter-spacing:.14em;text-transform:uppercase}

/* 人格四区块：轴表面板 / 一致性视图 / 版本列表 / 待复核清单 */
.persona-zone{display:flex;flex-direction:column;gap:12px;margin-top:10px}
.persona-axes .hui-row-item{gap:10px;align-items:center}
.persona-axes .axis-name{font-size:var(--f-sm);color:var(--t-1);min-width:96px}
.persona-axes .axis-sum{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--f-xs);color:var(--t-3)}
.persona-consist .grid-4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.persona-consist .col{display:flex;flex-direction:column;gap:6px;min-width:0;padding:10px;border:1px solid var(--hair);border-radius:var(--r-2);background:var(--bg-inset)}
.persona-consist .hui-note-line{border-left:2px solid var(--hair);cursor:default}
.persona-versions .hui-card.inner,.persona-review .hui-card.inner{margin:0}
.persona-versions .axis-sum,.persona-versions .axis-name{font-size:var(--f-xs)}

/* 宿主动作栏里的「写入资料」：在本壳之外，靠 --ok 表达完成态 */
.hui-doc-save.is-done{color:var(--ok);border-color:rgba(121,224,176,.4)}

/* 工作台标识、连接状态、不同容器宽度的结构适配 */
.hui-brandmark{display:flex;align-items:center;gap:9px;white-space:nowrap}
.hui-brandmark b{display:grid;place-items:center;width:36px;height:36px;background:linear-gradient(135deg,#eab4e4,#f6a9cc);color:#391b37;border-radius:12px;font-size:23px;font-weight:700;box-shadow:0 4px 14px #060a1160}
.hui-brandmark span{color:var(--t-2);font-size:12px;font-weight:650;letter-spacing:.05em}
.hui-syncbar{display:flex;align-items:center;gap:8px;padding:4px 18px;font-size:12px;color:var(--t-3);background:var(--ink-1);min-height:28px}
.hui-syncbar span{min-width:0;overflow-wrap:anywhere}
.sync-dot{width:7px;height:7px;border-radius:50%;background:var(--ok);flex:none}
.hui-syncbar.has-error{background:#381e2c;color:#ffd4d6}
.hui-syncbar.has-error .sync-dot{background:var(--bad)}
.hui-syncbar .hui-btn{margin-left:auto;flex:none}
.nav-caption{font-size:10px;font-weight:650;letter-spacing:.08em;padding:6px 8px 10px;color:var(--t-4);white-space:nowrap}
.hui-btn:focus-visible,.hui-modal button:focus-visible,.hui-modal input:focus-visible,.hui-modal select:focus-visible{outline:2px solid var(--rose);outline-offset:2px}
.hui-nav .nav-item.active{box-shadow:inset 3px 0 0 var(--rose)}
.hui-card,.rail-block,.hui-note{overflow-wrap:anywhere;min-width:0}
.hui-toast{z-index:101;white-space:normal;overflow-wrap:anywhere}
.hui-gsearch-list{max-height:40vh;overflow-y:auto}
.mem-row:focus-visible{outline:2px solid var(--rose);outline-offset:-2px}
.hui-overlay-panel .hui-top{padding-right:140px}
@container (max-width: 960px){
  .hui-body>.hui-nav{flex-basis:56px;padding:8px 4px}
  .hui-body>.hui-nav .nav-label,.hui-body>.hui-nav .nav-caption{display:none}
  .hui-body>.hui-nav .nav-item{justify-content:center;padding:10px 4px}
  .hui-body>.hui-rail{position:absolute;right:12px;top:8px;bottom:8px;max-width:min(380px,85%);z-index:45;border:1px solid var(--hair-2);border-radius:16px;padding:12px;background:var(--ink-1);box-shadow:-16px 0 42px #05060b9e}
  .hui-body>.hui-rail .hui-rail-grip{display:none}
  .hui-brandmark span{display:none}
}
@container (max-width: 600px){
  .hui-top{padding:8px;gap:6px;align-items:center}
  .hui-top .top-right{margin:0;width:100%;gap:4px}
  .hui-top .top-right .hui-select{max-width:45%;flex:1;min-width:0}
  .hui-top .hui-db-chip{max-width:35%;min-width:0}
  .hui-top .hui-btn.icon{width:34px;height:34px}
  .hui-body{padding:4px;gap:5px;flex-direction:column}
  .hui-body>.hui-nav{flex:0 0 auto;flex-direction:row;overflow-x:auto;padding:4px;gap:3px;max-height:55px}
  .hui-body>.hui-nav .nav-label{display:inline;font-size:12px}
  .hui-body>.hui-nav .nav-item{padding:3px 8px;flex:none}
  .hui-body>.hui-nav .nav-dot{width:19px}
  .hui-body>.hui-rail{right:4px;top:60px;bottom:4px;max-width:calc(100% - 8px)}
  .hui-pane,.hui-scroll{padding:10px}
  .hui-cards,.hui-grid,.grid-2,.space-grid,.docs-2col,.hui-links2,.hui-split,.pform,.hui-card.pane-fields{grid-template-columns:minmax(0,1fr)}
  .persona-consist .grid-4{grid-template-columns:repeat(2,minmax(0,1fr))}
  .hui-field{flex-direction:column;gap:4px}
  .hui-field>.hui-field-k{width:auto;flex:none;padding:0}
  .hui-field>.hui-field-v{width:100%}
  .mem-table{--mem-cols:minmax(0,1fr) 68px 52px}
  .mem-cell.c-emo,.mem-cell.c-time,.mem-cell.c-s .hui-bar{display:none}
  .mem-head,.mem-row{gap:7px;min-height:44px}
  .hui-stage .hui-sea-card{top:8px;left:8px;min-width:0;padding:7px 10px}
  .hui-stage .sea-sub{display:none}
  .hui-stage .hui-gsearch{top:96px;left:8px;right:8px;width:auto}
  .hui-stage .hui-sea-tools{left:8px;right:8px;bottom:72px;flex-wrap:wrap;gap:4px}
  .hui-stage .hui-legend{left:8px;right:8px;bottom:8px;max-width:none;gap:4px}
  .hui-stage .sea-hint{display:none}
  .hui-stage .hui-empty-center{width:calc(100% - 24px)}
}
@media (max-width:620px){
  .hui-overlay{padding:0}
  .hui-overlay-panel{width:100vw;height:100dvh;border-radius:0;}
  .hui-overlay-panel .hui-top{padding-right:110px}
  .hui-overlay-close{font-size:12px;right:8px;padding:0 8px}
  .db-pop{min-width:0;width:min(350px,calc(100vw - 16px));max-height:70dvh;overflow:auto}
}
`;

function installStyle(doc = document) {
  if (!doc || !doc.head) return;
  const id = 'hui-memory-style';
  const prev = doc.getElementById(id);
  if (prev) prev.remove();
  const el = doc.createElement('style');
  el.id = id;
  el.dataset.plugin = 'dsh-hui-memory';
  el.textContent = CSS;
  doc.head.appendChild(el);
}
