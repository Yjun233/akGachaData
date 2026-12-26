# 明日方舟寻访数据站

**在线地址：<https://yjun233.github.io/akGachaData/>**

展示《明日方舟》**标准寻访 / 中坚寻访 / 限定寻访**的干员与卡池信息，并提供统计：
每位干员的**出率提升次数、商店兑换次数、最后一次 UP 的结束时间与距今天数**；
另有「**干员 UP 预测**」与「**AI卡池预测**」板块（模型推算，按需加载，不是官方数据）。

支持把「参考日期」设为过去任意一天 —— 所有统计都会自动屏蔽尚未开始的卡池并重新计算。

## 页面

左栏七个顶级项；「跨服卡池对比」与「首次UP间隔」各带一个二级菜单（表格版 / 图表版 —— 同一份数据的两种呈现）。

| 路径 | 内容 |
| --- | --- |
| `/` | **卡池一览**：可按寻访类型 / 大类 / 日期 / 干员筛选（名字或拼音全拼 / 首字母，可多选）；还可**自设卡池**（存在本机浏览器里；左下角开关默认「计入统计」，也可切「只显示」） |
| `/cross-server` | **跨服卡池对比 · 表格版**：三服（国服 / 国际服 / 繁中服）按卡池名称配对并列，看同一期在各服的开池时间差；点「查看」可弹出三服的 UP 干员 |
| `/cross-server/chart` | **跨服卡池对比 · 图表版**：同一批配对的时差折线 |
| `/operators` | **出率提升记录**：干员的 UP 次数与商店兑换次数（六星 / 五星 × 标准 / 中坚） |
| `/first-up` | **首次UP间隔 · 图表版**：相邻两次首次上位隔了多久；可切「首次进店 / 首次轮换」两种统计模式 |
| `/first-up/table` | **首次UP间隔 · 表格版**：同一份数据的表格呈现（精确日期 / 所在卡池一目了然，宽度够时六星·五星并排） |
| `/up-history` | **UP 历史一览**：横向时间轴，看每位干员的出率提升历史 |
| `/predictions` | **干员UP预测**：当前服全部干员的卡片列表，点某位看「上次 / 下次 UP、进店、中坚甄选、迁入中坚」；右栏可按星级 / 职业 / 干员筛 |
| `/ai-predictions` | **AI卡池预测**：模型推算的卡池名单；中间左右双栏（左常驻标准寻访 / 右常驻中坚寻访），窄屏单栏 + 顶栏切换；有官方名单的卡池分上下栏同时展示预测（上）与官方名单（下，官方已公布 + 网站自定义 / 本地自定义卡池都计入，自定义来源的卡池标题带虚线下划线、悬停气泡「自定义卡池」），命中统计分母为官方名单人数并在 6★/5★ 后显示「合计 x/总数」，每条名单内宽屏 6★ / 5★ 左右两栏（两栏最大宽度取该栏最长名单，页面变窄时等比例收缩；任一星级会被挤成 ≥3 行时所有卡池统一改为上下两栏，与窄屏切换无关），预测中命中官方名单的干员加下划线；尚未公布的卡池只显示预测；常驻中坚寻访中间有断档（如中坚甄选 / 跨年欢庆占位）时显示空缺占位卡 |

## 快速开始

```bash
pnpm install        # 没装 pnpm 可用 npx --yes pnpm@9 install
pnpm dev            # http://127.0.0.1:5173
pnpm build          # 构建到 dist/（纯静态，数据与图片走 CDN）
```

> **开发默认读本地**：`public/data`、`public/avatars` 是指向同级 `akGachaResource` 仓库的目录联接，
> 所以本地改完数据不用推送就能看到效果（首次拿到仓库后需要建这两个联接，见资源仓库的 README）。
> 想看**线上**数据（jsDelivr CDN）用 `VITE_RESOURCE=cdn pnpm dev`。
> **构建产物一律走 CDN** —— `dist/` 里不含任何数据或图片。

## 数据从哪来

数据、头像与预测产物**不在本仓库**，在独立仓库 **[akGachaResource](https://github.com/Yjun233/akGachaResource)**，
浏览器通过 jsDelivr CDN 直接读取：

```
https://cdn.jsdelivr.net/gh/Yjun233/akGachaResource@main/data/operators.json
https://cdn.jsdelivr.net/gh/Yjun233/akGachaResource@<sha>/avatars/char_306_leizi.png
```

所以站点的构建产物里不含任何数据或图片。

- **卡池 / 干员数据**：**国服**抓取自 [PRTS Wiki](https://prts.wiki/)、**国际服**抓取自
  [arknights.wiki.gg](https://arknights.wiki.gg/)、**繁中服**取自人工维护的金山文档在线表格
- **常驻中坚寻访 / 中坚甄选**、**皮肤 / 密录 / 模组**：取自官方解包数据
  [ArknightsAssets/ArknightsGamedata](https://github.com/ArknightsAssets/ArknightsGamedata)
  （三服都有）；国服皮肤的**复刻窗口**仍来自 PRTS
- **干员头像**：来自
  [ArknightsAssets/ArknightsAssets2](https://github.com/ArknightsAssets/ArknightsAssets2)（`cn` 分支），
  已压缩到 96×96
- **干员 UP 预测**：资源仓库 `predictor/` 的模型基于上面这些卡池 / 干员数据每天重算，
  产物是 `predictions_<srv>.json`（**每干员一条**，`meta` 含 `asOf` / `server` /
  `modelVersion` / `modelHash` / `dataCommit`）。预测是**模型推算，不是官方数据**。
- **AI卡池预测**：资源仓库的 `predictions_banners_<srv>.json`（卡池 id → 预测名单，
  由本机 `sync-predict.cmd` 从模型侧的 `data/` 同步过来），同样**按需加载**、
  只在进入 `/ai-predictions` 时才取当前服那份；**模型推算，不是官方数据**。

> **预测板块是「按需加载」的**：只有进入 `/predictions` 时才单独取当前服那份预测文件，
> 不占首屏、不参与卡池等页面的串行加载 —— 预测慢或挂掉只影响该页（显示空态 / 重试），
> 不会拖住其他页面。它的缓存版本**单独挂** `?v=<asOf>.<modelVersion>`（`resource.js` 的
> `predictionUrl()`），**不混进全站 `?v=`** —— 否则预测每天重算会把约 2.7 MB 数据文件也带着每天重下。
> 弹窗里显示 `meta.asOf`（预测基准日）与 `modelVersion`。

想直接用这些数据的话，看 [akGachaResource 的 README](https://github.com/Yjun233/akGachaResource)。

## 技术栈

Vue 3 + Vite + Vue Router + Pinia + ECharts；干员名的拼音搜索用 [pinyin-pro](https://github.com/zh-lx/pinyin-pro)
（点开干员搜索框才**按需加载**，不占首屏；预测列表的末级拼音排序与它共用同一份字典）。

## 声明

本站点是个人非商业的数据整理项目。《明日方舟》相关素材与数据的著作权归上海鹰角网络科技有限公司所有。
数据来源为 PRTS Wiki 与 arknights.wiki.gg（均为玩家共建 Wiki）、人工维护的金山文档在线表格，
以及官方解包数据（[ArknightsGamedata](https://github.com/ArknightsAssets/ArknightsGamedata)）。
