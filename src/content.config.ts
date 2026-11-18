import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

// 四个内容集合的加载器 + 字段契约。
//
// 「一篇一个文件夹」是所有集合的统一组织方式：目录名即 slug，图放同目录，
// 删内容 = 删一个文件夹（图不会变成孤儿）。
//
// schema 只管结构不变量（写错页面就是坏的），不管编辑品味（写错只是编得不好）：
// 管 slug 格式、必填缺失、图片路径不存在、替代文字缺失、me 恰好一次；
// 不管配几张图、摘要写多长、正文写几段。
//
// 论文的字段契约在 #11 落地；项目 #12 / 分享 #13 / 个人介绍 #14 照它的形状补。

/** slug 的格式契约：全小写、连字符分隔，不许下划线、不许首尾或连续连字符。 */
const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const slug = z
  .string()
  .regex(SLUG_PATTERN, 'slug 必须是全小写、用连字符分隔的形态，例如 deep-residual-learning');

/** 简介 40–400 字。按字符（码点）计数，不是按字节。 */
const summaryText = z
  .string()
  .refine((value) => [...value.trim()].length >= 40, 'summary 少于 40 字，太短看不出做了什么')
  .refine((value) => [...value.trim()].length <= 400, 'summary 多于 400 字，这段是简介不是正文');

/** 作者：`me: true` 必须恰好出现一次，0 次或 2 次都构建失败。 */
const authors = z
  .array(
    z.object({
      name: z.string().min(1, '作者名不能为空'),
      me: z.boolean().optional(),
    }),
  )
  .min(1, 'authors 至少要有 1 位作者')
  .refine((list) => list.filter((author) => author.me === true).length === 1, {
    message: 'authors 里 me: true 必须恰好出现一次（0 次会不知道你是谁，2 次会不知道宣传谁）',
  });

/**
 * 只接受「必须带日」的日期。`projects` 先用；`notes` 补 schema 时直接复用。
 *
 * 为什么不能直接用 `z.coerce.date()`：YAML 会把 `date: 2026-05-18` 解析成 Date，
 * 而 `2026-05` 是字符串；`z.coerce.date()` 会把它悄悄补成 5 月 1 日，构建成功但日期错了。
 * 这里的做法是：字符串必须长得像 `YYYY-MM-DD`，否则原样交给 `z.date()` 去拒绝。
 *
 * `new Date(`${v}T00:00:00Z`)` 而不是 `new Date(v)`：后者在部分运行时按本地时区解析，
 * 会让同一天的日期在不同机器上差一天。
 */
const fullDate = z.preprocess(
  (value) =>
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(`${value}T00:00:00Z`)
      : value,
  z.date(),
);

const papers = defineCollection({
  loader: glob({ base: './src/content/papers', pattern: '**/index.md' }),
  schema: ({ image }) =>
    z.object({
      /** URL 段，发布后不可变；必须等于所在目录名（由预检保证）。 */
      slug,
      title_en: z.string().min(1, '英文原名不能为空'),
      title_zh: z.string().min(1, '中文标题不能为空'),
      /** 排序第一级。 */
      year: z.number().int().min(1990).max(2100),
      /** 排序第二级（同年多篇要有确定的先后）。 */
      month: z.number().int().min(1).max(12),
      /** 已含年份，元信息行只渲染它一项，不再拼 year。 */
      venue: z.string().min(1, '会议 / 期刊名不能为空'),
      authors,
      /** 只记录「你在这篇里的角色」，据此决定徽标。 */
      my_role: z.enum(['first', 'co-first', 'corresponding', 'coauthor']),
      summary: summaryText,
      /** 裸 DOI：不带 https://doi.org/ 前缀，链接由模板拼。 */
      doi: z
        .string()
        .regex(/^10\.\d{4,9}\/\S+$/, 'doi 要写裸 DOI（如 10.1109/CVPR.2016.90），不要带 https://doi.org/ 前缀')
        .optional(),
      code_url: z.url('code_url 必须是完整 URL').optional(),
      /**
       * 配图：不设上限；第一张即封面；caption 兼作替代文字。
       *
       * 为什么**允许 0 张**（设计稿 §16 B7 的预案，条件已发生）：闭源期刊的论文
       * 拿不到授权转载原图，硬要求「至少一张」等于逼人要么不放这篇、要么破例去
       * 盗图。允许为空之后，这篇论文照常出现在列表与详情页，只是没有封面。
       *
       * 放开这一条**不削弱**图片防线：路径写错仍然构建失败（`image()` 找不到文件
       * 就报 ImageNotFound），图注空也仍然构建失败。少掉的只是「这张纸必须配图」
       * 这条编辑品味。
       */
      figures: z
        .array(
          z.object({
            src: image(),
            caption: z.string().min(1, '图注不能为空——它同时是图片的替代文字'),
          }),
        )
        .default([]),
    }),
});

/**
 * 项目：一个文件夹 = 一个项目，截图放在同目录。
 *
 * 字段契约见设计稿 §5.2。这里只管结构不变量：必填缺失、日期不完整、
 * 技术栈为空、没有截图、替代文字为空都构建失败；`repo` / `demo` 不填是合法的，
 * 模板会把对应链接整项省掉，而不是渲染一个空链接。
 */
