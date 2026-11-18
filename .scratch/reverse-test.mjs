/**
 * 反向验证：逐条注入真实故障，确认对应的断言真的会变红。
 *
 * 一个「全绿」的验收脚本有两种可能——它抓得住故障，或者它什么都抓不住。
 * 只有把每一种故障真的塞进去、看见对应的那条断言变红，才能区分这两种。
 *
 * ## 它为什么进仓库（而不是用完就删）
 *
 * `scripts/verify.mjs` 是这一轮唯一的验收接缝，它的判别力是**这个仓库最重要的一条
 * 性质**。一份「11 个用例全过」的口头结论会漂移；脚本不会。所以它随仓库一起走，
 * 以后改了断言、或升了 Astro，重跑它就知道判别力还在不在。
 *
 * 代价是它比普通脚本危险：会改真实源文件、挪真实目录、删真实页面。所以有两条硬规矩：
 *
 * 1. **每个用例都在 `finally` 里恢复现场**，并立刻用 `git status` 复核；
 * 2. 它**不能与 `npm run verify` 同时跑**（会抢 `dist/` 和探针目录，两边都给出假红
 *    ——这个坑真的撞过，见 `scripts/verify.mjs` 里的 `.verify.lock`）。
 *
 * 它住在 `.scratch/` 是因为它是**施工期的一次性证据采集**，不是常驻测试：设计稿
 * §14.1 明确「不引测试框架」，这 11 个用例也不进 CI。改断言时手动跑一次即可。
 *
 * 注入尽量走**真路径**，不改被测脚本、不改 `package.json`：
 * - 警告与错误走 Astro 的真 integration（`logger.warn` / `logger.error`），
 *   因此被测的是真实的日志解析路径，而不是一份复制品；
 * - 「集合目录丢了」直接把 `src/content/notes` 挪走，让上游真吐那条警告；
 * - 其余都是改真实源文件 / 删真实产物。
 *
 * 用法：`node .scratch/reverse-test.mjs`（约 3–5 分钟，跑 11 次完整 verify）
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = process.cwd();
const BACKUP = join(ROOT, '.scratch', 'backup');
const CONFIG = 'astro.config.mjs';
const NOISE_INTEGRATION = '.scratch/noise-integration.mjs';

const paths = {
  paper: 'src/content/papers/mhd-mixed-convection-dcll-blanket/index.md',
  paperTemplate: 'src/pages/papers/[slug].astro',
  notesDetail: 'src/pages/notes/[slug].astro',
  notFound: 'src/pages/404.astro',
  config: CONFIG,
};

function stash(relativePath) {
  const source = join(ROOT, relativePath);
  const target = join(BACKUP, relativePath.replace(/[\\/]/g, '__'));
  mkdirSync(dirname(target), { recursive: true });
  if (existsSync(source)) copyFileSync(source, target);
  else writeFileSync(`${target}.absent`, '', 'utf8');
}

function restore(relativePath) {
  const source = join(ROOT, relativePath);
  const target = join(BACKUP, relativePath.replace(/[\\/]/g, '__'));
  if (existsSync(`${target}.absent`)) {
    rmSync(source, { recursive: true, force: true });
    rmSync(`${target}.absent`, { force: true });
    return;
  }
  copyFileSync(target, source);
}

function runVerify() {
  const result = spawnSync('npm run verify', { cwd: ROOT, shell: true, encoding: 'utf8' });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.replace(/\u001B\[[0-9;]*m/g, '');
  const red = [];
  for (const match of output.matchAll(/✗\s*断言(\d+)/g)) red.push(Number(match[1]));
  return { status: result.status, red: red.sort((a, b) => a - b), output };
}

/**
 * 换一份 `astro.config.mjs`，挂一个只吐日志的 integration。
 *
 * `level` 是 `warn` 或 `error`；`message` 原样打印，用来模拟「上游换了一句新文案」
 * 或者「有人真的报了个错」。走 `logger` 而不是 `console.log`：被测脚本解析的正是
 * logger 产出的那套前缀（`时间 [WARN] [标签] 消息`）。
 */
