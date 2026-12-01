#!/usr/bin/env node
/**
 * `npm run verify`——一条命令回答「站点还健康吗」。
 *
 * 它自己先跑 `npm run build`，然后在 `dist/` 上做 9 条断言。**不需要你手动先构建。**
 *
 * 为什么手写、不引测试框架：这 9 条断言都不需要框架（没有 describe/it/assert 的
 * 额外语义，只是「跑进程、读文件、比字符串」），多一个常驻依赖就多一处要维护的东西。
 * 设计稿 §14.1 把这条定成施工约束，不是个人偏好。
 *
 * 两条贯穿全脚本的判据，都是踩过坑总结出来的：
 *
 * 1. **构建失败不看具体退出码，只看是不是非零。** 本机实测同一个仓库的构建失败
 *    退出码是 `3221226505`（0xC0000409），不是 1；早前撞重复 slug 那次是
 *    `-1073740791`。写死「等于 1」会在真出故障时判绿。
 * 2. **警告按白名单模式匹配，不按条数。** 空集合那两类警告的条数会随「这次构建里
 *    哪些页面取了数」「仓库里有哪些集合还是空的」变化（设计稿 §17 为 profile 从空
 *    变成非空踩过一次）。按条数写成的断言会随页面数量变化而误报，而误报的白名单
 *    等于没有白名单。白名单是实体文件 `scripts/warnings-whitelist.json`，理由与
 *    条目写在那个文件里——不写成这里的一句约定，是因为约定会漂移、文件不会。
 *
 * 断言清单见 `docs/design/站点设计稿.md` §14.1，两处必须逐条对得上。
 *
 * 用法：`npm run verify`
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withVerifyLock } from './verify-lock.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const CONTENT = join(ROOT, 'src', 'content');
const WHITELIST_FILE = join(ROOT, 'scripts', 'warnings-whitelist.json');

/**
 * 页面里 `<img>` 数量的下限（设计稿 §14.1 断言八）。
 *
 * 为什么是 4：这是**内容决定的**门槛，不是随手取的数字。骨架期的账是这样：
 *
 * - 源图一共 **3 张**：`mhd-mixed-convection-dcll-blanket` 2 张原图，
 *   `desktop-todo` 1 张截图。第二篇论文 `reverse-buoyancy-pbli-dcll-blanket`
 *   是闭源期刊，拿不到转载授权，按 §0.5 修正 4 允许 0 张图。
 * - 产物里 `<img>` 一共 **7 个**：首页取三栏封面（论文 2 + 项目 1）、
 *   两张列表页各 1（论文列表取每篇的封面，闭源那篇无图不占位）、
 *   论文详情页 2、项目详情页 1。
 *
 * 所以 4 落在「7 个实际产物」和「3 张源图」之间：它不假设某个页面渲染几次，
 * 只要求页面里确实还有图。**这是下限不是等号**——内容变多时它只增不减。
 *
 * 图片真的消失时（源文件被误删、`figures` 被清空），这个下限会立刻跌破。
 */
const MIN_IMAGES = 4;

/**
 * 断言清单。**这是唯一一处定义「一共几条」的地方**。
 *
 * 编号不是按运行顺序排的：断言六（往返验证）必须最后跑（它自己要构建两次、会把
 * `dist/` 整个重建），其余六条按自然顺序跑。所以这里存的是编号与标题，运行顺序
 * 由主流程那一串 `assertion()` 调用决定。
 *
 * 加第 10 条断言时要改的只有两处：这个数组，以及主流程里加一次 `assertion()` 调用。
 * 进度前缀 `[n/TOTAL]`、汇总的遍历、失败文案里的条数全部由这里推出来。
 */
const ASSERTIONS = [
  { number: 1, title: '构建退出码非零即失败（不断言具体是 1）' },
  { number: 2, title: '构建输出里不出现 [ERROR]' },
  { number: 3, title: '警告走白名单（空集合那两条放行，其余一律失败）' },
  { number: 4, title: '各条路由对应的产物文件逐个存在' },
  {
    number: 5,
    title: 'dist/notes/ 的详情目录与磁盘上的分享条目一一对应（0 条时一个都不许有）',
  },
  { number: 6, title: '分享详情页往返验证通过（塞入 → 断言真实标题进产物 → 删除 → 再构建干净）' },
  { number: 7, title: '扫描全部产物的链接与资源引用，逐个断言目标存在' },
  { number: 8, title: `页面里的图片数量达到下限（≥ ${MIN_IMAGES}），且引用的源文件存在于内容目录` },
  {
    number: 9,
    title: '产物里出现的每个字符都在自托管字体的字符集里（缺字就报出是哪几个字）',
  },
];

