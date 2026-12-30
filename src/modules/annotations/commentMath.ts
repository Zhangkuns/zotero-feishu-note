import { Marked, type Token, type Tokens } from "marked";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";

export interface CommentTextStyle {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  underline?: boolean;
  mark?: boolean;
  sub?: boolean;
  sup?: boolean;
  code?: boolean;
  heading?: number;
  link?: string;
}

export type CommentMathSegment =
  | { type: "text"; value: string; style?: CommentTextStyle }
  | { type: "math"; tex: string; display: boolean }
  | { type: "codeBlock"; value: string; language?: string };

export interface ExtractedMath {
  tex: string;
  display: boolean;
  raw: string;
}

export interface ParsedCommentMarkdown {
  tokens: Token[];
  math: ExtractedMath[];
  hasMath: boolean;
  hasRichText: boolean;
}

export interface RenderCommentMarkdownOptions {
  parseSvg?: (svgMarkup: string) => Element | undefined;
  openLink?: (url: string) => void;
  renderMermaid?: (source: string, fallback: HTMLElement) => HTMLElement;
}

const MATH_PLACEHOLDER_START = "\uE000ZFNMATH";
const MATH_PLACEHOLDER_END = "\uE001";
const MATH_PLACEHOLDER_RE = /\uE000ZFNMATH(\d+)\uE001/g;

const SAFE_INLINE_HTML_TAGS = new Set([
  "b",
  "strong",
  "i",
  "em",
  "sub",
  "sup",
  "code",
  "br",
  "s",
  "del",
  "u",
  "mark",
]);

const markedParser = new Marked({
  gfm: true,
  breaks: true,
});

const MAX_SVG_CACHE = 500;
const svgCache = new Map<string, string | null>();

let mathDocument: {
  convert: (tex: string, options: { display: boolean }) => any;
} | null = null;
let adaptorInstance: ReturnType<typeof liteAdaptor> | null = null;

function ensureMathJax(): {
  adaptor: ReturnType<typeof liteAdaptor>;
  doc: { convert: (tex: string, options: { display: boolean }) => any };
} {
  if (!mathDocument || !adaptorInstance) {
    adaptorInstance = liteAdaptor();
    RegisterHTMLHandler(adaptorInstance);
    const tex = new TeX({ packages: AllPackages });
    const svg = new SVG({ fontCache: "none" });
    mathDocument = mathjax.document("", { InputJax: tex, OutputJax: svg });
  }
  return { adaptor: adaptorInstance, doc: mathDocument };
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function findUnescaped(text: string, needle: string, from: number): number {
  let pos = from;
  while (pos < text.length) {
    const found = text.indexOf(needle, pos);
    if (found < 0) return -1;
    if (!isEscaped(text, found)) return found;
    pos = found + needle.length;
  }
  return -1;
}

function findInlineDollarEnd(text: string, start: number): number {
  let pos = start;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === "\n") return -1;
    if (ch === "$" && !isEscaped(text, pos)) {
      if (text[pos + 1] === "$") return -1;
      const inner = text.slice(start, pos);
      if (!inner.trim()) return -1;
      // Avoid matching currency spans like "$10 and $20" unless LaTeX commands exist.
      if (/^\s|\s$/.test(inner)) return -1;
      if (/^\d[\d.,]*$/.test(inner) && !/[\\^_{}]/.test(inner)) {
        return -1;
      }
      if (pos + 1 < text.length && /\d/.test(text[pos + 1])) return -1;
      return pos;
    }
    pos++;
  }
  return -1;
}

function findInlineCodeSpanEnd(text: string, start: number): number {
  let tickCount = 0;
  while (start + tickCount < text.length && text[start + tickCount] === "`") {
    tickCount++;
  }
  let pos = start + tickCount;
  while (pos < text.length) {
    if (text[pos] === "\n" && text[pos + 1] === "\n") return -1;
    if (text[pos] === "`") {
      let run = 0;
      while (pos + run < text.length && text[pos + run] === "`") {
        run++;
      }
      if (run === tickCount) {
        return pos + run;
      }
      pos += run;
      continue;
    }
    pos++;
  }
  return -1;
}

