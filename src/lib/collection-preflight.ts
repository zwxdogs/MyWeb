/**
 * 内容集合「目录 ↔ slug」的一致性预检，论文与项目共用。
 *
 * 这一层只回答一件 schema 回答不了的事：**磁盘上的目录名，和 index.md 里声明的
 * slug 是不是同一个字符串**。schema 逐条校验、拿不到「目录名」这个信息；而
 * `getCollection()` 又会在两个目录撞同一个 slug 时只留下一条（data store 以 slug
 * 作键），所以「数一数数组里有没有重复」永远数不出东西。真相只能在磁盘上。
 *
 * 为什么读磁盘、不读 `entry.filePath`：`filePath` 会被内容缓存保留成旧路径，只把
 * 目录改名、内容一字不改时，它仍指向旧目录，预检会看不见这次改名。
 *
 * 调用方各自提供 `import.meta.glob` 的结果：glob 的模式必须是静态字面量，没办法
 * 收进这个公共函数里。
 */

export interface PreflightEntry {
  id: string;
  data: { slug: string };
}

export interface PreflightConfig {
  /** 用于报错的集合名，例如「论文」「项目」。 */
  label: string;
  /** 报错时的量词，例如「篇」「个」；不靠 label 反推，加集合时不用回来改这里。 */
  unit: string;
  /** 集合在 src 下的根，例如 `/src/content/papers`。 */
  collectionPath: string;
  /** 集合目录下的全部文件（只取路径，不加载内容）。 */
  files: Record<string, unknown>;
  /** 各目录 index.md 的原文，用来读 frontmatter 里声明的 slug。 */
  sources: Record<string, string>;
  /** 已经由集合加载出来的条目，用来判断「磁盘上有、集合里却没有」。 */
  entries: readonly PreflightEntry[];
  /** 缺 index.md 时的补充说明，例如「一篇论文 = 一个目录 + 一个 index.md」。 */
  indexHint: string;
  /** 集合为空时的补充说明，通常是让作者去检查 loader 配置。 */
  loaderHint: string;
}

export interface DirectoryRecord {
  directory: string;
  /** 该目录 index.md 的 frontmatter slug；没有 index.md 时不进这个数组。 */
  declaredSlug: string | undefined;
  /** index.md 的原文；读不到时是 undefined。 */
  source: string | undefined;
}

export interface PreflightResult {
  directories: DirectoryRecord[];
  problems: string[];
}

/** 扫一遍磁盘，返回每个内容目录声明的 slug，加上扫出来的问题。 */
export function inspectCollectionDirectories(config: PreflightConfig): PreflightResult {
  const { label, unit, collectionPath, files, sources, entries, indexHint, loaderHint } = config;
  const problems: string[] = [];
  const filesByDirectory = new Map<string, string[]>();

  for (const path of Object.keys(files)) {
    const directory = pathDirectoryOf(path);
    const fileName = pathFileNameOf(path);
    if (directory === undefined || fileName === undefined) {
      problems.push(`预检读到了意料之外的文件路径：${path}`);
      continue;
    }
    const names = filesByDirectory.get(directory) ?? [];
    names.push(fileName);
    filesByDirectory.set(directory, names);
  }

  const directories: DirectoryRecord[] = [];
  for (const [directory, names] of filesByDirectory) {
    if (!names.includes('index.md')) {
      problems.push(
        `${label}目录 "${directory}" 里有文件，但没有 index.md。` +
          `${indexHint}缺了它，这${unit}${label}会静默消失、构建却全绿。`,
      );
      continue;
    }
    const source = sources[`${collectionPath}/${directory}/index.md`];
    directories.push({ directory, declaredSlug: parseSlug(source), source });
  }

  // 1. 目录名 = slug、slug 集合内唯一
  const slugOwners = new Map<string, string[]>();
  for (const { directory, declaredSlug } of directories) {
    if (declaredSlug === undefined) {
      problems.push(
        `${label}目录 "${directory}" 的 index.md 里读不到 slug。` +
          `slug 是必填字段，它必须逐字等于目录名。`,
      );
      continue;
    }
    if (declaredSlug !== directory) {
      problems.push(
        `${label}目录 "${directory}" 的 slug 是 "${declaredSlug}"，两者不一致。` +
          `目录名与 slug 必须逐字相同，否则磁盘结构与 URL 会各说各话。`,
      );
    }
    const owners = slugOwners.get(declaredSlug) ?? [];
    owners.push(directory);
    slugOwners.set(declaredSlug, owners);
  }

  for (const [slug, owners] of slugOwners) {
    if (owners.length > 1) {
      problems.push(
        `slug "${slug}" 被 ${owners.length} 个目录同时使用：${owners.join('、')}。` +
          `slug 在同一集合内必须唯一；两个目录写同一个 slug 时，构建只会留下其中一条，` +
          `而且留下哪条没有契约。`,
      );
    }
  }

  // 磁盘上有内容目录，但集合里一条都没加载出来：这不是「没有内容」，是「有内容却没进来」。
  if (directories.length > 0 && entries.length === 0) {
    problems.push(
      `磁盘上有 ${directories.length} 个${label}目录，但集合里一条都没加载出来。${loaderHint}`,
    );
  }

  return { directories, problems };
}

/**
 * 从 index.md 的 frontmatter 里取出 `slug` 的裸值（去掉首尾引号）。
 *
 * 这确实是第二套解析（schema 也会读一次），但它回答的是不同的问题：「这个目录声明
 * 自己是哪个 slug」。schema 读不到「目录名」这个信息，所以两条路都必须在。
 * 只认一行 `slug:`，不引 YAML 解析器；类型、格式、必填由 schema 管，两处不重复管事。
 */
function parseSlug(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;

  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!frontmatter) return undefined;

  const line = /^slug:\s*(.+)$/m.exec(frontmatter[1]);
  if (!line) return undefined;

  return line[1].trim().replace(/^['"]|['"]$/g, '');
}

/** 把通用预检与各集合自己的检查合并成同一种报错形状。 */
export function throwPreflightProblems(label: string, problems: readonly string[]): void {
  if (problems.length === 0) return;
  throw new Error(
    [`${label}集合的构建期预检没通过：`, ...problems.map((line) => `  - ${line}`)].join('\n'),
  );
}

/** 取 frontmatter 之后的正文；没有 frontmatter 时返回空串。 */
export function bodyOf(text: string | undefined): string {
  if (text === undefined) return '';
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  return match ? match[1] : '';
}

function pathDirectoryOf(path: string): string | undefined {
  const segments = path.split('/').filter((segment) => segment.length > 0);
  return segments[segments.length - 2];
}

function pathFileNameOf(path: string): string | undefined {
  const segments = path.split('/').filter((segment) => segment.length > 0);
  return segments[segments.length - 1];
}