const TOTAL = ASSERTIONS.length;

/** 按编号查标题，保证 `assertion()` 的标题与清单是同一条，不会两处各写一遍。 */
function titleOf(number) {
  const found = ASSERTIONS.find((entry) => entry.number === number);
  if (!found) throw new Error(`verify.mjs 自身有 bug：断言 ${number} 不在 ASSERTIONS 清单里。`);
  return found.title;
}

const problemsByAssertion = new Map();
let currentAssertion = null;

/** 开一条断言。所有 `check()` 的结果都记到这条断言名下。 */
function assertion(number) {
  currentAssertion = { number, title: titleOf(number), problems: [] };
  problemsByAssertion.set(number, currentAssertion);
  console.log(`[${number}/${TOTAL}] ${currentAssertion.title} … 执行中`);
  return currentAssertion;
}

/**
 * 收下一条失败，不中断——一次跑完把该报的都报出来。
 *
 * `currentAssertion` 为 `null` 时**不能静默丢弃**：那说明某处 `check()` 被调在
 * `assertion()` 之外，是脚本自己的 bug。丢掉它的后果是「有一条检查其实没跑，
 * 而汇总里报全绿」——正好是这个脚本存在的反面。所以这里直接抛。
 */
function check(ok, message) {
  if (currentAssertion === null) {
    throw new Error(`verify.mjs 自身有 bug：check() 被调在 assertion() 之外。详情：${message}`);
  }
  if (!ok) currentAssertion.problems.push(message);
  return ok;
}

/** 去掉 ANSI 颜色码：输出被管道接住时通常没有，但重定向到文件时可能有。 */
function stripAnsi(text) {
  return text.replace(/\u001B\[[0-9;]*m/g, '');
}

/**
 * 跑一次构建，返回 `{ status, output }`。
 *
 * `npm notice run …` 那几行是 npm 自己的噪声（Windows 上还会以 stderr 的形式夹在
 * 输出中间），解析前先滤掉，否则它们会把日志行的顺序与位置判断搞乱。
 */
function runBuild() {
  const result = spawnSync('npm run build', { cwd: ROOT, shell: true, encoding: 'utf8' });
  const raw = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const output = stripAnsi(raw)
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('npm notice'))
    .join('\n');
  return { status: result.status, output };
}

/** 递归列出目录下的全部文件；目录不存在时返回空数组。 */
function walkFiles(directory, collected = []) {
  if (!existsSync(directory)) return collected;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) walkFiles(full, collected);
    else collected.push(full);
  }
  return collected;
}

/** 相对于仓库根的路径，报错时用它指路（绝对路径太长，读起来全是盘符）。 */
function relative(full) {
  return full.startsWith(ROOT) ? full.slice(ROOT.length + 1).replace(/\\/g, '/') : full;
}

/**
 * 磁盘上有哪些内容目录。
 *
 * 读磁盘、不读 `getCollection()`：集合为空时它返回 `[]`，撞 slug 时它只剩一条
 * （data store 以 slug 作键），两种情况下「数集合里的条目」都数不出真相。
 * 这条与 `lib/collection-preflight.ts` 是同一个理由，设计稿 §0.5 修正 5。
 */
function contentDirectories(collection) {
  const directory = join(CONTENT, collection);
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();
}