function extractCommentMath(input: string): {
  masked: string;
  math: ExtractedMath[];
} {
  const text = input.replace(/\r\n?/g, "\n");
  const math: ExtractedMath[] = [];
  let out = "";
  let i = 0;

  const pushMath = (tex: string, display: boolean, raw: string) => {
    const index = math.length;
    math.push({ tex, display, raw });
    out += `${MATH_PLACEHOLDER_START}${index}${MATH_PLACEHOLDER_END}`;
  };

  while (i < text.length) {
    const atLineStart = i === 0 || text[i - 1] === "\n";

    // Skip fenced code blocks so shell variables like $HOME are never parsed as math.
    if (atLineStart) {
      const lineEnd = text.indexOf("\n", i);
      const line = text.slice(i, lineEnd < 0 ? text.length : lineEnd);
      const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (fenceMatch) {
        const fence = fenceMatch[1];
        const fenceChar = fence[0];
        const closer = new RegExp(
          `^[ \\t]*${fenceChar === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`,
        );
        let cursor = lineEnd < 0 ? text.length : lineEnd + 1;
        while (cursor < text.length) {
          const nextEnd = text.indexOf("\n", cursor);
          const nextLine = text.slice(
            cursor,
            nextEnd < 0 ? text.length : nextEnd,
          );
          cursor = nextEnd < 0 ? text.length : nextEnd + 1;
          if (closer.test(nextLine)) break;
        }
        out += text.slice(i, cursor);
        i = cursor;
        continue;
      }
    }

    const ch = text[i];

    // Skip inline code spans (`...` or ``...``).
    if (ch === "`" && !isEscaped(text, i)) {
      const end = findInlineCodeSpanEnd(text, i);
      if (end > i) {
        out += text.slice(i, end);
        i = end;
        continue;
      }
    }

    // Dollar math delimiters: $$...$$ and $...$.
    if (ch === "$" && !isEscaped(text, i)) {
      if (text[i + 1] === "$") {
        const end = findUnescaped(text, "$$", i + 2);
        if (end > i + 2) {
          const inner = text.slice(i + 2, end).trim();
          if (inner) {
            pushMath(inner, true, text.slice(i, end + 2));
            i = end + 2;
            continue;
          }
        }
      } else if (i === 0 || !/\d/.test(text[i - 1])) {
        const end = findInlineDollarEnd(text, i + 1);
        if (end > i + 1) {
          const inner = text.slice(i + 1, end).trim();
          if (inner) {
            pushMath(inner, false, text.slice(i, end + 1));
            i = end + 1;
            continue;
          }
        }
      }
    }

    // Backslash math delimiters: \[...\] and \(...\).
    if (ch === "\\" && !isEscaped(text, i)) {
      if (text[i + 1] === "[") {
        const end = findUnescaped(text, "\\]", i + 2);
        if (end > i + 2) {
          const inner = text.slice(i + 2, end).trim();
          if (inner) {
            pushMath(inner, true, text.slice(i, end + 2));
            i = end + 2;
            continue;
          }
        }
      } else if (text[i + 1] === "(") {
        const end = findUnescaped(text, "\\)", i + 2);
        if (end > i + 2) {
          const inner = text.slice(i + 2, end).trim();
          if (inner) {
            pushMath(inner, false, text.slice(i, end + 2));
            i = end + 2;
            continue;
          }
        }
      }
    }

    out += ch;
    i++;
  }

  return { masked: out, math };
}

interface ParsedHtmlTag {
  tag: string;
  closing: boolean;
  selfClosing: boolean;
}

