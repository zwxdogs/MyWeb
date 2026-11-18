/**
 * 分享的页面描述：从正文首段自动截取。
 *
 * 用途**只有一个**：`<meta name="description">`。首页与列表页不显示摘要
 * ——这是「分享不设 `summary` 字段」能成立的前提（设计稿 §5.3、§10）。
 *
 * 输入是 **Markdown 原文**（`entry.body`，磁盘上未被改写的文本），所以不能简单
 * `slice(0, 100)`：图片语法没被改写过，前 100 个字符很可能是一串 `![](…)`。
 *
 * ⚠️ 这条属**社区做法、官方无摘要 API**（设计稿 §16 B4，`render()` 只返回
 * `Content` / `headings` / `remarkPluginFrontmatter`）。若上游改变 `entry.body`
 * 的形态（比如改成渲染后的 HTML），这个函数要跟着改。
 */

/** 截断长度：约 100 个字符，按码点计（中文一个字算一个），不是按字节。 */
const MAX_LENGTH = 100;

/** 一个 Markdown 图片：`![alt](url)`。判「整块是不是纯图片」与「剥掉它」共用这一个形状。 */
const IMAGE = /!\[[^\]]*\]\([^)]*\)/;

/** 标题块：ATX 标题 `#` ~ `######` 后面跟一个空白。 */
const HEADING_BLOCK = /^#{1,6}\s/;

/**
 * 从正文里取第一段可用文字当页面描述。
 *
 * 处理顺序照 §10 逐条来：按空行切块 → 跳过纯图片块与标题块 → 取第一个可用块
 * → 剥标记 → 截到约 100 字。
 *
 * **没有可用段落时返回空串**，调用方据此整项省略 `<meta name="description">`
 * ——不输出一个空的 description 标签。
 */
export function excerpt(markdown: string | undefined): string {
  if (markdown === undefined) return '';

  for (const block of markdown.split(/\r?\n\s*\r?\n/)) {
    const trimmed = block.trim();
    if (trimmed.length === 0) continue;

    // 标题块与纯图片块都不是「一段话」，跳过它们继续找下一块。
    if (HEADING_BLOCK.test(trimmed)) continue;
    if (isWholeImageBlock(trimmed)) continue;

    // 一块里既有图又有文字是常见写法（图 + 说明），这时整块算可用块，
    // 只是图片语法本身要被剥掉。
    const text = stripMarkup(trimmed);
    if (text.length > 0) return truncate(text);
  }

  return '';
}

/** 整块只有一个图片（前后允许空白）。这里不能用带 `g` 的 `IMAGE`，那会改动它的 `lastIndex`。 */
function isWholeImageBlock(block: string): boolean {
  const match = new RegExp(`^${IMAGE.source}$`).exec(block);
  return match !== null;
}

/**
 * 剥掉 Markdown 标记：图片整段删掉，链接只留文字，强调与行内代码去掉符号。
 *
 * **只剥标记，不改写作者的排版。** 具体说，标记外侧的空格一律保留：
 * `塞进来的 **一段正文**。` 得到的是「塞进来的 一段正文。」而不是「塞进来的一段正文。」。
 * 那个空格是原文里就有的分隔，规格 §10 第 4 步授权的是「剥掉标记符号」，不是
 * 「顺手按中文习惯重排空格」——后者会把 `我 想 说 一句话` 压成 `我想说一句话`。
 */
function stripMarkup(text: string): string {
  return (
    text
      // 图片必须排在链接前面：先换链接会把 `![alt](url)` 变成 `!alt`，留下一个感叹号。
      .replace(new RegExp(IMAGE.source, 'g'), '')
      // 链接只保留可读的文字。
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      /*
       * 强调与行内代码：去符号留内容。粗体先于斜体处理，否则 `**x**` 会剩一对星号。
       * 标记**里侧**的空白一起吃掉（`** 粗 **` 与 `**粗**` 得到同一结果）。
       */
      .replace(/\*\*[ \t]*([^*]+?)[ \t]*\*\*/g, '$1')
      .replace(/\*[ \t]*([^*]+?)[ \t]*\*/g, '$1')
      .replace(/`[ \t]*([^`]+?)[ \t]*`/g, '$1')
      // 合并连续空白：块内的软换行与多空格都收成一个空格。
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** 按码点截断；不超长的段落原样返回，不加省略号。 */
function truncate(text: string): string {
  const characters = [...text];
  if (characters.length <= MAX_LENGTH) return text;
  return `${characters.slice(0, MAX_LENGTH).join('')}…`;
}
