import { getCollection, type CollectionEntry } from 'astro:content';
import { assertNotesConsistent } from './notes-preflight';
import { assertPapersConsistent } from './papers-preflight';
import { assertProfileComplete } from './profile-preflight';
import { assertProjectsConsistent } from './projects-preflight';

type Paper = CollectionEntry<'papers'>;
type Project = CollectionEntry<'projects'>;
type Note = CollectionEntry<'notes'>;
type Profile = CollectionEntry<'profile'>;

/**
 * 首页每栏最多显示几条。**三栏共用一个常量**：改这里一处，三栏一起变。
 *
 * 为什么是 3 而不是 2：骨架期真的填进了 2 篇论文 + 1 个项目。取 2 条，论文栏刚好填满，
 * 「不足 N 条」那条分支永远不触发；取 3 条，骨架当场把「只有 1 个项目」渲染一遍。
 *
 * 注意这个常量只管**显示上限**，不管「查看全部 →」——那条判据看的是**总数**，
 * 两者混用会在「正好 3 条」时出错（设计稿 §7.3）。
 */
export const HOME_LIMIT = 3;

/**
 * 某栏该渲染哪几条：降级规则的前两档。
 *
 * - `0` 条 → 原样空数组，调用方渲染空态；
 * - `1 … HOME_LIMIT` 条 → 全部返回，**不补占位、不留白、不重复**；
 * - 更多 → 取前 `HOME_LIMIT` 条。
 *
 * 这就是 `slice(0, HOME_LIMIT)` 的全部行为，单独抽成函数不是为少写一个字，
 * 而是为了让「三档降级」在代码里只出现一次——首页三栏都调它，
 * 谁也别再手写 `slice`。
 */
export function takeHome<T>(entries: readonly T[]): T[] {
  return entries.slice(0, HOME_LIMIT);
}

/**
 * 某栏要不要显示「查看全部 →」。
 *
 * **判据是总数 > HOME_LIMIT，不是「渲染了几条」**：正好 3 条时点进去还是这 3 条，
 * 那个链接是真冗余；一旦有第 4 条就需要出口，而人肉记「什么时候加这个链接」不可能。
 * 所以调用方必须把**未切片的全集长度**传进来，不能传 `takeHome()` 的结果。
 */
export function shouldShowViewAll(total: number): boolean {
  return total > HOME_LIMIT;
}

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

/**
 * 个人介绍的取数入口：**整个站点只有这一条**，没有排序可言。
 *
 * 为什么认「集合里唯一这一条」而不是 `getEntry('profile', 'profile')`：
 *
 * 后者**现在确实能取到**——frontmatter 里的 `slug: profile` 覆盖了自动生成的 id
 * （设计稿 §6.3），实测 `entry.id` 就是 `profile`。但它成立的前提是「作者记得写
 * `slug: profile`」：一旦这行被删掉，自动生成的 id 会退化成 `"index"`
 * （`base` 直接指向 `src/content/profile` 时，源码的 `/\/index$/` 要求 index 前面
 * 还有路径段），于是 `getEntry('profile', 'profile')` 返回 `undefined` 并只打一条
 * 容易淹没的 warning——首页最上面那段介绍就静默变成空白。
 *
 * 所以这里不靠 id 认条目：`slug: z.literal('profile')` 已经钉死了「必须有那行」，
 * 而这条预检负责「必须有且只有一条、正文必须非空」。三者各管一件事，不重叠。
 *
 * **取不到时构建必须失败并点名报错**，不静默渲染空白页：首页最上面那段介绍
 * 空着，是整个站点最难看出来的坏掉。
 */
export async function getProfile(): Promise<Profile> {
  const entries = await getCollection('profile');
  assertProfileComplete(entries);
  return entries[0];
}