function parseSafeHtmlTag(raw: string): ParsedHtmlTag | undefined {
  const trimmed = raw.trim();
  const match = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*?)?(\/?)>$/.exec(
    trimmed,
  );
  if (!match) return undefined;
  const tag = match[2].toLowerCase();
  if (!SAFE_INLINE_HTML_TAGS.has(tag)) return undefined;
  const closing = Boolean(match[1]);
  const selfClosing = Boolean(match[3]) || tag === "br";
  if (closing && selfClosing && tag !== "br") return undefined;
  return { tag, closing, selfClosing };
}

function isSafeHttpUrl(href: string | null | undefined): href is string {
  return Boolean(href && /^https?:\/\/[^\s]+$/i.test(href.trim()));
}

function restoreRawMath(text: string, math: ExtractedMath[]): string {
  return text.replace(MATH_PLACEHOLDER_RE, (_, indexText: string) => {
    const entry = math[Number(indexText)];
    return entry ? entry.raw : "";
  });
}

function containsRichInlineTokens(tokens: Token[] | undefined): boolean {
  if (!tokens?.length) return false;
  for (const token of tokens) {
    switch (token.type) {
      case "text": {
        const nested = (token as Tokens.Text).tokens;
        if (nested && containsRichInlineTokens(nested)) return true;
        break;
      }
      case "br":
        break;
      case "html": {
        if (parseSafeHtmlTag((token as Tokens.HTML).raw)) return true;
        break;
      }
      case "strong":
      case "em":
      case "del":
      case "codespan":
      case "link":
      case "image":
      case "escape":
      case "checkbox":
        return true;
      default:
        break;
    }
  }
  return false;
}

function containsRichBlockTokens(tokens: Token[]): boolean {
  for (const token of tokens) {
    switch (token.type) {
      case "space":
      case "def":
        break;
      case "paragraph": {
        if (containsRichInlineTokens((token as Tokens.Paragraph).tokens)) {
          return true;
        }
        break;
      }
      case "html": {
        const raw = (token as Tokens.HTML).text;
        const firstTag = /^<[^>]+>/.exec(raw.trim())?.[0];
        if (firstTag && parseSafeHtmlTag(firstTag)) {
          return true;
        }
        break;
      }
      case "table":
      case "heading":
      case "list":
      case "blockquote":
      case "code":
      case "hr":
        return true;
      default:
        break;
    }
  }
  return false;
}

export function parseCommentMarkdown(text: string): ParsedCommentMarkdown {
  if (!text) {
    return { tokens: [], math: [], hasMath: false, hasRichText: false };
  }
  const { masked, math } = extractCommentMath(text);
  const tokens = markedParser.lexer(masked);
  const hasMath = math.length > 0;
  const hasRichText = hasMath || containsRichBlockTokens(tokens);
  return { tokens, math, hasMath, hasRichText };
}

function htmlTagStyle(tag: string): CommentTextStyle {
  switch (tag) {
    case "b":
    case "strong":
      return { bold: true };
    case "i":
    case "em":
      return { italic: true };
    case "s":
    case "del":
      return { strike: true };
    case "u":
      return { underline: true };
    case "mark":
      return { mark: true };
    case "sub":
      return { sub: true };
    case "sup":
      return { sup: true };
    case "code":
      return { code: true };
    default:
      return {};
  }
}

function appendSegmentText(
  segments: CommentMathSegment[],
  value: string,
  style: CommentTextStyle,
): void {
  if (!value) return;
  const hasStyle = Object.keys(style).length > 0;
  const last = segments[segments.length - 1];
  if (
    last?.type === "text" &&
    JSON.stringify(last.style || {}) === JSON.stringify(style)
  ) {
    last.value += value;
    return;
  }
  segments.push(
    hasStyle
      ? { type: "text", value, style: { ...style } }
      : { type: "text", value },
  );
}

function emitTextWithMathSegments(
  raw: string,
  style: CommentTextStyle,
  math: ExtractedMath[],
  segments: CommentMathSegment[],
): void {
  MATH_PLACEHOLDER_RE.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MATH_PLACEHOLDER_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      appendSegmentText(segments, raw.slice(lastIndex, match.index), style);
    }
    const entry = math[Number(match[1])];
    if (entry) {
      segments.push({ type: "math", tex: entry.tex, display: entry.display });
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < raw.length) {
    appendSegmentText(segments, raw.slice(lastIndex), style);
  }
}

