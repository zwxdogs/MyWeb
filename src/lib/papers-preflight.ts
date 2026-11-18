import type { CollectionEntry } from 'astro:content';
import { inspectCollectionDirectories, throwPreflightProblems } from './collection-preflight';

type Paper = CollectionEntry<'papers'>;

/**
 * 论文目录下的**全部**文件，只取路径、不加载内容
 * （`eager: false` 拿到的是惰性 import 函数，这里的值从来不被调用）。
 *
 * 这是「有哪些论文目录」的唯一来源：目录清单只从它推导一次，不另立第二份。
 */
const PAPER_FILES = import.meta.glob('/src/content/papers/*/*', {
  eager: false,
}) as Record<string, unknown>;

/** 论文 `index.md` 的原文，用来读 frontmatter 里声明的 slug。 */
const PAPER_SOURCES = import.meta.glob('/src/content/papers/*/index.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

/**
 * 论文的构建期预检（设计稿 §8.2）。管四件事，任何一件不满足就构建失败：
 *
 * 1. **目录名必须等于 slug**。否则 URL 仍按 frontmatter 的 slug 生成、页面一切正常，
 *    只是磁盘上的目录名与 URL 对不上——半年后没人看得懂，而这**不会报错**。
 * 2. **目录里必须有 `index.md`**（判据是「这个目录里有文件」；空目录不会被 git
 *    跟踪，所以只能从「有文件」这一侧发现「缺 index.md」）。
 * 3. **slug 集合内唯一**。
 * 4. **DOI 不能跨条目重复**（大小写不敏感——DOI 按定义大小写不敏感）。
 *
 * 1–3 走 `collection-preflight.ts` 的通用实现（项目集合也用它）；第 4 条是论文
 * 独有的，留在这里。为什么 1–3 必须看磁盘、为什么第 2 条的判据是「有文件」、
 * 为什么放在取数入口，理由都在那个通用模块与 `lib/collections.ts` 的注释里。
 */
export function assertPapersConsistent(papers: Paper[]): void {
  const { problems } = inspectCollectionDirectories({
    label: '论文',
    unit: '篇',
    collectionPath: '/src/content/papers',
    files: PAPER_FILES,
    sources: PAPER_SOURCES,
    entries: papers,
    indexHint: '一篇论文 = 一个目录 + 一个 index.md。',
    loaderHint: '检查 content.config.ts 里的 loader 配置。',
  });

  // 4. DOI 跨条目唯一（大小写不敏感）
  const doiOwners = new Map<string, string[]>();
  for (const paper of papers) {
    const doi = paper.data.doi;
    if (!doi) continue;
    const key = doi.toLowerCase();
    const owners = doiOwners.get(key) ?? [];
    owners.push(`${paper.data.slug}（${doi}）`);
    doiOwners.set(key, owners);
  }
  for (const [, owners] of doiOwners) {
    if (owners.length > 1) {
      problems.push(
        `同一个 DOI 出现在多篇论文里：${owners.join('、')}。` +
          `DOI 大小写不敏感，两篇写同一个 DOI 会让「查看原文」跳到同一处。`,
      );
    }
  }

  throwPreflightProblems('论文', problems);
}
