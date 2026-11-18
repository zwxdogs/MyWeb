// 扫一遍所有已跟踪的文本文件，确认没有一个是非 UTF-8。
// 起因：我用 PowerShell 的 Add-Content 往 .gitignore 追加内容，把整个文件写成了
// GBK，提交进仓库后成为全仓库唯一一个非 UTF-8 的已跟踪文本文件。
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// `git ls-files` 会给非 ASCII 路径加引号并转义，用 -z 拿原始字节，避免反解析。
const files = execSync('git ls-files -z', { encoding: 'buffer' })
  .toString('utf8')
  .split('\0')
  .filter((file) => file.length > 0);

const BINARY = /\.(webp|png|jpg|jpeg|gif|ico|woff2?|ttf|otf|pdf|zip|avif)$/i;

let bad = 0;
let checked = 0;
for (const file of files) {
  if (BINARY.test(file)) continue;
  checked += 1;
  const bytes = readFileSync(file);
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    bad += 1;
    console.log(`✗ 非 UTF-8：${file}（${bytes.length} 字节）`);
  }
}
console.log(`\n检查了 ${checked} 个已跟踪的文本文件，${bad === 0 ? '全部是合法 UTF-8。' : `${bad} 个不是 UTF-8。`}`);
process.exit(bad === 0 ? 0 : 1);