function collectInlineSegments(
  tokens: Token[] | undefined,
  baseStyle: CommentTextStyle,
  math: ExtractedMath[],
  segments: CommentMathSegment[],
): void {
  if (!tokens?.length) return;
  const tagStack: { tag: string; style: CommentTextStyle }[] = [];

  const currentStyle = (): CommentTextStyle => {
    let merged: CommentTextStyle = { ...baseStyle };
    for (const item of tagStack) {
      merged = { ...merged, ...item.style };
    }
    return merged;
  };

  for (const token of tokens) {
    switch (token.type) {
      case "text": {
        const textToken = token as Tokens.Text;
        if (textToken.tokens?.length) {
          collectInlineSegments(
            textToken.tokens,
            currentStyle(),
            math,
            segments,
          );
        } else {
          emitTextWithMathSegments(
            textToken.text,
            currentStyle(),
            math,
            segments,
          );
        }
        break;
      }
      case "escape": {
        emitTextWithMathSegments(
          (token as Tokens.Escape).text,
          currentStyle(),
          math,
          segments,
        );
        break;
      }
      case "br": {
        appendSegmentText(segments, "\n", currentStyle());
        break;
      }
      case "strong": {
        collectInlineSegments(
          (token as Tokens.Strong).tokens,
          { ...currentStyle(), bold: true },
          math,
          segments,
        );
        break;
      }
      case "em": {
        collectInlineSegments(
          (token as Tokens.Em).tokens,
          { ...currentStyle(), italic: true },
          math,
          segments,
        );
        break;
      }
      case "del": {
        collectInlineSegments(
          (token as Tokens.Del).tokens,
          { ...currentStyle(), strike: true },
          math,
          segments,
        );
        break;
      }
      case "codespan": {
        appendSegmentText(
          segments,
          restoreRawMath((token as Tokens.Codespan).text, math),
          { ...currentStyle(), code: true },
        );
        break;
      }
      case "link": {
        const linkToken = token as Tokens.Link;
        const href = isSafeHttpUrl(linkToken.href) ? linkToken.href : undefined;
        const style = href ? { ...currentStyle(), link: href } : currentStyle();
        if (linkToken.tokens?.length) {
          collectInlineSegments(linkToken.tokens, style, math, segments);
        } else {
          emitTextWithMathSegments(linkToken.text, style, math, segments);
        }
        break;
      }
      case "image": {
        const imageToken = token as Tokens.Image;
        const label = imageToken.text || imageToken.href;
        const style = isSafeHttpUrl(imageToken.href)
          ? { ...currentStyle(), link: imageToken.href }
          : currentStyle();
        emitTextWithMathSegments(label, style, math, segments);
        break;
      }
      case "html": {
        const raw = (token as Tokens.HTML).raw;
        const parsedTag = parseSafeHtmlTag(raw);
        if (!parsedTag) {
          emitTextWithMathSegments(raw, currentStyle(), math, segments);
        } else if (parsedTag.tag === "br") {
          appendSegmentText(segments, "\n", currentStyle());
        } else if (parsedTag.closing) {
          for (let idx = tagStack.length - 1; idx >= 0; idx--) {
            if (tagStack[idx].tag === parsedTag.tag) {
              tagStack.splice(idx, 1);
              break;
            }
          }
        } else if (!parsedTag.selfClosing) {
          tagStack.push({
            tag: parsedTag.tag,
            style: htmlTagStyle(parsedTag.tag),
          });
        }
        break;
      }
      default:
        break;
    }
  }
}

