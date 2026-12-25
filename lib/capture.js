/**
 * 原文落盘（A）—— 对话发生时就落，不经过模型。
 *
 * 三条铁律里这条最容易走偏：
 *  - 挂尾巴，不挂钟：所有写入都挂在一次正常运行的尾巴上（turn/end、pre-step、启动补齐），
 *    不许 setInterval。定时器 = 趁没人看着动手。
 *  - 记原话，不记摘要：正文进 documents（origin='capture-pending'，已封存待提炼），工具输出另存 blobs 只留引用。
 *  - 块块有上限：单条正文 maxTextChars 截断，超了留头尾。
 *
 * 去重按 (sid, seq)：每会话一张水位，重启/重投不会重复落。
 */

const NOISE_PREFIXES = [
  'Current runtime context.',
  'Current DSH file policy',
  'Approval prompts are disabled',
  'Time sampled while preparing',
  'Time sampled while preparing turn',
  'The approval policy changed',
  '===== 洄 ·'
];

const NOISE_PATTERNS = [/^<system-reminder>/i, /^<project_instructions>/i, /^<runtime-memory-file>/i];

export function ensureCaptureSchema(db) {
  const d = db && typeof db.exec === 'function' ? db : db && db.db;
  if (!d) throw new Error('ensureCaptureSchema: no db');
  d.exec(`
CREATE TABLE IF NOT EXISTS capture_state (
  sid       TEXT PRIMARY KEY,
  last_seq  INTEGER NOT NULL DEFAULT 0,
  last_at   INTEGER NOT NULL DEFAULT 0,
  sealed_at INTEGER
);
-- deprecated（O14）：capture_blobs 保留不删（老库迁移不能报错），但没有写入点。
-- capture.blobDedupe 与 capture.extractBatch 同样标 deprecated：现无批量抽取 / blob 去重需求。
CREATE TABLE IF NOT EXISTS capture_blobs (
  hash  TEXT PRIMARY KEY,
  bytes BLOB NOT NULL,
  len   INTEGER NOT NULL,
  kind  TEXT,
  refs  INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS capture_turns (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  sid       TEXT NOT NULL,
  day       TEXT NOT NULL,
  seq       INTEGER NOT NULL,
  text      TEXT NOT NULL,
  at        INTEGER NOT NULL,
  sealed_at INTEGER,
  -- O15：截断可见 —— 记下「这轮被截了没」和「原文多长」
  truncated     INTEGER NOT NULL DEFAULT 0,
  original_length INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_capture_turns_day ON capture_turns(sid, day, sealed_at);
CREATE TABLE IF NOT EXISTS segments (
  id        TEXT PRIMARY KEY,
  sid       TEXT NOT NULL,
  space_id  TEXT NOT NULL DEFAULT 'default',
  title     TEXT,
  day       TEXT,
  turns     INTEGER NOT NULL DEFAULT 0,
  start_seq INTEGER NOT NULL DEFAULT 0,
  end_seq   INTEGER NOT NULL DEFAULT 0,
  state     TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL,
  sealed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_seg_sid ON segments(sid, state);
`);
  // documents.origin：区分 capture / import
  try {
    const cols = d.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
    if (!cols.includes('origin')) d.exec("ALTER TABLE documents ADD COLUMN origin TEXT DEFAULT 'import'");
    if (!cols.includes('sid')) d.exec('ALTER TABLE documents ADD COLUMN sid TEXT');
    if (!cols.includes('seq')) d.exec('ALTER TABLE documents ADD COLUMN seq INTEGER');
    if (!cols.includes('archived')) d.exec('ALTER TABLE documents ADD COLUMN archived INTEGER DEFAULT 0');
  } catch {
    /* documents 表还没建时由 documents.ensureDocSchema 负责 */
  }
  // v3 §2 双时间：capture_turns 补列（幂等；缺失标 NULL）
  try {
    const tcols = d.prepare('PRAGMA table_info(capture_turns)').all().map((c) => c.name);
    if (!tcols.includes('occurred_at')) d.exec('ALTER TABLE capture_turns ADD COLUMN occurred_at INTEGER');
    if (!tcols.includes('replied_at')) d.exec('ALTER TABLE capture_turns ADD COLUMN replied_at INTEGER');
    // O15：截断标记与原始长度落库（老库补列）
    if (!tcols.includes('truncated')) d.exec('ALTER TABLE capture_turns ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0');
    if (!tcols.includes('original_length')) d.exec('ALTER TABLE capture_turns ADD COLUMN original_length INTEGER NOT NULL DEFAULT 0');
  } catch {
    /* capture_turns 表还没建时由 DDL 负责 */
  }
}

