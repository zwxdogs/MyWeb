#!/usr/bin/env node
/**
 * 分享详情页的**往返验证**。
 *
 * 为什么需要它（设计稿 §5.3 / §14.1 断言六）：
 *
 * 骨架期分享是空集合，`getStaticPaths()` 返回 `[]`，于是分享详情页的组件函数体
 * （含整个模板）**执行 0 次**——模板写错了，构建也全绿。这不是理论风险，是实测：
 * 本票开工时临时塞一篇文章进去，`dist/notes/` 里只有列表页，详情页一个都没有。
 *
 * 所以「只跑一次构建」证明不了这个模板是对的。唯一手段是让它真的跑一遍：
 *
 *   1. 临时塞入 1 篇分享（内容由本脚本写死，不依赖仓库里的其它内容）；
 *   2. 构建；
 *   3. 断言**该条的真实标题**出现在产物里（标题是写死的字面量，不是从实现反推的）；
 *   4. 断言标题、日期、正文三者的顺序正确，且 Markdown 真的生效；
 *   5. 删除临时条目；
 *   6. 再构建一次，断言「干净」：退出码 0，且产物里没有残留的探针页。
 *
 * 第 6 步不能省：只证明「塞进去能渲染」会漏掉「塞进去之后删不干净」——
 * 那样每次跑验证都会在产物里留下假页面。
 *
 * 期望值全部是**写死的字面量**（标题、日期、正文句子），不从实现里反推。
 * 否则这个脚本会变成同义反复：它靠构造本身就成立，永远不可能与代码不一致。
 *
 * 用法：`node scripts/notes-roundtrip.mjs`
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withVerifyLock } from './verify-lock.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 临时条目的目录。名字带 `roundtrip-` 前缀，一眼看得出它是探针，不是真内容。 */
const PROBE_SLUG = 'roundtrip-probe';
const PROBE_DIR = join(ROOT, 'src', 'content', 'notes', PROBE_SLUG);
const PROBE_FILE = join(PROBE_DIR, 'index.md');
const PROBE_PAGE = join(ROOT, 'dist', 'notes', PROBE_SLUG, 'index.html');
const NOTES_DIST = join(ROOT, 'dist', 'notes');

/**
 * 探针条目的内容。三个期望值是**字面量**，与下面的断言逐字对应：
 * - 标题里带不常见的词（「往返」「临时」），避免与仓库里任何真内容撞上；
 * - 日期用 2001-02-03：远早于本项目任何内容，排序上不会与真内容混淆；
 * - 正文用一句话 + 一处 Markdown 强调，用来顺带确认 Markdown 真的被渲染。
 */
const PROBE_TITLE = '往返验证临时标题甲';
const PROBE_DATE = '2001-02-03';
/**
 * 正文的**无标记前缀**，只用来定位「正文区在哪」。
 *
 * 不能拿整句当锚点：正文里的 `**一段正文**` 渲染成 `<strong>一段正文</strong>`，
 * 整句在 HTML 里根本不连续。这段前缀不含任何标记，所以在产物里必然连续出现。
 */
const PROBE_BODY_TEXT = '这是往返验证临时塞进来的';

const PROBE_SOURCE = `---
slug: ${PROBE_SLUG}
title: ${PROBE_TITLE}
date: ${PROBE_DATE}
---

这是往返验证临时塞进来的 **一段正文**。
`;

const problems = [];

/** 收下一条失败，不中断——一次跑完把该报的都报出来。 */
function check(ok, message) {
  if (!ok) problems.push(message);
  return ok;
}

