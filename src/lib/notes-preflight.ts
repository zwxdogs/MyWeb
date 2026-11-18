import type { CollectionEntry } from 'astro:content';
import { bodyOf, inspectCollectionDirectories, throwPreflightProblems } from './collection-preflight';

type Note = CollectionEntry<'notes'>;

/** 分享目录下的全部文件，只取路径，用来判断「目录里有文件却没有 index.md」。 */
const NOTE_FILES = import.meta.glob('/src/content/notes/*/*', {
  eager: false,
}) as Record<string, unknown>;

/** 分享 `index.md` 的原文，用来读 frontmatter 的 slug 与正文。 */
const NOTE_SOURCES = import.meta.glob('/src/content/notes/*/index.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

/**
 * 分享的构建期预检。管三件事，前两件与论文、项目共用同一个实现：
 *
 * 1. **目录名必须等于 slug**（通用实现）。
 * 2. **目录里有文件就必须有 index.md**（通用实现）。
 * 3. **正文不能为空**（schema 读不到正文，只能在这里断言；设计稿 §16 D2）。
 *
 * 与论文、项目一样，预检收在 `lib/collections.ts` 的取数入口里，列表页与详情页
 * 各走一次，任一路由单独构建都能拦住。
 *
 * ⚠️ **骨架期分享是空的**，所以这条预检今天一条也跑不到——这正是它必须写下的
 * 理由：等第一篇分享进来时才写，就分不清「预检坏了」还是「内容错了」。
 * 往返验证（`npm run verify:notes`，即 `scripts/notes-roundtrip.mjs`）会把临时条目
 * 送进来，让这条预检真的执行一次。
 */
export function assertNotesConsistent(notes: Note[]): void {
  const { directories, problems } = inspectCollectionDirectories({
    label: '分享',
    unit: '篇',
    collectionPath: '/src/content/notes',
    files: NOTE_FILES,
    sources: NOTE_SOURCES,
    entries: notes,
    indexHint: '一篇分享 = 一个目录 + 一个 index.md。',
    loaderHint: '检查 content.config.ts 里的 loader 配置。',
  });

  for (const { directory, source } of directories) {
    if (source === undefined) continue;
    if (bodyOf(source).trim().length === 0) {
      problems.push(
        `分享目录 "${directory}" 的正文是空的。` +
          `分享条目不可替代的两样是时间 + 一段话，正文空着就只剩一个标题；` +
          `正文不在 schema 的校验范围里，所以由这条预检拦住。`,
      );
    }
  }

  throwPreflightProblems('分享', problems);
}