export function isNoise(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (NOISE_PREFIXES.some((p) => t.startsWith(p))) return true;
  if (NOISE_PATTERNS.some((re) => re.test(t))) return true;
  return false;
}

/**
 * 单条正文截断（O15）：头 60% + 尾 20% + 中段摘要 + 省略标记，并记原始长度。
 * 头尾保原话，中段给一段摘要让人知道「中间大概是什么」，不直接丢掉。
 */
export function clampText(text, maxChars = 6000) {
  const t = String(text || '');
  const originalLength = t.length;
  if (t.length <= maxChars) return { text: t, truncated: false, originalLength };
  const headChars = Math.floor(maxChars * 0.6);
  const tailChars = Math.floor(maxChars * 0.2);
  const sumChars = Math.max(0, Math.min(120, maxChars - headChars - tailChars - 60));
  const head = t.slice(0, headChars);
  const tail = tailChars > 0 ? t.slice(-tailChars) : '';
  const mid = sumChars > 0 ? t.slice(headChars, headChars + sumChars) : '';
  const cut = Math.max(0, t.length - headChars - tailChars - sumChars);
  const parts = [head];
  if (mid) parts.push(`\n……（中段摘要：${mid}${cut > 0 ? '…' : ''}）`);
  parts.push(`\n……（原文共 ${originalLength} 字，此处省略 ${cut} 字）……`);
  if (tail) parts.push(tail);
  return { text: parts.join(''), truncated: true, originalLength, cut };
}

