import { Marked, type MarkedExtension, type Tokens } from 'marked';

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

/** Links may point to web pages, mail addresses or paths on this site, nothing else. */
export function isSafeUrl(href: string): boolean {
  const value = href.trim();
  if (/^(https?:|mailto:)/i.test(value)) return true;
  // relative links have no scheme at all
  return !/^[a-z][a-z0-9+.-]*:/i.test(value);
}

const options: MarkedExtension = {
  gfm: true,
  breaks: false,
  renderer: {
    // instructions are written by project managers but read by everyone, so
    // raw HTML is shown as text instead of being rendered
    html(token: Tokens.HTML | Tokens.Tag) {
      return escapeHtml(token.text);
    },
  },
  walkTokens(token) {
    if ((token.type === 'link' || token.type === 'image') && !isSafeUrl(token.href)) {
      token.href = '#';
    }
  },
};

const marked = new Marked(options);

/**
 * For text that came in with a task. It is often written by somebody outside,
 * a model or a customer, and a picture in it would make every annotator's
 * browser call an address nobody checked. A picture is a link here.
 */
const markedRow = new Marked(options, {
  renderer: {
    image(token: Tokens.Image) {
      return `<a href="${escapeHtml(token.href)}">${escapeHtml(token.text || token.href)}</a>`;
    },
  },
});

/** Renders project instructions (Markdown) to HTML for display. */
export function renderMarkdown(source: string): string {
  if (!source.trim()) return '';
  return marked.parse(source, { async: false });
}

/**
 * The other sites a text loads pictures from when it is shown. Whoever takes
 * over instructions written elsewhere should know: every annotator's browser
 * will call them.
 */
export function pictureHosts(source: string): string[] {
  const hosts = new Set<string>();
  marked.walkTokens(marked.lexer(source), (token) => {
    if (token.type !== 'image' || !isSafeUrl(token.href)) return;
    // a path on this site has the host of the base and is left out
    const base = 'http://this-site.invalid';
    if (!URL.canParse(token.href, base)) return;
    const { host } = new URL(token.href, base);
    if (host && host !== 'this-site.invalid') hosts.add(host);
  });
  return [...hosts].sort();
}

/** Renders a Markdown field of a task's row: the same rules, and pictures are links. */
export function renderRowMarkdown(source: string): string {
  if (!source.trim()) return '';
  return markedRow.parse(source, { async: false });
}

/**
 * Moves the headings of rendered Markdown so that its top one is `level`, for
 * a text in the middle of a page that has headings of its own. Raw HTML in
 * the source was escaped, so every tag found here is one the renderer wrote.
 */
export function withHeadingsFrom(html: string, level: number): string {
  const depths = [...html.matchAll(/<h([1-6])>/g)].map((m) => Number(m[1]));
  if (depths.length === 0) return html;
  const shift = level - Math.min(...depths);
  return html.replace(
    /<(\/?)h([1-6])>/g,
    (_, close: string, depth: string) => `<${close}h${Math.min(6, Number(depth) + shift)}>`,
  );
}

/**
 * Lets the keyboard reach the code blocks of rendered Markdown, which scroll
 * sideways when a line is long. As above, every tag here is the renderer's.
 */
export function withReachableCode(html: string): string {
  return html.replace(/<pre>/g, '<pre tabindex="0" role="group" aria-label="Code">');
}