function collectBlockSegments(
  tokens: Token[],
  math: ExtractedMath[],
  segments: CommentMathSegment[],
): void {
  let first = true;
  const separate = () => {
    if (!first) {
      appendSegmentText(segments, "\n", {});
    }
    first = false;
  };

  for (const token of tokens) {
    switch (token.type) {
      case "space":
      case "def":
        break;
      case "code": {
        first = false;
        const codeToken = token as Tokens.Code;
        const language = codeToken.lang?.trim() || undefined;
        segments.push({
          type: "codeBlock",
          value: restoreRawMath(codeToken.text, math),
          ...(language ? { language } : {}),
        });
        break;
      }
      case "heading": {
        separate();
        const headingToken = token as Tokens.Heading;
        collectInlineSegments(
          headingToken.tokens,
          { heading: headingToken.depth },
          math,
          segments,
        );
        break;
      }
      case "paragraph": {
        separate();
        collectInlineSegments(
          (token as Tokens.Paragraph).tokens,
          {},
          math,
          segments,
        );
        break;
      }
      case "blockquote": {
        separate();
        collectBlockSegments(
          (token as Tokens.Blockquote).tokens,
          math,
          segments,
        );
        break;
      }
      case "list": {
        separate();
        const listToken = token as Tokens.List;
        for (let idx = 0; idx < listToken.items.length; idx++) {
          if (idx > 0) appendSegmentText(segments, "\n", {});
          const item = listToken.items[idx];
          const prefix = item.task
            ? item.checked
              ? "☑ "
              : "☐ "
            : listToken.ordered
              ? `${Number(listToken.start || 1) + idx}. `
              : "• ";
          appendSegmentText(segments, prefix, {});
          collectBlockSegments(
            item.tokens.filter((child) => child.type !== "checkbox"),
            math,
            segments,
          );
        }
        break;
      }
      case "table": {
        separate();
        const tableToken = token as Tokens.Table;
        const rows = [tableToken.header, ...tableToken.rows];
        for (let r = 0; r < rows.length; r++) {
          if (r > 0) appendSegmentText(segments, "\n", {});
          const row = rows[r];
          for (let c = 0; c < row.length; c++) {
            if (c > 0) appendSegmentText(segments, " | ", {});
            collectInlineSegments(
              row[c].tokens,
              r === 0 ? { bold: true } : {},
              math,
              segments,
            );
          }
        }
        break;
      }
      case "hr": {
        separate();
        appendSegmentText(segments, "---", {});
        break;
      }
      case "html": {
        separate();
        const raw = (token as Tokens.HTML).text;
        const firstTag = /^<[^>]+>/.exec(raw.trim())?.[0];
        if (firstTag && parseSafeHtmlTag(firstTag)) {
          collectInlineSegments(
            markedParser.Lexer.lexInline(raw),
            {},
            math,
            segments,
          );
        } else {
          emitTextWithMathSegments(raw, {}, math, segments);
        }
        break;
      }
      case "text": {
        const textToken = token as Tokens.Text;
        if (textToken.tokens?.length) {
          collectInlineSegments(textToken.tokens, {}, math, segments);
        } else {
          emitTextWithMathSegments(textToken.text, {}, math, segments);
        }
        break;
      }
      default:
        break;
    }
  }
}

export function tokenizeCommentMath(text: string): CommentMathSegment[] {
  if (!text) return [];
  const parsed = parseCommentMarkdown(text);
  const segments: CommentMathSegment[] = [];
  collectBlockSegments(parsed.tokens, parsed.math, segments);
  return segments;
}

export function hasCommentMath(text: string): boolean {
  if (
    !text ||
    (!text.includes("$") && !text.includes("\\(") && !text.includes("\\["))
  ) {
    return false;
  }
  return extractCommentMath(text).math.length > 0;
}

export function hasCommentRichText(text: string): boolean {
  if (!text) return false;
  return parseCommentMarkdown(text).hasRichText;
}

export function renderCommentMarkdownToFragment(
  doc: Document,
  text: string,
  options: RenderCommentMarkdownOptions = {},
): DocumentFragment {
  const fragment = doc.createDocumentFragment();
  if (!text) return fragment;
  const parsed = parseCommentMarkdown(text);
  renderBlockTokens(doc, fragment, parsed.tokens, parsed.math, options);
  return fragment;
}

