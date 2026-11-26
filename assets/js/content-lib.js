/* 新书接入的公共函数：window.addBook(书名缩写, 全称, 章节表, 朗读分包前缀, 题组)
 * 题组格式：[章节号, 组编号, 节, 题目, [答案…], [干扰项…], 重要程度 3/2/1]
 * 组编号永不修改、永不复用（见 题库更新规则.md）。 */
(function () {
  'use strict';
  window.addBook = function (book, name, CH, vf, rows) {
    var C = window.Content;
    if (!C) return;
    var groups = rows.map(function (r) {
      return { id: r[1], course: book, ch: r[0], chapter: CH[r[0]], sec: r[2], prompt: r[3], answers: r[4], distract: r[5], tier: r[6] || 2, vf: vf + r[0] };
    });
    groups.sort(function (a, b) {
      return a.ch - b.ch || b.tier - a.tier;
    });
    groups.forEach(function (g) {
      C.GROUPS.push(g);
      g.answers.forEach(function (a, i) {
        C.UNITS.push({
          id: g.id + '#' + a,
          idx: i,
          group: g,
          answer: a,
          prompt: g.answers.length > 1 ? g.prompt + '（之一）' : g.prompt,
          full: g.prompt + '：' + g.answers.join('、')
        });
      });
    });
    C.BOOKS.push({ key: book, name: name, chapters: Object.keys(CH).map(function (k) {
      return CH[k];
    }) });
  };
})();