function withNoiseIntegration(level, message) {
  stash(CONFIG);
  writeFileSync(
    join(ROOT, NOISE_INTEGRATION),
    `export default function noise() {
  return {
    name: 'noise',
    hooks: {
      'astro:build:done': ({ logger }) => {
        logger.${level}(${JSON.stringify(message)});
      },
    },
  };
}
`,
    'utf8',
  );
  writeFileSync(
    join(ROOT, CONFIG),
    `import { defineConfig } from 'astro/config';
import noise from './.scratch/noise-integration.mjs';

export default defineConfig({
  prerenderConflictBehavior: 'error',
  integrations: [noise()],
});
`,
    'utf8',
  );
}

function restoreConfig() {
  restore(CONFIG);
  rmSync(join(ROOT, NOISE_INTEGRATION), { force: true });
}

const cases = [
  {
    name: 'A 构建失败（论文缺必填字段）',
    expect: [1],
    mutate() {
      stash(paths.paper);
      const file = join(ROOT, paths.paper);
      writeFileSync(file, readFileSync(file, 'utf8').replace('title_en:', 'title_en_typo:'), 'utf8');
    },
    revert: () => restore(paths.paper),
  },
  {
    name: 'B 构建成功但输出里有 [ERROR]',
    expect: [2],
    mutate: () => withNoiseIntegration('error', '假装渲染时爆了一个错误'),
    revert: restoreConfig,
  },
  {
    name: 'C 出现白名单之外的新警告',
    expect: [3],
    mutate: () => withNoiseIntegration('warn', '一条谁也没预料到的新警告'),
    revert: restoreConfig,
  },
  {
    name: 'D 集合目录整个不见（白名单明确禁止）',
    expect: [3],
    // 直接把目录挪到一边，不 stash：stash 会往「同一棵树」里写备份，而这次要动的
    // 恰好是整个目录，两者会互相踩（试过，`.gitkeep` 被一起搬走，恢复时无从下手）。
    // 挪回来就是完整恢复，git 是最终保险。
    mutate() {
      rmSync(join(ROOT, '.scratch/notes-moved'), { recursive: true, force: true });
      renameSync(join(ROOT, 'src/content/notes'), join(ROOT, '.scratch/notes-moved'));
    },
    revert() {
      rmSync(join(ROOT, 'src/content/notes'), { recursive: true, force: true });
      if (existsSync(join(ROOT, '.scratch/notes-moved'))) {
        renameSync(join(ROOT, '.scratch/notes-moved'), join(ROOT, 'src/content/notes'));
      }
    },
  },
  {
    name: 'E 固定路由没产出（删掉 404 页）',
    expect: [4],
    mutate() {
      stash(paths.notFound);
      rmSync(join(ROOT, paths.notFound), { force: true });
    },
    revert: () => restore(paths.notFound),
  },
  {
    name: 'F 凭空多出一个分享详情目录',
    expect: [5],
    mutate() {
      stash('src/pages/notes/phantom.astro');
      writeFileSync(
        join(ROOT, 'src/pages/notes/phantom.astro'),
        `---
import BaseLayout from '../../layouts/BaseLayout.astro';
---
<BaseLayout title="幽灵页"><p>磁盘上没有这条分享，却生成了详情页。</p></BaseLayout>
`,
        'utf8',
      );
    },
    revert: () => restore('src/pages/notes/phantom.astro'),
  },
  {
    name: 'G 分享详情页模板写坏（标题不渲染）',
    expect: [6],
    mutate() {
      stash(paths.notesDetail);
      const file = join(ROOT, paths.notesDetail);
      writeFileSync(file, readFileSync(file, 'utf8').replace('<h1>{title}</h1>', '<h1>固定标题</h1>'), 'utf8');
    },
    revert: () => restore(paths.notesDetail),
  },
  {
    name: 'H 内部断链（404 页指向不存在的路径）',
    expect: [7],
    mutate() {
      stash(paths.notFound);
      const file = join(ROOT, paths.notFound);
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace(
          '<p><a href="/">回到首页</a></p>',
          '<p><a href="/">回到首页</a><a href="/nope/">坏链</a></p>',
        ),
        'utf8',
      );
    },
    revert: () => restore(paths.notFound),
  },
  {
    name: 'I 图片跌破下限（清空一篇论文的配图）',
    expect: [8],
    mutate() {
      stash(paths.paper);
      const file = join(ROOT, paths.paper);
      const text = readFileSync(file, 'utf8');
      writeFileSync(file, text.replace(/figures:\r?\n(?: {2}.*\r?\n?)+/, 'figures: []\n'), 'utf8');
    },
    revert: () => restore(paths.paper),
  },
  {
    name: 'J 图裂了（模板里多一个不存在的图片路径）',
    // 断链与图片都会抓到它：同一个故障被两条断言同时看见，是刻意的重叠，
    // 不是设计缺陷——`<img src>` 既是一条资源引用，也是一张图。
    expect: [7, 8],
    mutate() {
      stash(paths.paperTemplate);
      const file = join(ROOT, paths.paperTemplate);
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace(
          '<Image src={figure.src} alt={figure.caption} loading="lazy" />',
          '<Image src={figure.src} alt={figure.caption} loading="lazy" /><img src="/_astro/does-not-exist.webp" alt="坏图" />',
        ),
        'utf8',
      );
    },
    revert: () => restore(paths.paperTemplate),
  },
  {
    /*
     * K 是「相对路径解析正确」的**回归用例**，它是唯一一个预期全绿的用例。
     *
     * 早先 resolveReference() 对相对路径会拼出 `dist/dist/…`，于是所有相对引用
     * 都被判成断链。当时没暴露，因为 Astro 产的站内链接全是绝对路径（`/papers/`、
     * `/_astro/…`），相对路径一次都没被走到。
     *
     * 所以这个用例往 404 页塞一条**指向真实文件**的相对链接。解析对了它就该绿；
     * 一旦 dist/dist 那个 bug 回来，断言七会立刻红 —— 这就是它的判别力。
     * 用反例（塞坏链）测不出这件事：坏链在两种实现下都会红。
     */
    name: 'K 正确的相对链接必须保持全绿（dist/dist 回归）',
    expect: [],
    mutate() {
      stash(paths.notFound);
      const file = join(ROOT, paths.notFound);
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace(
          '<p><a href="/">回到首页</a></p>',
          // 404.html 在产物根，`./` 就是 dist/ 本身；指向真实的首页产物。
          '<p><a href="/">回到首页</a><a href="./">相对回首页</a><a href="./papers/">相对去论文</a></p>',
        ),
        'utf8',
      );
    },
    revert: () => restore(paths.notFound),
  },
];

