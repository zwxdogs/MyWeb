import type { CollectionEntry } from 'astro:content';
import { bodyOf, throwPreflightProblems } from './collection-preflight';

type Profile = CollectionEntry<'profile'>;

/** 个人介绍 index.md 的原文，用来读正文——正文不在 schema 的校验范围里。 */
const PROFILE_SOURCES = import.meta.glob('/src/content/profile/index.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

/**
 * 个人介绍的构建期预检：**恰好一条、正文非空、文件真的在磁盘上**。
 *
 * 为什么需要它（设计稿 §5.4「这个集合写错会怎样」第一行）：
 *
 * `getCollection()` 对「条目缺失」和「集合为空」的处理都是**返回 `[]` + 一条 warning**，
 * 不抛错。于是 `src/content/profile/index.md` 被误删、改名、或整个目录被挪走时，
 * 首页照样生成——只是最上面那段个人介绍变成空白。那是本 effort 要堵的第一种失败方式
 * （写错不报错），而且是最难看出来的那一种：页面没有报错、没有缺口、只是少了一整块。
 *
 * 所以这里把三件事变成**构建失败**：
 *
 * 1. 集合里一条都没有 → 点名「profile/index.md 不存在」；
 * 2. 集合里多于一条 → 点名「单条目集合里出现了 N 条」（多出来的那条该删）；
 * 3. 正文是空的 → 点名「正文空着」。schema 读不到正文，只能在这里断言。
 *
 * 不检查 `slug`：那是 schema 的 `z.literal('profile')` 的事，两处不重复管事。
 */
export function assertProfileComplete(entries: readonly Profile[]): void {
  const problems: string[] = [];
  const fileOnDisk = Object.keys(PROFILE_SOURCES).length > 0;

  if (entries.length === 0) {
    problems.push(
      fileOnDisk
        ? 'src/content/profile/index.md 在磁盘上，但集合里一条都没加载出来。检查 content.config.ts 里的 loader 配置。'
        : 'src/content/profile/index.md 不存在。首页最上面那段个人介绍就是从这一个文件来的；' +
            '它缺席时页面不会报错，只会渲染成空白——所以这里直接让构建失败。' +
            '照设计稿 §5.4 的样例新建这个文件即可。',
    );
  }

  if (entries.length > 1) {
    problems.push(
      `个人介绍集合里出现了 ${entries.length} 条，它只该有 1 条。` +
        '多出来的条目会争抢「首页那段介绍是谁」的位置，而谁胜出没有契约。',
    );
  }

  for (const [path, source] of Object.entries(PROFILE_SOURCES)) {
    if (bodyOf(source).trim().length === 0) {
      problems.push(
        `${path} 的正文是空的。首页的介绍区显示的就是这段 Markdown 正文；` +
          '空着时页面不报错，只是名字下面什么都没有。正文不在 schema 的校验范围里，由这条预检拦住。',
      );
    }
  }

  if (problems.length === 0) return;
  throwPreflightProblems('个人介绍', problems);
}
