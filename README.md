# zwxdogs 的个人网站

在读博士生的个人网站，内容包括个人介绍、论文发表、开发项目和日常分享。

全中文、纯静态的学术主页。内容全部来自仓库里的 Markdown 文件，push 即构建。

## 当前状态

**骨架已落地**（2026-11-18），**完整视觉设计已落地**（2026-12-01，#16）。8 条路由可构建，`npm run verify` 9 条断言全绿。

```powershell
npm install
npm run dev      # 本地预览 http://localhost:4321
npm run verify   # 一条命令验收：自己跑构建，再在 dist/ 上做 9 条断言
```

| 项 | 状态 |
| --- | --- |
| 8 条路由（首页 / 三张列表页 / 三种详情页 / 404） | 已就位 |
| 四个内容集合的字段契约（`papers` / `projects` / `notes` / `profile`） | 已就位，写错即构建失败 |
| 排序的唯一真相（`src/lib/collections.ts`） | 已就位 |
| 构建期预检（目录名 = slug、slug 唯一、DOI 查重、正文非空） | 已就位 |
| 真实内容 | 2 篇论文（本人一作）+ 1 个项目 |
| 分享 | **0 条**，骨架期刻意留空；空态与详情页模板分别由页面文案与往返验证证明 |
| 部署上线 / 域名 | **未做**，本轮只保证产物兼容目标平台 |
| 视觉设计 | **已完整落地**：浅/深两套灰阶 + 三态主题按钮、自托管 Noto Sans SC 子集（208 KB）、宽屏左侧编号导航、列表封面 2:3 裁切。决定与数值见设计稿 §11 |
| 字体 | 自托管 `src/assets/fonts/noto-sans-sc-subset.woff2`（927 个字符、SIL OFL 1.1、改名 `Noto Sans SC Site`）；缺字由 `verify` 第 9 条断言拦截，重建用 `npm run font:build` |

**未定 / 移交下一轮的**：分享第一篇的形态、`profile` 要不要跟进 `.strict()`。详见设计稿 §16。（列表页中英文标题主次与论文列表是否按年份分组已在 #16 定案，见设计稿 §16 C5 / C6。）

## 目录结构

```
.
├── astro.config.mjs          构建配置（纯静态，无 adapter）
├── package.json              dev / build / preview / verify
├── src/
│   ├── consts.ts             站点标识等常量
│   ├── content.config.ts     四个集合的加载器 + 字段契约
│   ├── content/
│   │   ├── papers/<slug>/    index.md + fig-1.webp …
│   │   ├── projects/<slug>/  index.md + shot-1.webp …
│   │   ├── notes/<slug>/     index.md（骨架期为空，靠 .gitkeep 保住目录）
│   │   └── profile/          index.md（单条目）
│   ├── layouts/BaseLayout.astro
│   ├── components/           EmptyState / ContactLinks / 卡片组件
│   ├── lib/                  排序、预检、摘要截取
│   ├── pages/                8 条路由
│   ├── assets/fonts/         自托管字体子集 + 字符清单 + OFL
│   └── styles/global.css     全站唯一样式表（设计决定写在文件头）
├── scripts/
│   ├── verify.mjs            npm run verify：9 条自动断言
│   ├── build-font.mjs        npm run font:build：重建字体子集与清单
│   ├── warnings-whitelist.json   构建警告的白名单（按模式匹配，不按条数）
│   ├── notes-roundtrip.mjs   分享详情页的往返验证（verify 的断言六调用它）
│   └── verify-lock.mjs       两个脚本共用的互斥锁（它们会抢同一个 dist/ 与探针目录）
├── docs/
│   ├── design/站点设计稿.md   ← 字段契约、操作步骤、验收方式、范围边界
│   ├── research/             建站调研与执行清单
│   └── agents/               代理技能与议题跟踪器配置
└── .scratch/                 规划工作区（不参与构建）
```

`src/content/` 下每个集合目录里都有一个 `.gitkeep`：空目录不被 git 跟踪，缺了它，
新克隆之后构建会退化成「集合目录不存在」并吐一条更差的警告。

## 加一条内容

**加内容不改代码**——只有「加一个栏目」才要。

| 我想改 | 改这里 |
| --- | --- |
| 加一篇论文 | 新建 `src/content/papers/<slug>/index.md` + 图 |
| 加一个项目 | 新建 `src/content/projects/<slug>/index.md` + 截图 |
| 加一篇分享 | 新建 `src/content/notes/<slug>/index.md` |
| 改自我介绍 / 联系方式 | 改 `src/content/profile/index.md` |
| 删一条内容 | 删掉那个**整个目录**（图跟着走，不留孤儿） |
| 改颜色 / 宽度 / 行高 | 改 `src/styles/global.css` 顶部的设计变量（深浅两套要一起改） |
| 改字体 | `npm run font:build`（换源字体或字重范围），见设计稿 §11.3 |

字段怎么填、图怎么压、写错会怎样，逐条见 [站点设计稿](docs/design/站点设计稿.md) §5。

## 验收怎么跑

```powershell
npm run verify
```

它自己先跑 `npm run build`，然后在 `dist/` 上做 9 条断言：构建成功、无错误日志、
警告走白名单、路由产物齐、分享详情目录不多不少、详情页往返验证、内部无断链、
图片达下限、产物里的每个字都在自托管字体里。任何一条不过，退出码非零。

另外 2 条人工（`npm run dev` / `npm run preview` 各点一遍）与 6 条人眼（三档宽度
无横向滚动、图能显示、键盘走得通、中英文主次、空态文案、深色主题不剩浅底）见设计稿
§14.2 / §14.3。

## 已确定的决定

| 主题 | 决定 |
| --- | --- |
| 技术栈 | Astro 7，纯静态输出（无 adapter、无服务端逻辑） |
| 包管理器 | 只有 npm，提交 `package-lock.json` |
| 托管目标 | EdgeOne Pages，全球可用区（不含中国大陆）；输出目录必须手填 `dist` |
| 域名 | 需购买自定义域名（平台二级域名对大陆访客仅 3 小时有效） |
| 语言 | 全中文，论文标题与技术名词保留英文 |
| 结构 | 首页单页可下滑：介绍 → 论文 → 项目 → 分享，每栏取前 3 |
| URL | 目录式，`slug` 手填、格式锁死、发布后不可变 |
| 写错会怎样 | 结构写错 = 构建失败（不是页面悄悄空一块） |
| 不做 | 部署上线、买域名、RSS、站内搜索、评论、双语、服务端能力、分页、标签归档 |

完整决策与理由见 [站点设计稿](docs/design/站点设计稿.md)。

## 文档

- [站点设计稿](docs/design/站点设计稿.md) —— **先读这份**。字段契约、操作步骤、验收方式、范围边界、已知风险
- [个人网站制作调研](docs/research/个人网站制作调研.md) —— 六类建站路线、技术分层、部署流程、成本对比
- [个人网站执行清单](docs/research/个人网站执行清单.md) —— 阶段 0–10 的可勾选验收清单