const results = [];
for (const testCase of cases) {
  process.stdout.write(`\n=== ${testCase.name} ===\n`);
  try {
    testCase.mutate();
    const { status, red, output } = runVerify();
    const pass =
      red.length === testCase.expect.length && testCase.expect.every((number) => red.includes(number));
    results.push({ name: testCase.name, expect: testCase.expect, red, status, pass });
    console.log(
      `预期变红：断言 ${testCase.expect.join('、')}　实际变红：${
        red.length ? `断言 ${red.join('、')}` : '（无）'
      }　退出码 ${status}`,
    );
    if (!pass) {
      console.log('---- 输出尾部 ----');
      console.log(output.split(/\r?\n/).slice(-30).join('\n'));
    }
  } finally {
    testCase.revert();
    const status = spawnSync('git status --porcelain', { cwd: ROOT, encoding: 'utf8' }).stdout ?? '';
    const dirty = status
      .split(/\r?\n/)
      .filter((line) => line && !line.includes('.scratch/'));
    if (dirty.length > 0) console.log(`⚠️ 恢复后仍有改动：\n${dirty.join('\n')}`);
  }
}

console.log('\n\n================ 汇总 ================');
let failures = 0;
for (const result of results) {
  if (!result.pass) failures += 1;
  console.log(
    `${result.pass ? '✓' : '✗'} ${result.name}　预期 [${result.expect.join(',')}] 实际 [${result.red.join(',')}]`,
  );
}
console.log(
  failures === 0 ? '\n反向验证全部通过：每条断言都能抓到它该抓的故障。' : `\n有 ${failures} 个用例没按预期变红。`,
);
process.exit(failures === 0 ? 0 : 1);
