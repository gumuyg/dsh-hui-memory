# 事故复盘：星图 overlay 黑屏（2026-10-29 23:26）

## 现象

从侧栏点「记忆系统」→ overlay 打开 → **只剩黑底和一个「✕ 返回会话」按钮**，工作台没画出来。
预览页（`preview/serve.js`）里却能正常显示——因为预览里出错会落进 `#main-slot` 的错误块，而 overlay 里没人兜。

## 日志证据

`C:\Users\15196\.dsh\profiles\desktop\.hui\hui-boot.log`：

```
[client] unhandledrejection: ReferenceError: Cannot access 'idx' before initialization
  at Scene3D.setData (…/dsh-hui-memory/client.js:1345:18)
  at viewGraph (client.js:2047:12)
  at Workbench.render (client.js:3189:44)
  at Workbench.reload (client.js:3069:12)
```

## 根因

`setData()` 里「把拖过的点复原」那一段用了 `idx`：

```js
// 第 577 行附近
for (const [id, mp] of this.manualPos.entries()) {
  const mi = idx.get(id);          // ← 这里
  ...
}
```

而 `const idx = new Map(all.map(...))` 在同一函数**后面**才声明（画连线那一节，第 657 行）。
JS 的 TDZ（暂时性死区）让这里直接抛 `ReferenceError`。

这段只在 `manualPos` 非空时才执行 —— 也就是**用户在星图上拖过点之后**。
所以预览页（没人拖过）测不出来，真实界面（拖过、位置存了 localStorage）一进去就崩。
第一次修只改掉了另一行 `idx.has(this.focusId)`，没碰到这段，所以第二次报的还是一模一样的错。

修法：`all` 刚拼好时就建一张 `const slotOf = new Map(all.map((u, i) => [u.id, i]))`，
复原那段改用 `slotOf.get(id)`；后面的 `idx` 保持不动。

`setData` 一抛错，`viewGraph` → `render()` 整条链就断在半路：
overlay 的容器已经插进 DOM，但里面的内容还没建 → 黑屏。

## 修法

1. 把 `focusId` 的校验从 `setData` 前半段挪到 `posArray/nodeList` 赋值之后，改成不依赖 `idx` 的写法：
   `if (this.focusId && !all.some(u => u.id === this.focusId)) this.focusId = null;`
2. 数据重建完成后再补一次 `this._applyFocus()`，保证聚焦状态跟得上新数据。
3. **加兜底**：`reload()` 的 `finally` 里 `render()` 包 try/catch，出错改画 `renderCrash(err)` 卡片
   （含栈 + 「重试」「刷新页面」两个按钮），再也不会只剩黑屏。

## 自测（可复跑）

预览页加了 `?selftest=1`：

```bash
node preview/serve.js --port 51177 &
chrome --headless=new --enable-unsafe-swiftshader --use-angle=swiftshader \
  --virtual-time-budget=20000 --dump-dom "http://127.0.0.1:51177/?selftest=1"
```

脚本会真实走一遍：`pickUnit` → 检查 `focusId` 命中、其他点变暗、**主核心不变暗** →
检查视角确实变了 → 右栏换成这颗星的详情 → `clearFocus` 复原 → 尺寸回到原值。

v12 追加了一条回归：**手动往 `scene.manualPos` 塞一颗位置、再 `setData` 一次**。
这正是这次崩掉的路径 —— 空 `manualPos` 会跳过出事的循环，所以之前的自测是「绿」的假象。
现在它被覆盖住，同样的 TDZ 再犯会直接 `SELFTEST FAIL`。
结果写在 `#selftest` 与 `document.title`：`SELFTEST OK` / `SELFTEST FAIL` + 失败项。

当前结果：**SELFTEST OK**。

## 另一个坑（顺带修掉）

headless 里 `requestAnimationFrame` 会被节流/暂停，相机靠「每帧 lerp」收敛不可靠，
所以 `_focusCamera()` 改成**直接落到目标角度**（一帧到位），动画只做后续微调。

## 教训

- 同一个函数里用 `const` 声明的表，别在它前面用；把「数据校验」放在声明之后。
- 客户端任何一次渲染异常都要有落地页（`renderCrash`），overlay 不像预览页，没地方显示错误。
- 报错先看 `hui-boot.log` 的 `[client]` 行，比在黑屏里猜快得多。