function dayOf(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class Capture {
  /**
   * @param {object} opts
   * @param {{prepare:Function, exec?:Function, db?:object}} opts.store
   * @param {object} opts.docs  Documents 实例（复用导入通道）
   * @param {object} opts.cfg
   * @param {string} [opts.spaceId]
   */
  constructor({ store, docs, cfg, spaceId = 'default', logger = null }) {
    this.store = store;
    this.db = store && store.db ? store.db : store;
    this.docs = docs;
    this.cfg = (cfg && cfg.capture) || {};
    this.spaceId = spaceId;
    this.logger = logger || (() => {});
    this.buffers = new Map(); // sid → { seq, at, parts:[{who,text}], tool:[{name,args,result}] }
    ensureCaptureSchema(this.db);
  }

  get enabled() {
    return this.cfg.enabled !== false;
  }

  waterline(sid) {
    const row = this.db.prepare('SELECT last_seq FROM capture_state WHERE sid=?').get(sid);
    return row ? Number(row.last_seq) || 0 : 0;
  }

  bump(sid, seq) {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO capture_state (sid, last_seq, last_at) VALUES (?,?,?)
         ON CONFLICT(sid) DO UPDATE SET last_seq=MAX(last_seq, excluded.last_seq), last_at=excluded.last_at`
      )
      .run(sid, Number(seq) || 0, now);
  }

  /** 收一条事件。返回 true 表示产生了写入。 */
  noteEvent(session, event) {
    if (!this.enabled || !session || !event) return false;
    const sid = String(session.id || '');
    if (!sid) return false;
    const seq = Number(event.seq);
    if (!Number.isSafeInteger(seq)) return false;
    if (seq <= this.waterline(sid)) return false;

    const type = String(event.type || '');
    const data = event.data || {};
    const buf = this.buffers.get(sid) || { seq, at: Date.now(), parts: [], tools: [], results: [], occurred_at: null, replied_at: null };
    if (!Array.isArray(buf.results)) buf.results = [];

    // v3 §2 双时间：尽力从事件/消息上提取，缺失标 NULL（禁拿 created_at 顶替）
    const evtMs = pickTime(data) || pickTime(event) || pickTime(session);
    if (evtMs && buf.occurred_at == null) buf.occurred_at = Math.floor(evtMs / 1000);
    if (type === 'assistant/message' && evtMs) buf.replied_at = Math.floor(evtMs / 1000);

    const pushText = (who, text) => {
      const t = String(text || '').trim();
      if (!t || isNoise(t)) return;
      buf.parts.push({ who, text: t });
    };

    if (type === 'user/message') pushText('我', textOfMessage(data.message || data));
    else if (type === 'assistant/message') pushText('洄', textOfMessage(data.message || data));
    else if (type === 'tool/call') {
      const name = data.name || data.tool || (data.call && data.call.name) || 'tool';
      const args = data.args || data.arguments || (data.call && data.call.args) || {};
      let brief = '';
      try {
        brief = typeof args === 'string' ? args : JSON.stringify(args);
      } catch {
        brief = String(args);
      }
      buf.tools.push({ name: String(name), brief: String(brief || '').slice(0, 160), result: null });
    } else if (type === 'tool/result') {
      // O13：工具输出按 config.capture.toolOutput 三档走，结果先按到达顺序收进 buf.results，
      //   落库时再按档位分配给各个 tool/call —— 这样「第 N 次调用配第 N 次结果」不会串位。
      //   full = 每次调用的结果都在；last = 只留最后一次（老行为：一回合只留 1 条）；none = 不留。
      const mode = String(this.cfg.toolOutput || 'full');
      if (mode !== 'none') {
        buf.results.push(String(data.text ?? data.result ?? '').slice(0, 4000));
      }
    } else if (type === 'turn/end') {
      // O14：capture.onTurnEnd —— true = 轮末就落暂存；false = 先攒着，等收尾时一起落（不丢数据）
      if (this.cfg.onTurnEnd !== false) {
        this.flush(sid, seq, buf);
        return true;
      }
    }

    buf.seq = Math.max(buf.seq, seq);
    this.buffers.set(sid, buf);
    this.bump(sid, seq);
    return false;
  }

  /** 一轮先攒进 capture_turns；等收尾（seal）时才压成一篇「会话原文」。 */
  flush(sid, seq, buf = this.buffers.get(sid)) {
    if (!buf || !buf.parts.length) {
      this.buffers.delete(sid);
      return null;
    }
    const head = buf.parts.find((p) => p.who === '我');
    const lines = [];
    for (const p of buf.parts) lines.push(`${p.who}：${p.text}`);
    // O13：按 toolOutput 档位分配结果（full 逐个配对；last 只留最后一次；none 不留）
    const outMode = String(this.cfg.toolOutput || 'full');
    const results = Array.isArray(buf.results) ? buf.results : [];
    buf.tools.forEach((t, i) => {
      if (outMode === 'full') t.result = results[i] ?? null;
      else if (outMode === 'last') t.result = (i === buf.tools.length - 1) ? (results[results.length - 1] ?? null) : null;
      else t.result = null;
    });
    for (const t of buf.tools) {
      const args = t.brief ? ` ${t.brief}` : '';
      lines.push(`[工具] ${t.name}${args}`);
      if (t.result) lines.push(`[输出] ${t.result.slice(0, 300)}`);
    }
    const raw = lines.join('\n');
    // O15：截断标记 + 原始长度一起落库（事后能查到丢了多少）
    const { text, truncated, originalLength } = clampText(raw, Number((this.cfg && this.cfg.maxTextChars) || 6000));
    const day = dayOf(Date.now());
    const at = Date.now();
    try {
      this.db
        .prepare('INSERT INTO capture_turns (sid, day, seq, text, at, occurred_at, replied_at, truncated, original_length) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(
          sid, day, Number(seq) || 0, text, at,
          buf.occurred_at ?? null, buf.replied_at ?? null,
          truncated ? 1 : 0, Number(originalLength || 0)
        );
    } catch (err) {
      this.logger('capture 暂存失败: ' + (err && err.message));
    }
    this.buffers.delete(sid);
    this.logger(`capture: ${String(sid).replace(/^session-/, '').slice(0, 8)}#${seq} 暂存 ${text.length} 字（未成篇）`);
    return null;
  }

  /**
   * 收尾：同会话同一天的暂存压成一篇「会话原文」，再登记一个段。
   * O14：onTurnEnd=false 时内存里还攒着的轮次，先落暂存再压篇（不丢数据）。
   */
  async sealSegments(now = Date.now()) {
    // O14：先把还留在内存里的轮次落成暂存
    try {
      for (const [sid, buf] of this.buffers.entries()) {
        if (buf && buf.parts && buf.parts.length) this.flush(sid, buf.seq, buf);
      }
    } catch {
      /* 落暂存失败不影响压篇 */
    }
    if (!this.db) return { sealed: 0 };
    let rows = [];
    try {
      rows = this.db
        .prepare("SELECT sid, day, COUNT(*) AS n, MIN(seq) AS start, MAX(seq) AS end FROM capture_turns WHERE sealed_at IS NULL GROUP BY sid, day")
        .all();
    } catch {
      return { sealed: 0 };
    }
    if (!rows.length) return { sealed: 0 };
    let sealed = 0;
    for (const g of rows) {
      const turns = this.db
        .prepare('SELECT seq, text FROM capture_turns WHERE sid=? AND day=? AND sealed_at IS NULL ORDER BY id ASC')
        .all(g.sid, g.day);
      if (!turns.length) continue;
      const body = turns.map((t) => t.text).join('\n\n');
      // sid 形如 session-a678dd46-…，前 8 位全是「session-」没信息量（问题单 #31）
    const sid8 = String(g.sid).replace(/^session-/, '').slice(0, 8) || String(g.sid).slice(-8);
      const title = `会话原文 · ${g.day} · ${sid8}`;
      try {
        const trow = this.db.prepare('SELECT MIN(occurred_at) AS occurred, MAX(replied_at) AS replied FROM capture_turns WHERE sid=? AND day=?').get(g.sid, g.day) || {};
        // B9 · O21：origin 四取值 —— 会话原文封存即 capture-pending（已封存待提炼，暂不入向量）；
        // 等 agent 提炼完成后由 markDigested 升为 capture，这时才补向量进检索池。
        // O12：capture.embedPolicy = all → 落库即补向量；on-read / none → 先不补（提炼时或读时再补）
        const embedNow = String(this.cfg.embedPolicy || 'on-read') === 'all';
        await this.docs.add({
          title,
          text: body,
          source: `session:${g.sid}`,
          replace: true,
          embed: embedNow,
          origin: 'capture-pending',
          sid: g.sid,
          seq: Number(g.end) || 0,
          occurred_at: trow.occurred ?? null,
          replied_at: trow.replied ?? null
        });
        this.db.prepare('UPDATE capture_turns SET sealed_at=? WHERE sid=? AND day=? AND sealed_at IS NULL').run(now, g.sid, g.day);
        const id = `seg_${String(g.sid).replace(/[^\w]/g, '_')}_${g.day}`;
        const exists = this.db.prepare('SELECT id FROM segments WHERE id=?').get(id);
        if (exists) {
          this.db.prepare('UPDATE segments SET turns=?, start_seq=?, end_seq=?, state=?, sealed_at=? WHERE id=?')
            .run(Number(g.n) || turns.length, Number(g.start) || 0, Number(g.end) || 0, 'closed', now, id);
        } else {
          this.db.prepare(
            'INSERT INTO segments (id, sid, space_id, title, day, turns, start_seq, end_seq, state, created_at, sealed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
          ).run(id, g.sid, this.spaceId, title, g.day, Number(g.n) || turns.length, Number(g.start) || 0, Number(g.end) || 0, 'closed', now, now);
        }
        sealed += 1;
      } catch (err) {
        this.logger('seal 失败: ' + (err && err.message));
      }
    }
    return { sealed };
  }

  stats() {
    const q = (sql, ...a) => {
      try {
        return this.db.prepare(sql).get(...a);
      } catch {
        return null;
      }
    };
    return {
      enabled: this.enabled,
      // captures = 会话原文总数（capture-pending + capture）；pending = 还没提炼的那部分
      captures:
        q("SELECT COUNT(*) AS n FROM documents WHERE origin IN ('capture','capture-pending')")?.n ?? 0,
      pending: q("SELECT COUNT(*) AS n FROM documents WHERE origin='capture-pending'")?.n ?? 0,
      digested: q("SELECT COUNT(*) AS n FROM documents WHERE origin='capture'")?.n ?? 0,
      segments: q('SELECT COUNT(*) AS n FROM segments')?.n ?? 0,
      openSegments: q("SELECT COUNT(*) AS n FROM segments WHERE state='open'")?.n ?? 0,
      sessions: q('SELECT COUNT(*) AS n FROM capture_state')?.n ?? 0,
      // O6：最近一次活动时刻（毫秒）—— capture_turns 里 occurred_at / replied_at 的最大值（秒→毫秒）。
      // 不限定「未封存」：onTurnEnd=false 时轮次要等封存才进表，只看未封存行 lastAt 恒为 0
      //   → 空闲保护永远不生效（这正是 O6 要修的那个洞）。
      // 没有活动就是 0（= 视为空闲，不阻塞首次封存）。
      lastAt: (() => {
        const row = q(
          "SELECT MAX(COALESCE(occurred_at, 0)) AS a, MAX(COALESCE(replied_at, 0)) AS b FROM capture_turns"
        );
        const sec = Math.max(Number(row && row.a ? row.a : 0), Number(row && row.b ? row.b : 0));
        return sec > 0 ? sec * 1000 : 0;
      })()
    };
  }

  /**
   * 启动补齐（O14 · capture.catchUpOnStart）：
   *   把上次没封存的旧轮次（今天的除外，今天留给定时器）压成「会话原文」。
   */
  async catchUp(now = Date.now()) {
    try {
      const today = dayOf(now);
      const rows = this.db
        .prepare("SELECT sid, day, COUNT(*) AS n FROM capture_turns WHERE sealed_at IS NULL AND day <> ? GROUP BY sid, day")
        .all(today);
      if (!rows.length) return { sealed: 0, catchUp: 0 };
      const out = await this.sealSegments(now);
      return { sealed: Number(out && out.sealed ? out.sealed : 0), catchUp: rows.length };
    } catch {
      return { sealed: 0, catchUp: 0 };
    }
  }
}

function textOfMessage(msg) {  if (!msg) return '';
  if (typeof msg === 'string') return msg;
  const parts = Array.isArray(msg.content) ? msg.content : Array.isArray(msg.parts) ? msg.parts : [];
  const text = parts
    .filter((p) => p && (p.type === 'text' || typeof p.text === 'string'))
    .map((p) => p.text || '')
    .join(' ')
    .trim();
  if (text) return text;
  if (typeof msg.text === 'string') return msg.text;
  return '';
}

/** 尽力提取事件时刻（ms）：消息对象 / 事件 / 会话对象上的常见时间字段。找不到返回 null。 */
function pickTime(obj) {
  if (!obj) return null;
  const keys = ['ts', 'at', 'time', 'timestamp', 'created_at', 'createdAt', 'updated_at', 'updatedAt'];
  for (const k of keys) {
    const v = obj[k];
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) {
      // 秒 → 毫秒；毫秒直接返回
      return n < 1e12 ? n * 1000 : n;
    }
    if (typeof v === 'string') {
      const d = new Date(v).getTime();
      if (Number.isFinite(d) && d > 0) return d;
    }
  }
  return null;
}
