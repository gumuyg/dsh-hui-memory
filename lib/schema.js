// 仅由内部迁移传入固定表名、列名和类型。每张表只查一次列清单。
// 资料等必需列失败时由调用方处理。旧账本等可选列允许逐列重试。
export function ensureColumns(db, table, columns, optional = false) {
  let existing;
  try {
    existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
  } catch (err) {
    if (optional) return false;
    throw err;
  }
  for (const [name, type] of Object.entries(columns)) {
    if (existing.has(name)) continue;
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    } catch (err) {
      if (!optional) throw err;
    }
  }
  return true;
}