function appendMathOrText(
  doc: Document,
  parent: Node,
  raw: string,
  math: ExtractedMath[],
  options: RenderCommentMarkdownOptions,
): void {
  MATH_PLACEHOLDER_RE.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MATH_PLACEHOLDER_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(doc.createTextNode(raw.slice(lastIndex, match.index)));
    }
    const entry = math[Number(match[1])];
    if (entry) {
      const svgMarkup = renderLatexToSvg(entry.tex, entry.display);
      const svgEl =
        svgMarkup && options.parseSvg ? options.parseSvg(svgMarkup) : undefined;
      if (!svgEl) {
        parent.appendChild(doc.createTextNode(entry.raw));
      } else {
        const wrapper = doc.createElement(entry.display ? "div" : "span");
        wrapper.className = entry.display
          ? "zfn-math-block"
          : "zfn-math-inline";
        wrapper.setAttribute("data-tex", entry.tex);
        wrapper.appendChild(svgEl);
        parent.appendChild(wrapper);
      }
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < raw.length) {
    parent.appendChild(doc.createTextNode(raw.slice(lastIndex)));
  }
}

function createLinkElement(
  doc: Document,
  href: string,
  options: RenderCommentMarkdownOptions,
): HTMLElement {
  const anchor = doc.createElement("a");
  anchor.setAttribute("href", href);
  anchor.addEventListener("click", (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    options.openLink?.(href);
  });
  return anchor;
}

function renderInlineTokens(
  doc: Document,
  parent: Node,
  tokens: Token[] | undefined,
  math: ExtractedMath[],
  options: RenderCommentMarkdownOptions,
): void {
  if (!tokens?.length) return;
  const stack: { tag: string; element: Element }[] = [];
  const currentHost = (): Node =>
    stack.length ? stack[stack.length - 1].element : parent;

  for (const token of tokens) {
    switch (token.type) {
      case "text": {
        const textToken = token as Tokens.Text;
        if (textToken.tokens?.length) {
          renderInlineTokens(
            doc,
            currentHost(),
            textToken.tokens,
            math,
            options,
          );
        } else {
          appendMathOrText(doc, currentHost(), textToken.text, math, options);
        }
        break;
      }
      case "escape": {
        appendMathOrText(
          doc,
          currentHost(),
          (token as Tokens.Escape).text,
          math,
          options,
        );
        break;
      }
      case "br": {
        currentHost().appendChild(doc.createElement("br"));
        break;
      }
      case "strong": {
        const strong = doc.createElement("strong");
        renderInlineTokens(
          doc,
          strong,
          (token as Tokens.Strong).tokens,
          math,
          options,
        );
        currentHost().appendChild(strong);
        break;
      }
      case "em": {
        const em = doc.createElement("em");
        renderInlineTokens(doc, em, (token as Tokens.Em).tokens, math, options);
        currentHost().appendChild(em);
        break;
      }
      case "del": {
        const del = doc.createElement("del");
        renderInlineTokens(
          doc,
          del,
          (token as Tokens.Del).tokens,
          math,
          options,
        );
        currentHost().appendChild(del);
        break;
      }
      case "codespan": {
        const code = doc.createElement("code");
        code.className = "zfn-comment-inline-code";
        code.textContent = restoreRawMath(
          (token as Tokens.Codespan).text,
          math,
        );
        currentHost().appendChild(code);
        break;
      }
      case "link": {
        const linkToken = token as Tokens.Link;
        if (isSafeHttpUrl(linkToken.href)) {
          const anchor = createLinkElement(doc, linkToken.href, options);
          if (linkToken.title) anchor.setAttribute("title", linkToken.title);
          if (linkToken.tokens?.length) {
            renderInlineTokens(doc, anchor, linkToken.tokens, math, options);
          } else {
            appendMathOrText(doc, anchor, linkToken.text, math, options);
          }
          currentHost().appendChild(anchor);
        } else if (linkToken.tokens?.length) {
          renderInlineTokens(
            doc,
            currentHost(),
            linkToken.tokens,
            math,
            options,
          );
        } else {
          appendMathOrText(doc, currentHost(), linkToken.text, math, options);
        }
        break;
      }
      case "image": {
        const imageToken = token as Tokens.Image;
        if (isSafeHttpUrl(imageToken.href)) {
          const anchor = createLinkElement(doc, imageToken.href, options);
          anchor.className = "zfn-md-image-link";
          if (imageToken.title) anchor.setAttribute("title", imageToken.title);
          anchor.textContent = imageToken.text || imageToken.href;
          currentHost().appendChild(anchor);
        } else {
          appendMathOrText(
            doc,
            currentHost(),
            imageToken.text || imageToken.raw,
            math,
            options,
          );
        }
        break;
      }
      case "html": {
        const raw = (token as Tokens.HTML).raw;
        const parsedTag = parseSafeHtmlTag(raw);
        if (!parsedTag) {
          appendMathOrText(doc, currentHost(), raw, math, options);
        } else if (parsedTag.tag === "br") {
          currentHost().appendChild(doc.createElement("br"));
        } else if (parsedTag.closing) {
          for (let idx = stack.length - 1; idx >= 0; idx--) {
            if (stack[idx].tag === parsedTag.tag) {
              stack.splice(idx);
              break;
            }
          }
        } else if (!parsedTag.selfClosing) {
          const el = doc.createElement(parsedTag.tag);
          if (parsedTag.tag === "code") {
            el.className = "zfn-comment-inline-code";
          }
          currentHost().appendChild(el);
          stack.push({ tag: parsedTag.tag, element: el });
        }
        break;
      }
      default:
        break;
    }
  }
}

