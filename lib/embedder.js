/**
 * 嵌入 / 聊天客户端。
 *
 * 两种来源：
 *   - kind='ollama'：本机 Ollama（默认，隐私优先，只需 endpoint）
 *   - kind='openai'：任何 OpenAI 兼容端点（官方 key 走 Authorization: Bearer）
 *
 * 维度与空间的 embed_dim 绑定，不一致就拒绝召回（见 engine.js）。
 * 只有 nomic-embed-text-v2 系列需要任务前缀；bge-m3 / mxbai 不需要（由 config.prefixesFor 决定）。
 */

export class Embedder {
  constructor(cfg) {
    this.endpoint = String(cfg.endpoint || 'http://localhost:11434').replace(/\/+$/, '');
    this.kind = String(cfg.kind || cfg.provider || 'ollama').toLowerCase() === 'openai' ? 'openai' : 'ollama';
    this.apiKey = String(cfg.apiKey || '');
    this.model = cfg.model || 'bge-m3';
    this.dim = Number(cfg.dim) || 1024;
    this.timeoutMs = Number(cfg.timeoutMs) || 60000;
    this.prefixes = {
      query: cfg.taskPrefixQuery ?? '',
      document: cfg.taskPrefixDocument ?? ''
    };
  }

  isLocal() { return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(this.endpoint); }

  headers() {
    const h = { 'content-type': 'application/json' };
    if (this.kind === 'openai' && this.apiKey) h.authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  /**
   * @param {string} text
   * @param {'query'|'document'} [kind='document'] 任务类型，决定加哪个前缀
   */
  async embed(text, kind = 'document') {
    if (this.kind === 'ollama' && !this.isLocal() && !process.env.HUI_ALLOW_REMOTE_EMBEDDING) {
      throw new Error('remote embedding disabled (set HUI_ALLOW_REMOTE_EMBEDDING=1 to allow)');
    }
    const prefix = this.prefixes[kind] || '';
    const prompt = (prefix + String(text || '')).slice(0, 6000);

    if (this.kind === 'openai') {
      const res = await fetch(`${this.endpoint}/embeddings`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ model: this.model, input: prompt }),
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      if (!res.ok) throw new Error(`openai-compatible ${res.status}: ${(await res.text()).slice(0, 240)}`);
      const data = await res.json();
      const vec = data?.data?.[0]?.embedding;
      if (!Array.isArray(vec) || !vec.length) throw new Error('endpoint returned empty embedding');
      return vec;
    }

    const res = await fetch(`${this.endpoint}/api/embeddings`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ model: this.model, prompt }),
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    if (!res.ok) throw new Error(`ollama ${res.status}: ${(await res.text()).slice(0, 240)}`);
    const data = await res.json();
    const vec = data.embedding;
    if (!Array.isArray(vec) || !vec.length) throw new Error('ollama returned empty embedding');
    return vec;
  }

  /**
   * 批量嵌入：并发上限 4，失败即抛。
   * O18：**返回顺序必须与输入顺序一致** —— 调用方（资料侧 embedChunks）按位置把向量对回 chunk，
   * 顺序一乱块和向量就错位，而且错得静默。所以这里按索引回填，不用 push。
   */
  async embedBatch(texts, kind = 'document', limit = 4) {
    const list = [...texts];
    const out = new Array(list.length);
    let next = 0;
    const worker = async () => {
      while (true) {
        const i = next;
        next += 1;
        if (i >= list.length) return;
        out[i] = await this.embed(list[i], kind);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, list.length || 1) }, worker));
    return out;
  }

  /** 探测可用性与实际维度（不抛错） */
  async probe() {
    try {
      const v = await this.embed('hui probe', 'query');
      return { ok: true, dim: v.length, model: this.model, endpoint: this.endpoint, kind: this.kind };
    } catch (err) {
      return {
        ok: false,
        error: String(err?.message || err),
        model: this.model,
        endpoint: this.endpoint,
        kind: this.kind
      };
    }
  }

  /** 列模型（Ollama /api/tags 或 OpenAI /models） */
  async listModels() {
    try {
      const url = this.kind === 'openai' ? `${this.endpoint}/models` : `${this.endpoint}/api/tags`;
      const res = await fetch(url, { headers: this.headers(), signal: AbortSignal.timeout(this.timeoutMs) });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, models: [] };
      const data = await res.json();
      const models =
        this.kind === 'openai'
          ? (data?.data || []).map((m) => m.id).filter(Boolean)
          : (data?.models || []).map((m) => m.name).filter(Boolean);
      return { ok: true, models };
    } catch (err) {
      return { ok: false, error: String(err?.message || err), models: [] };
    }
  }

  /** 聊天（用于「反思」把反复出现的记忆归纳成一句主张；无模型时静默跳过） */
  async chat(prompt, { model = null, maxTokens = 400 } = {}) {
    const useModel = model || this.chatModel || '';
    if (!useModel) throw new Error('no chat model configured');
    if (this.kind === 'openai') {
      const res = await fetch(`${this.endpoint}/chat/completions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model: useModel,
          messages: [{ role: 'user', content: prompt }],
          max_tokens: maxTokens,
          temperature: 0.3
        }),
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      if (!res.ok) throw new Error(`openai-compatible ${res.status}: ${(await res.text()).slice(0, 240)}`);
      const data = await res.json();
      return String(data?.choices?.[0]?.message?.content || '');
    }
    const res = await fetch(`${this.endpoint}/api/generate`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ model: useModel, prompt, stream: false, options: { temperature: 0.3 } }),
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    if (!res.ok) throw new Error(`ollama ${res.status}: ${(await res.text()).slice(0, 240)}`);
    const data = await res.json();
    return String(data?.response || '');
  }
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

// 每对只算一次，按输入次序插入两端的候选，保持同分时的稳定排序。
export function nearestNeighbors(units, vectors, floor, k) {
  const best = units.map(() => []);
  const data = units.map(u => {
    const v = vectors.get(u.id);
    if (!v?.length) return null;
    const split = Math.ceil(v.length * 0.35);
    let sum = 0;
    let tail = 0;
    for (let i = 0; i < v.length; i++) {
      const sq = v[i] * v[i];
      sum += sq;
      if (i >= split) tail += sq;
    }
    return { v, norm: Math.sqrt(sum), tail: Math.sqrt(tail), split };
  });
  function offer(list, u, score) {
    if (list.length >= k && score <= list[list.length - 1][1]) return;
    let i = list.length;
    while (i && list[i - 1][1] < score) i--;
    list.splice(i, 0, [u, score]);
    if (list.length > k) list.pop();
  }
  if (!(k > 0)) return best;
  for (let i = 0; i < data.length; i++) {
    const a = data[i];
    if (!a) continue;
    for (let j = i + 1; j < data.length; j++) {
      const b = data[j];
      if (!b || a.v.length !== b.v.length) continue;
      const denom = a.norm * b.norm;
      let dot = 0;
      for (let p = 0; p < a.split; p++) dot += a.v[p] * b.v[p];
      // 柯西不等式限定剩余点积的上界。临界值留出舍入余量，继续精算。
      if (denom && dot + a.tail * b.tail < (floor - 1e-9) * denom) continue;
      for (let p = a.split; p < a.v.length; p++) dot += a.v[p] * b.v[p];
      const score = denom ? dot / denom : 0;
      if (score >= floor) {
        offer(best[i], units[j], score);
        offer(best[j], units[i], score);
      }
    }
  }
  return best;
}

export default { Embedder, cosine };
