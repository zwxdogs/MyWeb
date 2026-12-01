#!/usr/bin/env node
/**
 * 生成站内字体子集：`npm run font:build`
 *
 * 为什么要有这一步：站点用一份自托管字体保证「所有访客看到同一套字形」，
 * 但完整 Noto Sans SC 是 17.7 MB —— 没人会为一个个人主页下这个体积。
 * 所以只保留站内**实际用到**的字，压成约 230 KB 的 woff2。
 *
 * 这个脚本做四件事：
 *   1. 扫 `src/` 里所有文本文件，收集出现过的字符（另加可打印 ASCII，
 *      保证以后随手写个英文单词也不会缺字）；
 *   2. 下载源字体到 `node_modules/.cache/`（只下一次），校验 SHA-256；
 *   3. 用 HarfBuzz 子集化：只留 wght 400–700 一段可变轴、只留核心排版特性；
 *   4. 写出 `src/assets/fonts/noto-sans-sc-subset.woff2` 与一份清单 JSON。
 *
 * 清单 JSON 是给 `scripts/verify.mjs` 用的：verify 拿渲染出来的 HTML/CSS/JS
 * 去比对清单里的字符集，**新增了字却没重跑本脚本时构建会红**。
 * 这是「甲方案」的另一半 —— 子集只含站内字，就必须有人守着「站内」在变。
 *
 * 许可：源字体是 SIL Open Font License 1.1，允许子集化与再分发，
 * 但保留字体名 'Source' 不得用于衍生版本 —— 所以 CSS 里的 family 叫
 * "Noto Sans SC Site"，不叫 "Noto Sans SC"。许可证全文与原始版权行
 * 见 `src/assets/fonts/OFL.txt` 与清单里的 `copyright` 字段。
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import subsetFont from 'subset-font';

// fileURLToPath 而不是 url.pathname：仓库路径里有中文（E:\项目\MyWeb），
// pathname 是百分号编码的，直接拿去读文件会找不到。
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC_DIR = join(ROOT, 'src');
const FONT_DIR = join(SRC_DIR, 'assets', 'fonts');
const OUTPUT = join(FONT_DIR, 'noto-sans-sc-subset.woff2');
const MANIFEST = join(FONT_DIR, 'subset-manifest.json');
const CACHE_DIR = join(ROOT, 'node_modules', '.cache');

/**
 * 源字体与它的指纹。
 *
 * 用 google/fonts 仓库里的 `ofl/notosanssc/NotoSansSC[wght].ttf`
 * （就是 Google Fonts 发的那份可变字重版本，2.004 版）。
 * 固定 SHA-256 而不是「下载最新」：字体上游一改，站内字形就跟着变，
 * 那种变化不该在无人察觉的情况下发生。要升级就改这里的三个常量。
 */
const SOURCE = {
  url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf',
  sha256: 'a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da',
  bytes: 17772300,
  version: '2.004',
  copyright: "© 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.",
};

/** 站内只用到 400（正文）与 600（标题、强调）。700 留着给 `**粗体**`。 */
const WEIGHT_RANGE = { min: 400, max: 700 };

/**
 * 保留的 OpenType 特性。默认全留会多带 40 KB 的竖排与比例标点替换，
 * 本站不用竖排、也不开 `font-feature-settings`，所以只要这几样：
 * ccmp（组合字符）、liga/clig（连字）、locl（按语言换字形）、
 * kern（拉丁字距）、mark/mkmk（附标定位）、calt（上下文替换）。
 */
const KEEP_FEATURES = ['ccmp', 'liga', 'clig', 'locl', 'kern', 'mark', 'mkmk', 'calt'];

/** 这些后缀是二进制，不扫；字体目录本身也不扫（清单里有字符，会自指）。 */
const BINARY = /\.(woff2?|ttf|otf|eot|png|jpe?g|webp|avif|gif|ico|pdf|zip)$/i;

/** 体积预算。超过它说明有人把字符集从「站内」扩成了「字库」，应当被拦下。 */
const MAX_BYTES = 400 * 1024;