function renderBlockTokens(
  doc: Document,
  parent: Node,
  tokens: Token[],
  math: ExtractedMath[],
  options: RenderCommentMarkdownOptions,
): void {
  for (const token of tokens) {
    switch (token.type) {
      case "space":
      case "def":
      case "checkbox":
        break;
      case "heading": {
        const headingToken = token as Tokens.Heading;
        const level = Math.max(1, Math.min(6, headingToken.depth));
        const heading = doc.createElement(`h${level}`);
        renderInlineTokens(doc, heading, headingToken.tokens, math, options);
        parent.appendChild(heading);
        break;
      }
      case "paragraph": {
        const p = doc.createElement("p");
        renderInlineTokens(
          doc,
          p,
          (token as Tokens.Paragraph).tokens,
          math,
          options,
        );
        parent.appendChild(p);
        break;
      }
      case "code": {
        const codeToken = token as Tokens.Code;
        const pre = doc.createElement("pre");
        pre.className = "zfn-comment-code-block";
        const code = doc.createElement("code");
        if (codeToken.lang?.trim()) {
          code.setAttribute("data-lang", codeToken.lang.trim());
        }
        const source = restoreRawMath(codeToken.text, math);
        code.textContent = source;
        pre.appendChild(code);
        const language = codeToken.lang
          ?.trim()
          .split(/\s+/, 1)[0]
          .toLowerCase();
        parent.appendChild(
          language === "mermaid" && options.renderMermaid
            ? options.renderMermaid(source, pre)
            : pre,
        );
        break;
      }
      case "blockquote": {
        const blockquote = doc.createElement("blockquote");
        renderBlockTokens(
          doc,
          blockquote,
          (token as Tokens.Blockquote).tokens,
          math,
          options,
        );
        parent.appendChild(blockquote);
        break;
      }
      case "list": {
        const listToken = token as Tokens.List;
        const listEl = doc.createElement(listToken.ordered ? "ol" : "ul");
        if (
          listToken.ordered &&
          typeof listToken.start === "number" &&
          listToken.start !== 1
        ) {
          listEl.setAttribute("start", String(listToken.start));
        }
        for (const item of listToken.items) {
          const li = doc.createElement("li");
          if (item.task) {
            li.className = "zfn-md-task-item";
            const box = doc.createElement("span");
            box.className = "zfn-md-checkbox";
            box.setAttribute("data-checked", item.checked ? "true" : "false");
            box.textContent = item.checked ? "☑" : "☐";
            li.appendChild(box);
          }
          renderBlockTokens(doc, li, item.tokens, math, options);
          listEl.appendChild(li);
        }
        parent.appendChild(listEl);
        break;
      }
      case "table": {
        const tableToken = token as Tokens.Table;
        const wrap = doc.createElement("div");
        wrap.className = "zfn-md-table-wrap";
        const table = doc.createElement("table");
        table.className = "zfn-md-table";

        const thead = doc.createElement("thead");
        const headerRow = doc.createElement("tr");
        for (let c = 0; c < tableToken.header.length; c++) {
          const cell = tableToken.header[c];
          const th = doc.createElement("th");
          const align = tableToken.align[c] || cell.align;
          if (align) {
            (th as HTMLElement).style.textAlign = align;
          }
          renderInlineTokens(doc, th, cell.tokens, math, options);
          headerRow.appendChild(th);
        }
        thead.appendChild(headerRow);
        table.appendChild(thead);

        if (tableToken.rows.length) {
          const tbody = doc.createElement("tbody");
          for (const row of tableToken.rows) {
            const tr = doc.createElement("tr");
            for (let c = 0; c < row.length; c++) {
              const cell = row[c];
              const td = doc.createElement("td");
              const align = tableToken.align[c] || cell.align;
              if (align) {
                (td as HTMLElement).style.textAlign = align;
              }
              renderInlineTokens(doc, td, cell.tokens, math, options);
              tr.appendChild(td);
            }
            tbody.appendChild(tr);
          }
          table.appendChild(tbody);
        }

        wrap.appendChild(table);
        parent.appendChild(wrap);
        break;
      }
      case "hr": {
        parent.appendChild(doc.createElement("hr"));
        break;
      }
      case "html": {
        const raw = (token as Tokens.HTML).text;
        const p = doc.createElement("p");
        const firstTag = /^<[^>]+>/.exec(raw.trim())?.[0];
        if (firstTag && parseSafeHtmlTag(firstTag)) {
          renderInlineTokens(
            doc,
            p,
            markedParser.Lexer.lexInline(raw),
            math,
            options,
          );
        } else {
          appendMathOrText(doc, p, raw, math, options);
        }
        parent.appendChild(p);
        break;
      }
      case "text": {
        const textToken = token as Tokens.Text;
        if (textToken.tokens?.length) {
          renderInlineTokens(doc, parent, textToken.tokens, math, options);
        } else {
          appendMathOrText(doc, parent, textToken.text, math, options);
        }
        break;
      }
      default:
        break;
    }
  }
}

export function renderLatexToSvg(
  tex: string,
  display: boolean,
): string | undefined {
  const key = `${display ? "D" : "I"}:${tex}`;
  if (svgCache.has(key)) {
    return svgCache.get(key) ?? undefined;
  }

  try {
    const { adaptor, doc } = ensureMathJax();
    const node = doc.convert(tex, { display });
    const markup = adaptor.innerHTML(node);
    const svgMatch = markup.match(/<svg[\s\S]*<\/svg>/);
    if (!svgMatch || markup.includes("data-mjx-error")) {
      cacheSvg(key, null);
      return undefined;
    }
    cacheSvg(key, svgMatch[0]);
    return svgMatch[0];
  } catch {
    cacheSvg(key, null);
    return undefined;
  }
}

function cacheSvg(key: string, value: string | null): void {
  if (svgCache.size >= MAX_SVG_CACHE) {
    const firstKey = svgCache.keys().next().value;
    if (firstKey !== undefined) {
      svgCache.delete(firstKey);
    }
  }
  svgCache.set(key, value);
}