/** 某个产物目录下的详情子目录名（例如 `dist/notes/` 下的 `<slug>/`）。 */
function detailDirectories(productDirectory) {
  if (!existsSync(productDirectory)) return [];
  return readdirSync(productDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

// ────────────────────────────── 主流程 ──────────────────────────────

/*
 * 整段主流程都包在锁里，因为并发运行的危害正是「读盘与写盘交错」那一段。
 *
 * 锁由 `verify-lock.mjs` 提供——`npm run verify:notes` 也用它，理由写在那个文件里
 * （它才是探针目录的主人，只锁住 `verify` 等于没锁）。
 */
withVerifyLock(() => {
  /**
   * 先清掉 `dist/`：断言四、五判的是「这次构建产出了什么」，留着上一次的产物会让
   * 一个已经删掉的内容目录继续在断言里「存在」。`.astro/` 缓存保留——它只是加速，
   * 不影响产物清单。
   *
   * ⚠️ 这一步**不能**清 `/src/content/notes/` 下的探针：那是断言六正在用的临时条目，
   * 不是产物。探针由 `notes-roundtrip.mjs` 自己负责清理（它在 `finally` 里删）。
   */
  rmSync(DIST, { recursive: true, force: true });

  console.log('正在构建（npm run build）…\n');
  const build = runBuild();

  // ── 断言一：构建退出码非零即失败 ──────────────────────────────────
  assertion(1);
  const buildOk = check(
    build.status === 0,
    `构建退出码是 ${build.status}（非零即失败；本机实测失败时可能是 3221226505 这类值，` +
      `所以脚本只判「是不是非零」，不判「等于 1」）。\n${indent(build.output)}`,
  );

  /*
   * 构建失败就到此为止，不往下跑。
   *
   * 这不是为了省事，是为了**不把根因淹掉**：断言四、五、七、八全都读 `dist/`，
   * 构建一失败它们必然跟着红，于是输出里会出现「0 张图片，低于下限 4」「dist/ 里
   * 一个 html 都没有」这类**衍生症状**。读的人会先去查图片、查输出目录，而真正的
   * 原因（比如某篇论文漏了必填字段）只出现在断言一的那段构建日志里。
   *
   * 反向实测确认过这个失败形态：注入「论文漏 title_en」时，不断言短路的话会有
   * 五条断言同时变红，其中四条是假的。一条故障只该有一条断言在说话。
   *
   * 断言二、三读的是构建日志，本来在失败时也有内容——但断言一失败时已经把整段日志
   * 原样打印出来了，再让它们基于半截日志下判断只会添乱。
   */
  if (!buildOk) {
    // 只有断言一有名有姓，其余七条连执行都没有，所以这里直接收场。
    // `process.exit()` 会触发锁模块注册的 `process.on('exit')`，锁照放。
    process.exit(report() > 0 ? 1 : 0);
  }

  // ── 断言二：构建输出无错误级别日志 ────────────────────────────────
  assertion(2);
  const errorLines = build.output.split(/\r?\n/).filter((line) => line.includes('[ERROR]'));
  check(
    errorLines.length === 0,
    `构建输出里出现了 ${errorLines.length} 行 [ERROR]：\n${indent(errorLines.join('\n'))}`,
  );

  // ── 断言三：警告走白名单 ──────────────────────────────────────────
  assertion(3);
  checkWarnings(build.output);

  // ── 断言四：路由产物逐个存在 ──────────────────────────────────────
  assertion(4);
  checkRouteProducts();

  // ── 断言五：分享目录下不该有凭空生成的详情页 ──────────────────────
  assertion(5);
  checkNotesDetailDirectories();

  // ── 断言七：内部断链 ──────────────────────────────────────────────
  assertion(7);
  checkLinks();

  // ── 断言八：图片 ──────────────────────────────────────────────────
  assertion(8);
  checkImages();

  // ── 断言九：字体覆盖 ──────────────────────────────────────────────
  assertion(9);
  checkFontCoverage();

  // ── 断言六：分享详情页往返验证 ────────────────────────────────────
  //
  // 放在最后跑：它自己要构建两次（塞入探针一次、删掉探针再一次），会把 `dist/`
  // 整个重建。前面几条断言只读 `dist/`，所以必须先跑完再让它动产物。
  assertion(6);
  runNotesRoundtrip();
});

// ────────────────────────────── 汇总 ──────────────────────────────

/**
 * 打印全部断言的结果，返回没过的那几条的数量。
 *
 * 抽成函数是因为有两条出路：构建失败时提前收场（只报断言一），构建成功时跑完
 * 全部再收场。两条出路必须用同一套汇总，否则「提前收场」那次的输出会长得不一样。
 */
function report() {
  console.log('');
  let failed = 0;
  // 按编号顺序报，不按运行顺序——断言六是最后跑的，但它该在自己那一行出现。
  for (const { number, title } of ASSERTIONS) {
    const record = problemsByAssertion.get(number);
    if (!record) {
      console.log(`  – 断言${number}：未执行（构建失败，后续断言无意义）`);
      continue;
    }
    if (record.problems.length === 0) {
      console.log(`  ✓ 断言${number}：${title}`);
    } else {
      failed += 1;
      console.log(`  ✗ 断言${number}：${title}`);
      for (const problem of record.problems) console.log(indent(problem, '      '));
    }
  }

  if (failed > 0) {
    console.error(`\n[npm run verify] 失败：${TOTAL} 条断言里有 ${failed} 条没过。`);
  } else {
    console.log(`\n[npm run verify] 通过：${TOTAL} 条断言全绿。`);
  }
  return failed;
}

// 退出码只判「是不是非零」，与断言一对待构建退出码的口径一致——0 与非 0 是
// 唯一有契约的东西，具体是几由运行时决定。
if (report() > 0) process.exitCode = 1;

// ────────────────────────────── 各条断言 ──────────────────────────────

/**
 * 断言三：把构建输出里的每一条 `[WARN]` 拿去比白名单。
 *
 * 三条规则（与 `scripts/warnings-whitelist.json` 里的 `$comment` 逐字对应）：
 *   1. `forbidden` 先查，命中就失败，不论它是否也命中 `allowed`；
 *   2. 每一条真实出现的 `[WARN]` 必须命中至少一条 `allowed`；
 *   3. `allowed` 里没被用到的条目**不算失败**——集合一非空，对应警告自然消失，
 *      白名单不该因此反过来把脚本弄红。
 */
function checkWarnings(output) {
  const whitelist = JSON.parse(readFileSync(WHITELIST_FILE, 'utf8'));
  const warnings = parseWarnings(output);

  // 一条警告都没有：合法。空集合一旦填上内容，警告就全消失了。
  if (warnings.length === 0) return;

  for (const warning of warnings) {
    const forbidden = whitelist.forbidden.find((rule) => matches(rule, warning));
    if (forbidden) {
      check(
        false,
        `出现了白名单明确禁止的警告（${forbidden.id}）：\n${indent(warning.raw, '    ')}\n` +
          indent(`为什么禁止：${forbidden.reason}`, '    '),
      );
    }
  }

  for (const warning of warnings) {
    const allowed = whitelist.allowed.some((rule) => matches(rule, warning));
    if (!allowed) {
      check(
        false,
        `出现了一条不在白名单里的警告：\n${indent(warning.raw, '    ')}\n` +
          indent(
            '要么修掉它，要么在 scripts/warnings-whitelist.json 的 allowed 里补一条带理由的规则' +
              '（按模式匹配，别写条数——条数会随页面数变化）。',
            '    ',
          ),
      );
    }
  }
}

/**
 * 从构建输出里挑出全部 `[WARN]` 行，拆成 `{ label, message, raw }`。
 *
 * Astro 的日志前缀是 `时间 [WARN] [标签] 消息`，标签可能没有（`logger.warn(null, …)`）。
 * 多行警告（比如「被跳过的文件」列表）的续行不带前缀，这里不解析它们——只判
 * 带前缀的那一行就够定位。
 */
function parseWarnings(output) {
  const pattern = /^\s*\d{2}:\d{2}:\d{2}\s+\[WARN\]\s+(?:\[([^\]]+)\]\s+)?(.*)$/;
  const warnings = [];
  for (const line of output.split(/\r?\n/)) {
    const match = pattern.exec(line);
    if (match) warnings.push({ label: match[1], message: match[2], raw: line.trim() });
  }
  return warnings;
}

function matches(rule, warning) {
  if (rule.match.label !== undefined && rule.match.label !== warning.label) return false;
  return warning.message.includes(rule.match.text);
}

/**
 * 断言四：每条路由该产出的文件在不在。
 *
 * 拆成两半，因为 8 条路由里有一条在当前内容状态下**一个产物文件都没有**：
 *
 * - **固定产物**：首页、三张列表页、404。它们与内容条数无关，任何时候都该有。
 * - **按目录推导的详情页**：磁盘上有几个内容目录，产物里就该有几个 `<slug>/index.html`。
 *   读磁盘而不是读集合的理由同 `contentDirectories()`。
 *
 * `/notes/<slug>/`（第 8 条路由）在分享为 0 条时产出 0 个文件，这时**由断言六负责**
 * ——往返验证会真的塞一条进去，证明这个模板没写错。设计稿 §14.1 把这条分工写明了。
 */
function checkRouteProducts() {
  const fixed = [
    ['/', 'index.html'],
    ['/papers/', 'papers/index.html'],
    ['/projects/', 'projects/index.html'],
    ['/notes/', 'notes/index.html'],
    ['/404.html', '404.html'],
  ];

  for (const [route, product] of fixed) {
    const full = join(DIST, product);
    check(
      existsSync(full) && statSync(full).isFile(),
      `路由 ${route} 没有产出文件：缺少 ${relative(full)}。路由没生成，或构建提前退出了。`,
    );
  }

  for (const collection of ['papers', 'projects', 'notes']) {
    for (const slug of contentDirectories(collection)) {
      const full = join(DIST, collection, slug, 'index.html');
      check(
        existsSync(full) && statSync(full).isFile(),
        `内容目录 src/content/${collection}/${slug}/ 存在，但缺少详情页产物 ${relative(full)}。` +
          `详情页的 getStaticPaths() 没有把它列出来。`,
      );
    }
  }
}

/**
 * 断言五：`dist/notes/` 下的详情目录必须与磁盘上的分享条目**一一对应**。
 *
 * 设计稿 §14.1 原文是「0 条内容时不该生成详情子目录」，这里写成更一般的形态
 * （集合相等），因为字面写法在作者加进第一篇分享之后就会误报——而那正是这个项目
 * 反复踩过的坑：`verify:notes` 里曾经写过「只查 roundtrip- 前缀」，§17 里曾经
 * 把「profile 的警告」写进白名单，两者都是「把某一时刻的状态写成永久判据」。
 *
 * 分享为 0 条时（骨架期的状态），这个集合相等退化成「一个详情目录都不许有」，
 * 与设计稿原文完全一致；一旦有了内容，它自动变成「有几个条目就有几个目录」。
 */
function checkNotesDetailDirectories() {
  const onDisk = contentDirectories('notes');
  const products = detailDirectories(join(DIST, 'notes'));

  const phantom = products.filter((slug) => !onDisk.includes(slug));
  check(
    phantom.length === 0,
    `dist/notes/ 下出现了没有内容来源的详情目录：${phantom.join('、')}。` +
      `分享为 ${onDisk.length} 条，产物里却有 ${products.length} 个详情目录。`,
  );

  const missing = onDisk.filter((slug) => !products.includes(slug));
  check(
    missing.length === 0,
    `磁盘上有 ${missing.length} 条分享没有对应的详情页：${missing.join('、')}。`,
  );
}

/**
 * 断言七：内部断链。
 *
 * 扫全部 `dist/**\/*.html` 的 `href` / `src`，逐个断言目标文件存在。外部链接
 * （`https:` / `mailto:` 之类）、纯锚点（`#foo`）不检查——后者指同一页里的位置，
 * 没有文件可查。
 *
 * **只判「目标文件在不在」，不判「URL 好不好看」**：尾斜杠的唯一形态由托管平台
 * 决定，Astro 管不了（设计稿 §16 A1 已把这条移交出去）。所以 `/papers/` 与
 * `/papers` 都能解析到 `dist/papers/index.html` 就算通过，不在这里挑写法。
 */
function checkLinks() {
  const pages = walkFiles(DIST).filter((file) => file.endsWith('.html'));
  check(pages.length > 0, 'dist/ 里一个 html 都没有——构建没跑完，或输出目录不对。');

  const broken = [];
  for (const page of pages) {
    const html = readFileSync(page, 'utf8');
    for (const match of html.matchAll(/\b(href|src)="([^"]*)"/g)) {
      const [, attribute, rawValue] = match;
      const verdict = locateReference(rawValue, page);
      if (verdict.kind === 'external') continue;
      if (verdict.kind === 'unresolvable') {
        broken.push(`${relative(page)} 的 ${attribute}="${rawValue}" 解析不出目标路径`);
      } else if (verdict.kind === 'missing') {
        broken.push(
          `${relative(page)} 的 ${attribute}="${rawValue}" 指向不存在的文件（试过 ${verdict.tried
            .map((candidate) => relative(candidate))
            .join('、')}）`,
        );
      }
    }

    // 页内锚点：`href="#foo"` 要真有 id="foo"。这类断链不会被「文件存在」发现。
    for (const match of html.matchAll(/href="#([^"]+)"/g)) {
      const id = match[1];
      const hasId = new RegExp(`\\b(id|name)="${escapeRegExp(id)}"`).test(html);
      check(hasId, `${relative(page)} 里的锚点 #${id} 没有对应的 id，链接点不动。`);
    }
  }

  check(
    broken.length === 0,
    `发现 ${broken.length} 处内部断链：\n${indent(broken.join('\n'), '    ')}`,
  );
}