/** 同步跑一次构建，返回 { status, output }。状态码不假设是 1（失败时实测是负数）。 */
function runBuild() {
  const result = spawnSync('npm run build', {
    cwd: ROOT,
    shell: true,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

/** 取出 `dist/notes/` 下的全部子目录名（详情页目录）。 */
function detailDirectories() {
  if (!existsSync(NOTES_DIST)) return [];
  return readdirSync(NOTES_DIST).filter((name) => statSync(join(NOTES_DIST, name)).isDirectory());
}

/** 清掉临时条目，用在任何一条失败路径与收尾上。 */
function cleanup() {
  if (existsSync(PROBE_DIR)) rmSync(PROBE_DIR, { recursive: true, force: true });
}

let exitCode = 0;

/*
 * 整个往返验证都包在锁里。
 *
 * 这个脚本会构建两次、并临时往 `src/content/notes/` 塞探针，与 `npm run verify`
 * 抢完全同一批资源。锁必须两边共用同一个——见 `scripts/verify-lock.mjs`。
 *
 * 没有锁时撞上过一次：`verify` 读到探针目录但没有对应产物，同时 `verify:notes`
 * 正在删探针，两边都报假失败。
 */
withVerifyLock(() => {
  try {
    console.log('[往返验证] 第一步：确认起点是干净的');
    if (existsSync(PROBE_DIR)) {
      console.log('  清理上一次中断留下的临时条目');
      cleanup();
    }
    check(!existsSync(PROBE_PAGE), '起点不干净：dist/notes/roundtrip-probe/ 已经存在');

    console.log(`[往返验证] 第二步：塞入临时条目「${PROBE_TITLE}」并构建`);
    mkdirSync(PROBE_DIR, { recursive: true });
    writeFileSync(PROBE_FILE, PROBE_SOURCE, 'utf8');
    const withProbe = runBuild();

    console.log('[往返验证] 第三步：断言探针进了产物');
    check(
      withProbe.status === 0,
      `塞入探针后构建失败（退出码 ${withProbe.status}）——分享详情页模板可能写错了。\n${withProbe.output}`,
    );
    check(
      existsSync(PROBE_PAGE),
      `塞入探针后没有生成 ${PROBE_PAGE}。分享详情页的 getStaticPaths() 没有把它列出来。`,
    );

    if (existsSync(PROBE_PAGE)) {
      const html = readFileSync(PROBE_PAGE, 'utf8');

      // 真实标题必须出现在产物里。这是这个脚本存在的全部理由：
      // 空集合时模板执行 0 次，只有真的执行过，这个字面量才会出现。
      check(
        html.includes(PROBE_TITLE),
        `产物里找不到探针的真实标题「${PROBE_TITLE}」——模板没有渲染 title 字段。`,
      );

      // 日期要带日、逐字一致（不是「某个日期」，是填的那个日期）。
      check(
        html.includes(PROBE_DATE),
        `产物里找不到探针的日期「${PROBE_DATE}」——模板没有渲染 date 字段。`,
      );

      // 正文要真的经过 Markdown 渲染：强调标记应变成 <strong>，而不是原样留着星号。
      check(
        html.includes('<strong>一段正文</strong>'),
        '正文里的 **强调** 没有渲染成 <strong>——Markdown 没有生效。',
      );
      check(
        !html.includes('**一段正文**'),
        '正文里的 **强调** 原样留在了产物里——Markdown 没有生效。',
      );

      /*
       * 顺序契约：标题 → 日期 → 正文。三者都出现还不够，顺序错了也是错的。
       *
       * 只在 `<body>` 里找：标题也会出现在 `<head>` 的 `<title>`，正文首段也会出现在
       * `<meta name="description">`。拿整份 HTML 找位置会把 head 里的命中当成正文区，
       * 于是「正文在日期之前」这种假失败——这条断言必须先切出 body 再比。
       */
      const body = html.slice(html.indexOf('<body'));
      const titleAt = body.indexOf(PROBE_TITLE);
      const dateAt = body.indexOf(PROBE_DATE);
      const bodyAt = body.indexOf(PROBE_BODY_TEXT);
      check(
        titleAt >= 0 && dateAt >= 0 && bodyAt >= 0 && titleAt < dateAt && dateAt < bodyAt,
        `详情页的顺序不对：期望「标题 → 日期 → 正文」，实际位置 标题=${titleAt} 日期=${dateAt} 正文=${bodyAt}。`,
      );

      // 页面描述从正文首段截取，且剥掉了强调标记。
      const description = /<meta name="description" content="([^"]*)"/.exec(html);
      check(description !== null, '详情页没有生成 <meta name="description">——摘要截取没有接上。');
      if (description) {
        check(
          !description[1].includes('*'),
          `页面描述里残留了强调标记：「${description[1]}」。`,
        );
        check(
          description[1].includes(PROBE_BODY_TEXT),
          `页面描述不是正文首段的内容：「${description[1]}」。`,
        );
      }
    }

    console.log('[往返验证] 第四步：删除临时条目');
    cleanup();
    check(!existsSync(PROBE_DIR), '临时条目没有被删掉');

    console.log('[往返验证] 第五步：再构建一次，断言干净');
    const cleaned = runBuild();
    check(
      cleaned.status === 0,
      `删除探针后构建失败（退出码 ${cleaned.status}）——删掉一条内容不该让站点坏掉。`,
    );
    check(
      !existsSync(PROBE_PAGE),
      `删除探针后 ${PROBE_PAGE} 还在——产物没有被重新生成，或模板留下了残页。`,
    );

    /*
     * 「干净」不只是探针页消失，而是 `dist/notes/` 下不该有探针留下的目录。
     *
     * 这里刻意**只查探针前缀**，不查「一个详情目录都不许有」：后者在骨架期成立
     * （分享 0 条），但一旦作者加了真分享就会误报——那正是「白名单写成死数字」
     * 的翻版（设计稿 §17 已经为同类问题踩过一次）。
     *
     * 「骨架期必须连详情目录都没有」是另一条断言（设计稿 §14.1 断言五），
     * 它属于 `npm run verify`（#15），不归这个往返脚本——本脚本的职责只有
     * 「模板真的被执行过」与「探针不残留」。
     */
    const probeLeft = detailDirectories().filter((name) => name.startsWith('roundtrip-'));
    check(
      probeLeft.length === 0,
      `删除后 dist/notes/ 下仍残留探针详情目录：${probeLeft.join('、')}`,
    );
  } finally {
    // 无论成功失败都要清掉临时条目：它是探针，绝不能留在仓库里。
    cleanup();
  }
});

if (problems.length > 0) {
  console.error('\n[往返验证] 失败：');
  for (const problem of problems) console.error(`  - ${problem}`);
  exitCode = 1;
} else {
  console.log('\n[往返验证] 通过：分享详情页模板真的执行过，且删除后产物干净。');
}

process.exit(exitCode);
