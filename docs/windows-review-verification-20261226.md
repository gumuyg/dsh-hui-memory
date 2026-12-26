# Windows 合并验证记录（2026-12-26）

## 云端审核补丁初验

- Base: dbc779549276310083def47f77da96cec522d115.
- Applied verified overnight review patch and preview self-test supplement.
- Original master and uncommitted changes were left in place in the original project.
- Node v24.16.0: build PASS; core 26/26 PASS; host export smoke PASS (71 routes, 24 tools).
- Windows test-harness corrections: close all SQLite service connections before deleting temporary fixture folders; compare replay snapshots on the same initialized connection so schema-cache refresh does not masquerade as a data change. Production implementation unchanged.
- Actual DSH host, browser/WebGL, private database and persona decisions still require separate review. No push or plugin installation performed.

## 与本机源码合并后的复验

夜间审核报告、待审决策和验收日志记录的是合并前的结果。合并后保留了首轮主题卡。覆盖缺口不会改写人格正文，普通召回另按查询相关性判断。

- 跨空间遇到相同正文时返回 `body_hash_conflict`，不返回其他空间的记录编号。未迁移数据库。
- 同一空间的语义去重要求向量相似且主张等价。归档、冲突和已替代记录不参加语义去重。
- 本机 Node.js 24.16.0 和 DSH 内置 Node.js 24.22.3 均通过 47 项核心测试、模拟宿主检查及 9 个工作台页面的 DOM 检查，包含批次账本和归档清单。
- DSH 内置 Node.js 在隔离环境运行 235 项专项验收，223 项通过，12 项跳过，0 项失败。另用本机开发文档复验了跳过的 V-D05，结果通过。其余 8 项依赖历史库或私有样本，3 项沿用反思套件原有的跳过标记。
- 验证使用临时数据库和合成数据，未安装到实际运行的 DSH。DOM 测试未覆盖真实 WebGL 渲染和鼠标拖拽。