/**
 * 断言八：图片。
 *
 * 三件事：
 *   a. 产物里 `<img>` 总数达到下限——图被误删、`figures` 被清空时这条会跌破；
 *   b. 每个 `<img src>` 指向的文件真的在 `dist/` 里（图裂了）；
 *   c. **内容目录里的源图真的在磁盘上**——读 frontmatter 的 `src: ./x.webp` 去查。
 *
 * 第 c 条与构建是重复的（`image()` 找不到文件就 `ImageNotFound`），留着它是因为
 * 上游行为可能变：设计稿 §16 B7 已经出现过一次「`.default([])` 之后约束的强度变了」。
 * 那时断言一（构建成功）就不再等于「源图都在」，而这条仍然成立。它是廉价的一道旁路。
 */
function checkImages() {
  const pages = walkFiles(DIST).filter((file) => file.endsWith('.html'));

  let total = 0;
  const missingBuilt = [];
  for (const page of pages) {
    const html = readFileSync(page, 'utf8');
    for (const match of html.matchAll(/<img\s[^>]*>/g)) {
      total += 1;
      const src = /\bsrc="([^"]*)"/.exec(match[0]);
      if (!src) {
        missingBuilt.push(`${relative(page)} 里有一个 <img> 没有 src`);
        continue;
      }
      const verdict = locateReference(src[1], page);
      if (verdict.kind === 'missing') {
        missingBuilt.push(`${relative(page)} 的 <img src="${src[1]}"> 找不到文件（图裂了）`);
      } else if (verdict.kind === 'unresolvable') {
        missingBuilt.push(`${relative(page)} 的 <img src="${src[1]}"> 解析不出目标路径`);
      }
    }
  }

  check(
    total >= MIN_IMAGES,
    `产物里的 <img> 一共只有 ${total} 个，低于下限 ${MIN_IMAGES}。` +
      `骨架期该有 4 张源图（两篇论文 3 张 + 一个项目 1 张），图被删了或 figures 被清空了。`,
  );
  check(missingBuilt.length === 0, `图片引用坏了 ${missingBuilt.length} 处：\n${indent(missingBuilt.join('\n'), '    ')}`);

  // c. 内容目录里的源图
  const missingSources = [];
  for (const collection of ['papers', 'projects']) {
    for (const slug of contentDirectories(collection)) {
      const entryFile = join(CONTENT, collection, slug, 'index.md');
      if (!existsSync(entryFile)) continue;
      for (const source of referencedImageSources(readFileSync(entryFile, 'utf8'))) {
        const full = join(dirname(entryFile), source);
        if (!isFile(full)) {
          missingSources.push(`src/content/${collection}/${slug}/index.md 引用了 ./${source}，文件不在`);
        }
      }
    }
  }
  check(
    missingSources.length === 0,
    `内容目录里的源图对不上 ${missingSources.length} 处：\n${indent(missingSources.join('\n'), '    ')}`,
  );
}