const projects = defineCollection({
  loader: glob({ base: './src/content/projects', pattern: '**/index.md' }),
  schema: ({ image }) =>
    z.object({
      /** URL 段，发布后不可变；必须等于所在目录名（由预检保证）。 */
      slug,
      name: z.string().trim().min(1, 'name 不能为空'),
      /** 首页与列表页只显示这一句，缺了无法排版。 */
      summary: z.string().trim().min(1, 'summary 不能为空——列表页与首页只显示这一句'),
      /** 排序依据 + 列表显示；必须带日。 */
      date: fullDate,
      /** 详情页技术栈行；元素写产品原名大小写。 */
      stack: z
        .array(z.string().trim().min(1, 'stack 的每一项都不能为空'))
        .min(1, 'stack 至少要有 1 项——技术栈是详情页的一行，空数组等于没填'),
      /** 第一张即封面，详情页按填写顺序全列；alt 兼作替代文字。 */
      shots: z
        .array(
          z.object({
            src: image(),
            alt: z.string().trim().min(1, '截图替代文字不能为空——它同时是图片的 alt'),
          }),
        )
        .min(1, 'shots 至少要有 1 张截图——第一张作封面，一张都没有就取不到封面'),
      /** 有仓库时渲染链接；不填合法，整项不出现。 */
      repo: z.url('repo 必须是完整 URL，例如 https://github.com/zwxdogs/desktop-todo').optional(),
      /** 有演示地址时渲染链接；不填合法，整项不出现。 */
      demo: z.url('demo 必须是完整 URL，例如 https://demo.example.com').optional(),
    }),
});

/**
 * 分享：字段契约是四个集合里最简的一个，**只有 slug / title / date / 正文**。
 *
 * 三条字段的缺席是刻意的，每一条都有一个具体的理由（设计稿 §5.3）：
 *
 * - **不设 `summary`**：摘要只在需要时从正文首段自动截取（`lib/excerpt.ts`），
 *   而且只用于 `<meta name="description">`。首页与列表页只显示「标题 + 日期」，
 *   不显示摘要——这正是「不设 summary」能成立的前提。
 * - **不设 `tags`**：标签的价值在能聚合，而站内明确不做标签归档页。只贴标签不给
 *   归档入口，等于给读者一个点不动的线索。
 * - **不设 `draft`**：内容在仓库里、提交即发布；真要留着不发，就不要提交。
 *
 * 正文不属于 schema 能校验的范围（glob loader 给的 body 不过 schema），
 * 「正文非空」由 `lib/notes-preflight.ts` 显式断言——设计稿 §16 D2。
 *
 * 末尾的 `.strict()` 是本票的一处施工裁定，理由不是洁癖：验收判据要求
 * 「分享不设摘要 / 标签 / 草稿字段」，而 zod 默认是**静默剥掉**未声明的键——
 * 作者写了 `summary:` 或 `draft: true`，构建全绿、页面上什么都不发生。
 * 那正是本 effort 要堵死的「写错不报错」，也让「不设」这三个字无从验证。
 * 严格模式把多写的字段变成一条点名报错的构建失败。
 */
const notes = defineCollection({
  loader: glob({ base: './src/content/notes', pattern: '**/index.md' }),
  schema: z
    .object({
      /** URL 段，发布后不可变；必须等于所在目录名（由预检保证）。 */
      slug,
      title: z.string().trim().min(1, 'title 不能为空——它是列表页与详情页唯一的标题'),
      /** 排序依据 + 列表显示；必须带日，理由见 §5.5 与 `fullDate` 的注释。 */
      date: fullDate,
    })
    .strict(),
});

/**
 * 个人介绍：单条目集合，**整个站点只有这一条**。
 *
 * 为什么不是 `src/consts.ts` 里的常量：改自我介绍要改 TypeScript 在语义上是错的，
 * 而且 TS 常量拿不到 schema 校验——邮箱写错、URL 少 `https://` 页面照样生成，坏在浏览器里。
 * 这条取舍是本项目的设计决定，官方对「站点级单例数据放哪」没有条款（设计稿 §5.4）。
 *
 * ⚠️ 单条目集合的条目身份有个坑（**只在不写 `slug` 时成立**）：`base` 直接指向
 * `src/content/profile` 时，自动生成的 `entry.id` 是 `"index"` 而不是 `"profile"`——
 * 源码里 `/\/index$/` 要求 index 前面还有路径段。而 frontmatter 里写 `slug` 会**覆盖**
 * 自动生成的 id（§6.3），所以本文件里那行 `slug: profile` 同时起两个作用：
 * 钉死条目身份，并让 `entry.id` 也变成 `profile`。**删掉它，两者一起坏**。
 *
 * 取条目走 `lib/collections.ts` 的 `getProfile()`。它不靠 id 认条目，认的是
 * 「集合里唯一这一条」——所以「作者忘了写 slug」这件事由下面的 `z.literal` 拦，
 * 而不是由取数那一侧静默变成空白。
 *
 * 正文（自我介绍）不在 schema 的校验范围里，由 `lib/profile-preflight.ts` 断言非空。
 */
const profile = defineCollection({
  loader: glob({ base: './src/content/profile', pattern: '**/index.md' }),
  schema: z.object({
    /** 字面量，钉死条目身份：写别的、不写，都构建失败。 */
    slug: z.literal('profile'),
    /** 页面上你的名字。 */
    name: z.string().trim().min(1, 'name 不能为空——它是首页最上面那一行'),
    /**
     * 邮箱是**必填**：三项联系方式里只有它一定会有，缺了联系方式栏就没有意义。
     * 用 `z.email()` 而不是 `z.string().email()`：zod 4 里前者是正规写法，后者只是别名。
     */
    email: z.email('email 必须是合法邮箱地址，例如 wenxuan@example.com'),
    /** 有就渲染，没有**整项不出现**——不渲染空链接，也不灰化（设计稿 §5.4）。 */
    github: z.url('github 必须是完整 URL').optional(),
    /** 与 `github` 同规则。 */
    scholar: z.url('scholar 必须是完整 URL').optional(),
  }),
});

export const collections = { papers, projects, notes, profile };
