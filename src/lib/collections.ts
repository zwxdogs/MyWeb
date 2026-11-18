import { getCollection, type CollectionEntry } from 'astro:content';
import { assertNotesConsistent } from './notes-preflight';
import { assertPapersConsistent } from './papers-preflight';
import { assertProjectsConsistent } from './projects-preflight';

type Paper = CollectionEntry<'papers'>;
type Project = CollectionEntry<'projects'>;
type Note = CollectionEntry<'notes'>;

/**
 * 论文排序的唯一真相：年份降序 → 月份降序 → slug 升序。
 *
 * 为什么三级键要写全：`getCollection()` 的返回顺序没有契约（官方原话是
 * non-deterministic and platform-dependent），而 `Array.prototype.sort` 的稳定性
 * 只保住「进排序那一刻」的次序——那个次序本身就是不可靠的。所以比较器自己写全
 * 每一级键，不依赖上游顺序。
 *
 * slug 在集合内强制唯一，所以永远有全序，不存在完全相等的并列。
 *
 * 排序里一律用 `entry.id`（frontmatter 的 `slug` 会覆盖自动生成的 id），
 * 不要写 `entry.slug`——那个属性在 Astro 7 已经不存在。
 */
export function sortPapers(entries: Paper[]): Paper[] {
  return [...entries].sort((a, b) => {
    if (a.data.year !== b.data.year) return b.data.year - a.data.year;
    if (a.data.month !== b.data.month) return b.data.month - a.data.month;
    // 不localeCompare：它受运行环境 locale 影响，构建机不同就可能换序。
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * 论文的取数入口：**排序 + 预检**都从这里走。
 *
 * 首页、论文列表页、论文详情页都调它，因此三处拿到的是同一套顺序，
 * 而预检也因此在每个路由单独构建时都会执行一次（静态生成器会把每个路由
 * 单独跑一遍；只在一处调，另一处单独构建时就没有防线）。
 */
export async function getSortedPapers(): Promise<Paper[]> {
  const papers = await getCollection('papers');
  assertPapersConsistent(papers);
  return sortPapers(papers);
}

/**
 * 项目排序的唯一真相：日期降序 → slug 升序。
 *
 * **第二级键必须有**：同一天做的两个项目，没有 `slug` 这一级就退化成依赖
 * `getCollection()` 的返回顺序，而那个顺序没有契约。slug 在集合内强制唯一，
 * 所以永远有全序。
 *
 * 日期比较用 `valueOf()`（内部是 Date 对象，来自 §5.5 的收窄写法）；
 * 比较器里一律用 `entry.id`，理由同 `sortPapers()`。
 */
export function sortProjects(entries: Project[]): Project[] {
  return [...entries].sort((a, b) => {
    const byDate = b.data.date.valueOf() - a.data.date.valueOf();
    if (byDate !== 0) return byDate;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * 项目的取数入口：**排序 + 预检**都从这里走。
 *
 * 首页项目栏与项目列表页、详情页都调它，因此拿到的是同一套顺序，预检也在每个
 * 路由单独构建时各执行一次。
 */
export async function getSortedProjects(): Promise<Project[]> {
  const projects = await getCollection('projects');
  assertProjectsConsistent(projects);
  return sortProjects(projects);
}

/**
 * 分享排序的唯一真相：日期降序 → slug 升序。
 *
 * **第二级键必须有**：同一天写两篇分享是很正常的事，没有 `slug` 这一级就退化成
 * 依赖 `getCollection()` 的返回顺序，而那个顺序没有契约（设计稿 §6.2 专门点了这一条）。
 * slug 在集合内强制唯一，所以永远有全序。
 *
 * 注意分享只有**两**级键（日期与 slug），论文才是三级（year / month / slug）——
 * 「每一级都要写全」说的是不能靠 sort 的稳定性去补，不是每条线都有三级。
 *
 * 比较器的写法与 `sortProjects()` 逐字同构：日期用 `valueOf()`，并列时比 `entry.id`。
 */
export function sortNotes(entries: Note[]): Note[] {
  return [...entries].sort((a, b) => {
    const byDate = b.data.date.valueOf() - a.data.date.valueOf();
    if (byDate !== 0) return byDate;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * 分享的取数入口：**排序 + 预检**都从这里走。
 *
 * 首页分享栏、分享列表页、分享详情页都调它，因此三处拿到的是同一套顺序，
 * 预检也因此在这三个路由各自单独构建时都会执行一次。
 */
export async function getSortedNotes(): Promise<Note[]> {
  const notes = await getCollection('notes');
  assertNotesConsistent(notes);
  return sortNotes(notes);
}
