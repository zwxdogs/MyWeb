# 字体

这里只有一份字体：**Noto Sans SC 的站内子集**，用来保证所有访客看到同一套字形。

```
noto-sans-sc-subset.woff2   208 KB   可变字重 400–700，一个文件顶两个字重
subset-manifest.json                 字符集清单（给 verify 用）
OFL.txt                              许可证全文（SIL OFL 1.1）
```

## 为什么不直接用系统字体

`font-family` 是一份候选名单，浏览器取第一个**本机装了**的。同一段中文，Mac 上是苹方、
Windows 上是雅黑、Android 上是思源黑体 —— 字形、字宽、标点位置都不一样。
想让「所有人看到一样的字」，只有一条路：把字体文件放进仓库，让每个访客下载同一份。

## 为什么不放完整字体

完整 Noto Sans SC 可变字体是 **17.7 MB**。一个个人主页不该让访客为它下 17 MB。
站内实际用到的字符是 927 个（其中汉字 811 个），子集化后 **208 KB**，
一次下载、一年缓存，换全站字形一致。

代价是**新增文字可能缺字**。这正是 `npm run verify` 第 9 条断言存在的理由：
它把渲染出来的 HTML、CSS、JS 里的每个字符拿去比对 `subset-manifest.json`，
缺一个就红，并打印出缺的是哪个字。补字的方式只有一个：

```bash
npm run font:build
```

## 怎么重新生成

```bash
npm run font:build
```

脚本（`scripts/build-font.mjs`）会：

1. 扫 `src/` 下所有文本文件，收集出现过的字符，外加全部可打印 ASCII；
2. 从 `google/fonts` 下载 `NotoSansSC[wght].ttf`（第一次会下 17.7 MB，
   缓存在 `node_modules/.cache/`，之后走缓存）；
3. 校验 SHA-256 —— 上游悄悄改文件时脚本会红，而不是让站内字形在无人察觉时变掉；
4. 只留 `wght` 400–700 与核心排版特性（ccmp/liga/clig/locl/kern/mark/mkmk/calt），
   压成 woff2；
5. 写出字体与 `subset-manifest.json`。

**改完内容、加了新字之后一定要重跑**，否则 verify 会红。这是刻意的：
宁可构建失败，也不要线上出现一个掉回系统字体的字。

## 体积与预算

| 项目 | 值 |
| --- | --- |
| 字符数 | 927（汉字 811） |
| woff2 体积 | 208 KB |
| 字重 | 400–700 可变（单个文件） |
| 预算上限 | 400 KB（超了脚本直接失败） |

预算拦的是「有人把字符集从『站内』扩成『整个字库』」。如果确实需要更多字
（比如以后加中文搜索、或内容里出现大量专业术语），先想清楚 400 KB 以上的字体
是不是还值得首屏加载；到那时更合适的做法是按 unicode-range 切成两三片按需加载。

## 许可

字体是 **Noto Sans SC**，版权行：

```
© 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.
```

以 **SIL Open Font License 1.1** 发布，全文见 `OFL.txt`。OFL 允许子集化与再分发，
但**保留字体名 'Source' 不得用于衍生版本**。所以：

- CSS 里的 family 叫 `Noto Sans SC Site`，不叫 `Noto Sans SC`（`@font-face` 里
  这个名字可以随便取，它只是本页的代号）；
- 字体二进制里的 name 表保留原始版权行（OFL 条件 2 要求版权声明随字体走），
  这也是构建脚本显式 `preserveNameIds` 的原因；
- 许可证全文必须随字体一起进仓库 —— 就是这份目录里的 `OFL.txt`。

## 相关文件

- `src/styles/global.css` —— `@font-face`，`font-display: swap`
- `src/layouts/BaseLayout.astro` —— `<link rel="preload">` 预加载同一份文件
- `scripts/build-font.mjs` —— 生成脚本
- `scripts/verify.mjs` —— 第 9 条断言，守「内容里的字都在清单里」
