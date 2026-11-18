import type { CollectionEntry } from 'astro:content';
import { bodyOf, inspectCollectionDirectories, throwPreflightProblems } from './collection-preflight';

type Project = CollectionEntry<'projects'>;

/** 项目目录下的全部文件，只取路径，用来判断「目录里有文件却没有 index.md」。 */
const PROJECT_FILES = import.meta.glob('/src/content/projects/*/*', {
  eager: false,
}) as Record<string, unknown>;

/** 项目 `index.md` 的原文，用来读 frontmatter 的 slug 与正文。 */
const PROJECT_SOURCES = import.meta.glob('/src/content/projects/*/index.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

/**
 * 项目的构建期预检。管四件事：
 *
 * 1. **目录名必须等于 slug**（通用实现，与论文共用）。
 * 2. **目录里有文件就必须有 index.md**（通用实现）。
 * 3. **slug 集合内唯一**（通用实现）。
 * 4. **正文「为什么做这个」不能为空**（schema 读不到正文，只能在这里断言；
 *    见设计稿 §16 D2）。
 *
 * 与论文一样，预检收在 `lib/collections.ts` 的取数入口里，列表页与详情页各走一次，
 * 任一路由单独构建都能拦住。
 */
export function assertProjectsConsistent(projects: Project[]): void {
  const { directories, problems } = inspectCollectionDirectories({
    label: '项目',
    unit: '个',
    collectionPath: '/src/content/projects',
    files: PROJECT_FILES,
    sources: PROJECT_SOURCES,
    entries: projects,
    indexHint: '一个项目 = 一个目录 + 一个 index.md。',
    loaderHint: '检查 content.config.ts 里的 loader 配置。',
  });

  for (const { directory, source } of directories) {
    if (source === undefined) continue;
    if (bodyOf(source).trim().length === 0) {
      problems.push(
        `项目目录 "${directory}" 的正文是空的。` +
          `「为什么做这个」是项目条目不可替代的一部分，不能空着；` +
          `正文不在 schema 的校验范围里，所以由这条预检拦住。`,
      );
    }
  }

  throwPreflightProblems('项目', problems);
}
