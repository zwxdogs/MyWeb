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

/** 纯图片块：整块就是一个 `![alt](url)`，前后允许空白。 */
const WHOLE_IMAGE_BLOCK = /^!\[[^\]]*\]\([^)]*\)$/;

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
    if (WHOLE_IMAGE_BLOCK.test(trimmed)) continue;

    // 一块里既有图又有文字是常见写法（图 + 说明），这时整块算可用块，
    // 只是图片语法本身要被剥掉。
    const text = stripMarkup(trimmed);
    if (text.length > 0) return truncate(text);
  }

  return '';
}

/** 剥掉 Markdown 标记：图片整段删掉，链接只留文字，强调与行内代码去掉符号。 */
function stripMarkup(text: string): string {
  return (
    text
      // 图片必须排在链接前面：先换链接会把 `![alt](url)` 变成 `!alt`，留下一个感叹号。
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      // 链接只保留可读的文字。
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      /*
       * 强调与行内代码：去符号留内容。粗体先于斜体处理，否则 `**x**` 会剩一对星号。
       *
       * 标记里侧的空白一起吃掉：`** 粗 **` 与 `**粗**` 应该得到同一个结果。
       */
      .replace(/\*\*\s*([^*]+?)\s*\*\*/g, '$1')
      .replace(/\*\s*([^*]+?)\s*\*/g, '$1')
      .replace(/`\s*([^`]+?)\s*`/g, '$1')
      /*
       * 两个中文字符之间的空格去掉。
       *
       * 删掉 `**` 之后会留下 `塞进来的 一段正文`——那个空格是标记两侧的排版产物，
       * 在中文里本来就是错的（中文不用空格分词）。这条规则与标记无关、只看字符类别，
       * 所以 `word **bold** word` 里英文单词之间的空格不会被误删。
       *
       * 只吃空格与制表符，**不吃换行**：Markdown 的软换行在渲染时是一个空格，
       * 块内换行该保留成空格（见下面那条「合并连续空白」）。
       */
      .replace(/(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])/g, '')
      // 合并连续空白：块内的换行与多空格都收成一个空格。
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