async function collectCharacters() {
  const characters = new Set();
  // 可打印 ASCII 全部带上：拉丁字母的轮廓很便宜（几十字节一个），
  // 但少了它，页面上任何一个英文词都会掉回系统字体，一眼就能看出来。
  for (let code = 0x20; code <= 0x7e; code += 1) characters.add(String.fromCodePoint(code));

  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (path === FONT_DIR) continue;
        await walk(path);
      } else if (!BINARY.test(entry.name)) {
        const text = await readFile(path, 'utf8');
        for (const character of text) characters.add(character);
      }
    }
  }

  await walk(SRC_DIR);
  // 换行、制表这些不可见字符不进字体（也不该进）。
  for (const invisible of ['\n', '\r', '\t', '\u0000', '\uFEFF']) characters.delete(invisible);
  return [...characters].sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
}

async function ensureSourceFont() {
  const cachePath = join(CACHE_DIR, `notosanssc-${SOURCE.version}.ttf`);
  try {
    const cached = await readFile(cachePath);
    if (sha256(cached) === SOURCE.sha256) {
      console.log(`  源字体：命中缓存 ${relative(ROOT, cachePath)}`);
      return cached;
    }
  } catch {
    /* 没缓存，往下走去下载。 */
  }

  console.log(`  源字体：下载 ${SOURCE.url}`);
  const response = await fetch(SOURCE.url);
  if (!response.ok) throw new Error(`下载源字体失败：HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());

  const actual = sha256(bytes);
  if (actual !== SOURCE.sha256) {
    throw new Error(
      `源字体指纹不匹配。\n  期望 ${SOURCE.sha256}\n  实际 ${actual}\n` +
        '  上游改过文件了。确认要升级就更新本脚本顶部的 SOURCE 常量并重跑。',
    );
  }

  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(cachePath, bytes);
  return bytes;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function describe(characters) {
  const han = characters.filter((c) => c >= '\u4e00' && c <= '\u9fff').length;
  return `${characters.length} 个字符（其中汉字 ${han}）`;
}

async function main() {
  console.log('字体子集：');

  const characters = await collectCharacters();
  console.log(`  扫 src/：${describe(characters)}`);

  const sourceBytes = await ensureSourceFont();
  const subset = await subsetFont(sourceBytes, characters.join(''), {
    targetFormat: 'woff2',
    variationAxes: { wght: WEIGHT_RANGE },
    keepFeatures: KEEP_FEATURES,
    // 版权行必须随字体一起走（OFL 条件 2），所以显式保住 name ID 0/13/14。
    preserveNameIds: [0, 1, 2, 3, 4, 5, 6, 13, 14],
  });

  if (subset.length > MAX_BYTES) {
    throw new Error(
      `子集 ${(subset.length / 1024).toFixed(0)} KB，超过 ${MAX_BYTES / 1024} KB 的预算。` +
        '字符集是不是被扩到了整个字库？',
    );
  }

  await mkdir(FONT_DIR, { recursive: true });
  await writeFile(OUTPUT, subset);

  const manifest = {
    _comment:
      '由 scripts/build-font.mjs 生成，请勿手改。改完内容后跑 `npm run font:build` 重新生成；verify 会拿这份字符集检查新内容有没有漏字。',
    file: 'noto-sans-sc-subset.woff2',
    family: 'Noto Sans SC Site',
    weights: [WEIGHT_RANGE.min, WEIGHT_RANGE.max],
    bytes: subset.length,
    sha256: sha256(subset),
    source: {
      url: SOURCE.url,
      version: SOURCE.version,
      sha256: SOURCE.sha256,
      copyright: SOURCE.copyright,
      license: 'SIL Open Font License 1.1',
      licenseFile: 'OFL.txt',
    },
    characters: characters.join(''),
  };

  await writeFile(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`  写出：${relative(ROOT, OUTPUT)}（${(subset.length / 1024).toFixed(0)} KB）`);
  console.log(`  清单：${relative(ROOT, MANIFEST)}`);
  console.log(`  完成：${describe(characters)}，wght ${WEIGHT_RANGE.min}–${WEIGHT_RANGE.max}`);
}

await main();