/**
 * 断言九：字体覆盖。
 *
 * 站点用的是**自托管的子集字体**（约 208 KB，只含站内出现过的 927 个字符），
 * 换来的代价是：内容里新增一个「字体里没有的字」，那个字就会掉回系统字体，
 * 在同一行里以另一种字形出现 —— 肉眼能看出来，但构建不会报错。
 * 这条断言就是那个代价的看门人。
 *
 * 做法：把 `dist/` 里全部 `.html` / `.css` / `.js` 的字符收集起来，逐个比对
 * `src/assets/fonts/subset-manifest.json` 里的字符集。缺字时**把缺的字直接打出来** ——
 * 「有 3 个字缺失」这种话没法修，`氚 焓 熵` 才能。
 *
 * 为什么扫产物而不是扫 `src/`：产物才是访客真正下载的东西。Astro 会把模板里的
 * 字面量搬进 HTML，Vite 会把样式里的 `content: "·"` 搬进 CSS —— 扫源码会漏掉
 * 由构建生成的那部分，也会把注释里的字算进去（注释根本不渲染，白白撑大字体）。
 *
 * 补字的唯一做法是重跑 `npm run font:build`。
 */
function checkFontCoverage() {
  const MANIFEST = join(ROOT, 'src', 'assets', 'fonts', 'subset-manifest.json');
  const FONT = join(ROOT, 'src', 'assets', 'fonts', 'noto-sans-sc-subset.woff2');

  if (!existsSync(MANIFEST)) {
    check(false, `找不到字体清单 ${relative(MANIFEST)}。先跑一次 npm run font:build。`);
    return;
  }
  check(
    existsSync(FONT),
    `字体文件 ${relative(FONT)} 不在。@font-face 会指向一个 404，全站掉回系统字体。`,
  );

  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const available = new Set(manifest.characters);

  // 清单本身要能对上字体文件：清单是手改不了的吗？不是，所以核一次指纹。
  if (existsSync(FONT)) {
    const digest = createHash('sha256').update(readFileSync(FONT)).digest('hex');
    check(
      digest === manifest.sha256,
      `字体文件与清单对不上（字体 ${digest.slice(0, 12)}… / 清单 ${
        manifest.sha256?.slice(0, 12) ?? '缺失'
      }…）。有人手改过其中一个，重跑 npm run font:build。`,
    );
  }

  const artifacts = walkFiles(DIST).filter((file) => /\.(html|css|js)$/.test(file));
  check(artifacts.length > 0, 'dist/ 里没有 html/css/js —— 构建没跑完，断言九无从检查。');

  /** 每个缺失字符 → 它第一次出现在哪个产物里（修的时候要知道去哪儿找）。 */
  const missing = new Map();
  for (const artifact of artifacts) {
    let text = readFileSync(artifact, 'utf8');
    if (artifact.endsWith('.html')) {
      // 脚本与样式里的字不直接显示给访客：<head> 里的内联主题脚本是给浏览器读的，
      // 字体只需要覆盖**看得见**的文字。注释同理，先剥掉再比对。
      text = text
        .replace(/<script\b[\s\S]*?<\/script>/gi, '')
        .replace(/<style\b[\s\S]*?<\/style>/gi, '')
        .replace(/<!--[\s\S]*?-->/g, '');
    } else if (artifact.endsWith('.js')) {
      // 打包后的 JS 只有主题切换脚本，里面没有一个汉字会渲染到页面上。
      continue;
    } else {
      text = text.replace(/\/\*[\s\S]*?\*\//g, '');
    }

    for (const character of text) {
      if (character.codePointAt(0) < 0x80) continue; // ASCII 全在字体里，跳过省时间
      if (available.has(character) || missing.has(character)) continue;
      missing.set(character, relative(artifact));
    }
  }

  if (missing.size > 0) {
    const detail = [...missing.entries()]
      .map(([character, where]) => `「${character}」U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} ← ${where}`)
      .join('\n');
    check(
      false,
      `产物里有 ${missing.size} 个字符不在字体子集里（它们会掉回系统字体，字形与其余文字不一致）：\n` +
        indent(detail, '    ') +
        '\n' +
        indent('修法：npm run font:build（会重新扫内容、重新子集化）。', '    '),
    );
  }
}

/** 断言六：复用已落地的往返脚本，不另写一份（设计稿 §14.1 的明确要求）。 */
function runNotesRoundtrip() {
  // 不传 `shell: true`：参数是固定字面量、路径里也没有空格，走 shell 只会多一层
  // 引号转义（Node 会对「shell + args」发弃用警告，理由正是那条路不安全）。
  const result = spawnSync(process.execPath, ['scripts/notes-roundtrip.mjs'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  check(
    result.status === 0,
    `往返验证失败（退出码 ${result.status}）。分享详情页模板写错了，或者探针没被删干净。\n` +
      indent(output, '    '),
  );
}

// ────────────────────────────── 小工具 ──────────────────────────────

/**
 * 这条引用要不要当内部链接查。
 *
 * 只要带 scheme（`https:` / `mailto:` / `data:` …）或者是协议相对的 `//host`
 * 就是外部目标，本站管不着它存不存在。纯锚点 `#foo` 单独由页内锚点检查处理。
 */
function isInternalReference(value) {
  if (value === '' || value.startsWith('#')) return false;
  if (value.startsWith('//')) return false;
  return !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value);
}

/**
 * 对一条引用下判断：它是外部的、解析不出、还是指向一个不存在的文件。
 *
 * 断言七（断链）与断言八（图片）都要做同一件事——「取引用、解码实体、判是否站内、
 * 解析成候选路径、看有没有一个真的存在」。两处各写一遍迟早分叉，而且分叉的方式
 * 会很难看：一边把 `&amp;` 解了、另一边没解，于是同一个链接在两条断言下得出不同结论。
 * 所以收成这一个函数，两个调用点只负责把结论翻译成各自的报错措辞。
 *
 * 返回 `{ kind }`：
 * - `external`：带 scheme（`https:` / `mailto:` …）、协议相对、纯锚点或空串——本站管不着；
 * - `exists`：候选路径里至少有一个是真的文件；
 * - `missing`：解析得出路径，但一个都不存在（带 `tried`，报错时列出来）；
 * - `unresolvable`：连路径都解析不出来（畸形引用）。
 */
function locateReference(rawValue, fromPage) {
  const value = decodeHtmlEntities(rawValue).trim();
  if (!isInternalReference(value)) return { kind: 'external' };

  const candidates = resolveReference(value, fromPage);
  if (candidates === null) return { kind: 'unresolvable' };
  if (candidates.some((candidate) => isFile(candidate))) return { kind: 'exists' };
  return { kind: 'missing', tried: candidates };
}

/**
 * 把一个站内引用解析成「候选文件路径列表」，按静态托管的解析顺序排。
 *
 * 为什么不只试一种：目录式 URL 是 Astro 的默认产物形态（设计稿 §3.2），但站内
 * 链接可能写成 `/papers/` `/papers` `/papers/index.html` 三种形态，而**三种都能
 * 通**——尾斜杠到底怎么规范化由托管平台决定（§16 A1 已移交）。所以这里按
 * 「原样 → `.html` → 目录式」的顺序逐个试，命中一个就算存在。
 *
 * 相对路径（`./x.webp`、`../y/`）以引用所在页面的目录为基准，与浏览器一致。
 */
function resolveReference(value, fromPage) {
  const pathname = value.split('#')[0].split('?')[0];
  if (pathname === '') return null;

  /*
   * 相对路径要**相对产物根**再拼 `dist/`，不能相对绝对磁盘路径。
   *
   * 这里踩过一次：早先写成 `join(relative(dirname(fromPage)), pathname)`，
   * `relative()` 返回的是 `dist/papers/foo/index.html` 这种**含 `dist/` 前缀**的
   * 仓库根相对路径，拼出来的 base 已经带了 `dist/`，最后再 `join(DIST, …)` 就
   * 变成 `dist/dist/papers/foo/…`——相对链接一律误报断链。
   *
   * 当时没暴露，是因为 Astro 产的站内链接全是绝对路径（`/papers/`、`/_astro/…`）。
   * 但只要有人在 Markdown 正文里写一张 `![](../x.webp)`，这条就会开始误报。
   * 所以先剥掉 `dist/` 前缀，让 base 与 `pathname` 处在同一个坐标系（产物根）。
   */
  const productRelativePage = relative(fromPage).replace(/^dist\//, '');
  const absolute = pathname.startsWith('/')
    ? pathname
    : `/${join(dirname(productRelativePage), pathname)}`.replace(/\\/g, '/');

  // 用 URL 归一 `..` 与 `.` 段；base 只是占位，取值不参与结果。
  let normalized;
  try {
    normalized = decodeURIComponent(new URL(absolute, 'http://host').pathname);
  } catch {
    return null;
  }

  const onDisk = join(DIST, normalized);
  if (normalized.endsWith('/')) return [join(onDisk, 'index.html')];

  return [onDisk, `${onDisk}.html`, join(onDisk, 'index.html')];
}

function isFile(path) {
  return existsSync(path) && statSync(path).isFile();
}

/** 从 index.md 的 frontmatter 里取出 `src: ./x.webp` 这类相对图片路径。 */
function referencedImageSources(text) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!frontmatter) return [];
  const sources = [];
  for (const match of frontmatter[1].matchAll(/^\s*(?:-\s*)?src:\s*['"]?\.\/([^'"\s]+)['"]?\s*$/gm)) {
    sources.push(match[1]);
  }
  return sources;
}

/** HTML 里最常见的几个实体。产物里的中文正文不会编码，所以只需要这五个。 */
function decodeHtmlEntities(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function indent(text, prefix = '    ') {
  return text
    .split(/\r?\n/)
    .map((line) => `${prefix}${line}`)
    .join('\n');
}
