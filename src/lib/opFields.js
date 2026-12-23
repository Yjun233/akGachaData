/**
 * lib/opFields.js
 * ----------
 * 「干员对象」在站内有**两种形状**，字段名不同 —— 这里把取值收口成两个函数，
 * 免得每处都写一遍 `??` 链、也免得漏掉一种形状（表现是**名字 / 头像静默变空**）。
 *
 *   · **完整干员**（`operators.json` 的值；`loadData.js` 把整份按名字索引进 store）：
 *       `{ scName, enName, jpName, charId, rarity, scReleaseDate, … }`
 *   · **卡池的 UP 项**（`banners[*].upOperators[i]`，三服一致）：
 *       `{ scCharName, charId, rarity, isLimited, isShop }`
 *
 * ⚠️ 2026-10-12 的字段规范**之前**这两种形状各自都叫 `name`，随手写 `op.name` 就对；
 *    改名后**再写 `.name` 会静默拿到 `undefined`**（界面变成空标签 / 空头像，不报错）。
 *    所以一律走这两个函数。
 *
 * 📌 「名字」在站内**就是国服中文名**（`scName` / `scCharName` 值相同）——
 *    PRTS / wiki.gg / 金山 三个源都按中文名对齐，`operators` 也按它索引。
 */

/** 干员显示名（国服中文名）。两种形状都吃，取不到给空串 */
export const opName = (op) => op?.scName ?? op?.scCharName ?? '';

/** 干员 charId（头像素材按它取）。取不到给 null */
export const opCharId = (op) => op?.charId ?? null;

/**
 * 干员的**日文名 / 英文名**（悬停 `title` 与自定义卡池弹窗的下拉选项用，2026-12-24 用户要求）。
 *
 * 口径：`日文名 / 英文名`；两者完全相同时只写一次（如 `Mon3tr` / `W` / 未实装时 jpName 照抄 enName）；
 * 缺哪个就只写另一个；两个都没有（自设强存的新干员 / 测试夹具）给空串，调用方据此不写 `title`。
 * ⚠️ 入参必须是**完整干员对象**（`operators[name]`，卡池 `upOperators[i]` 里没有这两个字段）。
 */
export function opAlias(op) {
  const jp = String(op?.jpName ?? '').trim();
  const en = String(op?.enName ?? '').trim();
  if (jp && en) return jp === en ? jp : `${jp} / ${en}`;
  return jp || en;
}
