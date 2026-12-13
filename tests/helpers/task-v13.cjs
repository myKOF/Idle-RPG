'use strict';

// 回放舊遷移時用當時的任務順序，和格式14的遷移驗證分開。
function useTaskFormat13(context) {
  const tasks = Array.from(context.TASKS);
  tasks.splice(3, 5, ...[5, 6, 7, 3, 4].map(i => ({ ...tasks[i] })));
  tasks.forEach((task, i) => { if (i >= 3 && i < 8) task.order = i + 1; });
  context.TASKS = tasks;
  context.SAVE_SCHEMA_VERSION = 13;
  context.SAVE_SCHEMA_MIGRATIONS = context.SAVE_SCHEMA_MIGRATIONS.filter(migration => migration.to <= 13);
}

module.exports = { useTaskFormat13 };
