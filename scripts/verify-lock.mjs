/**
 * `verify` 与 `verify:notes` 共用的互斥锁。
 *
 * ## 为什么需要它
 *
 * 两个脚本都会清 `dist/`、跑构建，`notes-roundtrip.mjs` 还会临时往
 * `src/content/notes/` 塞一个探针条目。两件事同时干，两边都会给出**假的失败**。
 *
 * 这不是推演出来的。评审时两个 verify 撞在一起，输出里出现三条互相矛盾的失败：
 *
 * - 「内容目录 notes/roundtrip-probe 存在，但没有详情页产物」
 * - 「磁盘上有 1 条分享没有对应的详情页：roundtrip-probe」
 * - 「删除探针后构建失败（退出码 3221226505）」
 *
 * 三条都不是真的。真正发生的是：另一次运行在「读盘」与「删探针」之间，把探针
 * 塞了进来又删掉。**一个验收脚本被并发调用时给出假红，比它不检查更危险**——
 * 人会去查一个不存在的缺陷。
 *
 * ## 为什么 `verify:notes` 也必须持锁
 *
 * 第一版只给 `verify` 加了锁，漏了 `verify:notes`。但后者才是探针目录的主人：
 * 单独跑 `npm run verify:notes` 时它照样会清空并重建 `dist/`。所以锁要是只盖住
 * `verify`，`npm run verify` 与 `npm run verify:notes` 并发仍然会互抢——
 * 而那正是最初踩到的形态。
 *
 * ## 锁为什么放在仓库根，不放 `dist/` 里
 *
 * `dist/` 每轮都会被整个删掉重建。锁要是住在里面，会在 `rmSync(DIST)` 那一刻把
 * 自己抹掉，等于没有锁。
 *
 * ## 用法
 *
 * ```js
 * import { withVerifyLock } from './verify-lock.mjs';
 * withVerifyLock(() => { ... 真正的活 ... });   // 同步
 * ```
 *
 * 抢不到锁时它打印持锁者 pid 并以退出码 1 结束，**不动 `dist/`**。
 */

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));

/** 锁文件在仓库根。`scripts/` 的上一级就是仓库根。 */
export const LOCK_FILE = resolve(SCRIPTS_DIR, '..', '.verify.lock');

/**
 * 「锁已经在父进程手里」的标记，通过环境变量传给子进程。
 *
 * 为什么需要它：`verify` 的断言六会 `spawn` 一次 `notes-roundtrip.mjs`，而那个脚本
 * 自己也要拿同一把锁。父子共用一个锁文件，子进程一抢就是自死锁——实测会打出
 * 「另一次 verify 正在跑（持有者 pid=父进程的 pid）」，把断言六判红。
 *
 * 语义是「这个进程树已经持锁，别再抢」：父进程把标记放进子进程的环境变量，子进程
 * 见到它就跳过抢锁，也**不**负责释放（释放归父进程）。
 */
export const LOCK_ENV = 'VERIFY_LOCK_HELD';

/**
 * 拿到锁，跑 `work()`。
 *
 * `wx` 标志保证「不存在才创建」是原子的：两个进程同时抢，只有一个能成功。
 * 锁在 `process.on('exit')` 里释放，所以 `process.exit()`、`process.exitCode`、
 * 未捕获异常三条出路都不会漏放（三条都实测过会触发 `'exit'`）。
 *
 * 被强杀（SIGINT / 任务管理器结束进程）时锁会留下，所以报错信息里直接告诉人
 * 怎么清。
 */
export function withVerifyLock(work) {
  // 父进程已经持锁（见 LOCK_ENV 的注释）：直接干正事，不再抢、也不负责释放。
  if (process.env[LOCK_ENV] === '1') return work();

  try {
    writeFileSync(LOCK_FILE, `${process.pid}\n`, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let holder = '';
    try {
      holder = readFileSync(LOCK_FILE, 'utf8').trim();
    } catch {
      // 锁文件读不到就按「有人占着」处理，不猜。
    }
    console.error(
      `另一次 verify 正在跑（持有者 pid=${holder || '未知'}）。\n` +
        `它和这次会抢同一个 dist/ 与同一个分享探针目录，两边都会给出假的失败。\n` +
        `等它跑完再试；如果确认没有别的进程在跑（上次异常中断），删掉 ${LOCK_FILE} 再重试。`,
    );
    process.exit(1);
  }

  /*
   * 把「已持锁」这个事实写进环境变量，之后本进程 spawn 的任何子进程都会继承它。
   * 这是断言六不会自死锁的唯一原因。
   */
  process.env[LOCK_ENV] = '1';

  const release = () => rmSync(LOCK_FILE, { force: true });
  process.on('exit', release);
  try {
    return work();
  } finally {
    // `process.on('exit')` 已经兜住了异常路径，这里再放一次是为了**正常返回时立刻
    // 释放**：长驻的 Node 进程不会因为一次 verify 跑完就退出，锁不该压着别人等到
    // 进程结束。
    process.removeListener('exit', release);
    delete process.env[LOCK_ENV];
    release();
  }
}
