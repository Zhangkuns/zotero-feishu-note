import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";

export interface CommentTextStyle {
  bold?: boolean;
  italic?: boolean;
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

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[\p{L}\p{N}_]/u.test(ch));
}

function findMarkdownClose(
  text: string,
  from: number,
  delimiter: string,
  requireWordBoundary: boolean,
): number {
  let pos = from;
  while (pos < text.length) {
    const found = text.indexOf(delimiter, pos);
    if (found < 0) return -1;
    if (isEscaped(text, found)) {
      pos = found + delimiter.length;
      continue;
    }
    const before = text[found - 1];
    if (found === from || !before || /\s/.test(before)) {
      pos = found + delimiter.length;
      continue;
    }
    if (delimiter.length === 1) {
      if (before === delimiter || text[found + 1] === delimiter) {
        pos = found + 1;
        continue;
      }
    }
    if (requireWordBoundary && isWordChar(text[found + delimiter.length])) {
      pos = found + delimiter.length;
      continue;
    }
    return found;
  }
  return -1;
}

function appendText(
  segments: CommentMathSegment[],
  value: string,
  style: CommentTextStyle,
): void {
  if (!value) return;
  const styled = Object.keys(style).length > 0 ? style : undefined;
  const last = segments[segments.length - 1];
  if (
    last?.type === "text" &&
    JSON.stringify(last.style || {}) === JSON.stringify(style)
  ) {
    last.value += value;
    return;
  }
  segments.push(
    styled ? { type: "text", value, style: styled } : { type: "text", value },
  );
}

function matchHtmlTag(
  text: string,
  index: number,
): { tag: string; end: number; selfClosing: boolean } | undefined {
  const match = /^<([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*?)?(\/?)>/.exec(
    text.slice(index),
  );
  if (!match) return undefined;
  const tag = match[1].toLowerCase();
  if (!["b", "strong", "i", "em", "sub", "sup", "code", "br"].includes(tag)) {
    return undefined;
  }
  return {
    tag,
    end: index + match[0].length,
    selfClosing: Boolean(match[2]) || tag === "br",
  };
}

function htmlTagStyle(tag: string): CommentTextStyle {
  switch (tag) {
    case "b":
    case "strong":
      return { bold: true };
    case "i":
    case "em":
      return { italic: true };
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

function parseInline(
  text: string,
  baseStyle: CommentTextStyle,
  segments: CommentMathSegment[],
): void {
  let buffer = "";
  let i = 0;

  const flush = () => {
    if (buffer) {
      appendText(segments, buffer, baseStyle);
      buffer = "";
    }
  };

  const isLineStart = (pos: number) => pos === 0 || text[pos - 1] === "\n";

  while (i < text.length) {
    const ch = text[i];

    // Markdown headings at line start.
    if (ch === "#" && isLineStart(i)) {
      const match = /^(#{1,6})[ \t]+/.exec(text.slice(i));
      if (match) {
        flush();
        const level = match[1].length;
        const contentStart = i + match[0].length;
        const lineEnd = text.indexOf("\n", contentStart);
        const contentEnd = lineEnd < 0 ? text.length : lineEnd;
        parseInline(
          text.slice(contentStart, contentEnd),
          { ...baseStyle, heading: level },
          segments,
        );
        if (lineEnd >= 0) {
          appendText(segments, "\n", baseStyle);
          i = lineEnd + 1;
        } else {
          i = text.length;
        }
        continue;
      }
    }

    // Markdown bullet lists and checkboxes at line start.
    if (isLineStart(i)) {
      const listMatch = /^([ \t]*)[-*+][ \t]+(?:\[([ xX])\][ \t]+)?/.exec(
        text.slice(i),
      );
      if (listMatch) {
        const indent = listMatch[1] || "";
        const checkbox = listMatch[2];
        const marker =
          checkbox === undefined ? "• " : checkbox === " " ? "☐ " : "☑ ";
        buffer += indent + marker;
        i += listMatch[0].length;
        continue;
      }
      const quoteMatch = /^>[ \t]?/.exec(text.slice(i));
      if (quoteMatch) {
        buffer += "│ ";
        i += quoteMatch[0].length;
        continue;
      }
    }

    // Math delimiters.
    if (ch === "$" && !isEscaped(text, i)) {
      if (text[i + 1] === "$") {
        const end = findUnescaped(text, "$$", i + 2);
        if (end > i + 2) {
          const inner = text.slice(i + 2, end).trim();
          if (inner) {
            flush();
            segments.push({ type: "math", tex: inner, display: true });
            i = end + 2;
            continue;
          }
        }
      } else if (i === 0 || !/\d/.test(text[i - 1])) {
        const end = findInlineDollarEnd(text, i + 1);
        if (end > i + 1) {
          const inner = text.slice(i + 1, end).trim();
          if (inner) {
            flush();
            segments.push({ type: "math", tex: inner, display: false });
            i = end + 1;
            continue;
          }
        }
      }
    }

    if (ch === "\\" && !isEscaped(text, i)) {
      if (text[i + 1] === "[") {
        const end = findUnescaped(text, "\\]", i + 2);
        if (end > i + 2) {
          const inner = text.slice(i + 2, end).trim();
          if (inner) {
            flush();
            segments.push({ type: "math", tex: inner, display: true });
            i = end + 2;
            continue;
          }
        }
      } else if (text[i + 1] === "(") {
        const end = findUnescaped(text, "\\)", i + 2);
        if (end > i + 2) {
          const inner = text.slice(i + 2, end).trim();
          if (inner) {
            flush();
            segments.push({ type: "math", tex: inner, display: false });
            i = end + 2;
            continue;
          }
        }
      } else if (
        i + 1 < text.length &&
        /[$*_`\\[\]()#+\-.!<>~|]/.test(text[i + 1])
      ) {
        buffer += text[i + 1];
        i += 2;
        continue;
      }
    }

    // Zotero rich-text comment markup (<b>, <i>, <sub>, <sup>, ...).
    if (ch === "<") {
      const tag = matchHtmlTag(text, i);
      if (tag) {
        if (tag.selfClosing) {
          if (tag.tag === "br") {
            buffer += "\n";
            i = tag.end;
            continue;
          }
          // Self-closing non-br tags: ignore tag.
          i = tag.end;
          continue;
        }
        const closingRegex = new RegExp(`</\\s*${tag.tag}\\s*>`, "ig");
        closingRegex.lastIndex = tag.end;
        const closeMatch = closingRegex.exec(text);
        if (closeMatch) {
          flush();
          parseInline(
            text.slice(tag.end, closeMatch.index),
            { ...baseStyle, ...htmlTagStyle(tag.tag) },
            segments,
          );
          i = closeMatch.index + closeMatch[0].length;
          continue;
        }
      }
    }

    // Markdown inline code (`...`).
    if (ch === "`" && !isEscaped(text, i)) {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1 && !/\n\n/.test(text.slice(i + 1, end))) {
        flush();
        let inner = text.slice(i + 1, end);
        if (
          inner.length >= 2 &&
          inner.startsWith(" ") &&
          inner.endsWith(" ") &&
          inner.trim()
        ) {
          inner = inner.slice(1, -1);
        }
        appendText(segments, inner, { ...baseStyle, code: true });
        i = end + 1;
        continue;
      }
    }

    // Markdown links [label](https://...).
    if (ch === "[" && !isEscaped(text, i)) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(
        text.slice(i),
      );
      if (linkMatch) {
        flush();
        parseInline(
          linkMatch[1],
          { ...baseStyle, link: linkMatch[2] },
          segments,
        );
        i += linkMatch[0].length;
        continue;
      }
    }

    // Markdown bold (**...** / __...__).
    if (
      !isEscaped(text, i) &&
      (text.startsWith("**", i) || text.startsWith("__", i))
    ) {
      const delimiter = text.slice(i, i + 2);
      const next = text[i + 2];
      const prev = text[i - 1];
      const underscoreBoundary = delimiter === "__" && isWordChar(prev);
      if (next && !/\s/.test(next) && !underscoreBoundary) {
        const close = findMarkdownClose(
          text,
          i + 2,
          delimiter,
          delimiter === "__",
        );
        if (close > i + 2) {
          flush();
          parseInline(
            text.slice(i + 2, close),
            { ...baseStyle, bold: true },
            segments,
          );
          i = close + 2;
          continue;
        }
      }
    }

    // Markdown italic (*...* / _..._).
    if (
      !isEscaped(text, i) &&
      (ch === "*" || ch === "_") &&
      text[i + 1] !== ch
    ) {
      const next = text[i + 1];
      const prev = text[i - 1];
      const underscoreBoundary = ch === "_" && isWordChar(prev);
      if (next && !/\s/.test(next) && !underscoreBoundary) {
        const close = findMarkdownClose(text, i + 1, ch, ch === "_");
        if (close > i + 1) {
          flush();
          parseInline(
            text.slice(i + 1, close),
            { ...baseStyle, italic: true },
            segments,
          );
          i = close + 1;
          continue;
        }
      }
    }

    buffer += ch;
    i++;
  }

  flush();
}

function parseCommentContent(text: string): CommentMathSegment[] {
  const segments: CommentMathSegment[] = [];
  const lines = text.split("\n");
  let inlineBuffer = "";
  let i = 0;

  const flushInline = () => {
    if (!inlineBuffer) return;
    parseInline(inlineBuffer, {}, segments);
    inlineBuffer = "";
  };

  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      if (inlineBuffer.endsWith("\n")) {
        inlineBuffer = inlineBuffer.slice(0, -1);
      }
      flushInline();
      const fence = fenceMatch[1];
      const language = fenceMatch[2].trim() || undefined;
      const fenceChar = fence[0];
      const closer = new RegExp(
        `^[ \\t]*${fenceChar === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`,
      );
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closer.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      segments.push({
        type: "codeBlock",
        value: codeLines.join("\n"),
        ...(language ? { language } : {}),
      });
      continue;
    }
    if (inlineBuffer) inlineBuffer += "\n";
    inlineBuffer += line;
    i++;
  }
  flushInline();
  return segments;
}

export function tokenizeCommentMath(text: string): CommentMathSegment[] {
  if (!text) return [];
  return parseCommentContent(text);
}

export function hasCommentMath(text: string): boolean {
  if (
    !text ||
    (!text.includes("$") && !text.includes("\\(") && !text.includes("\\["))
  ) {
    return false;
  }
  return tokenizeCommentMath(text).some((seg) => seg.type === "math");
}

export function hasCommentRichText(text: string): boolean {
  if (!text) return false;
  return tokenizeCommentMath(text).some((seg) => {
    if (seg.type === "math" || seg.type === "codeBlock") return true;
    return Boolean(seg.style && Object.keys(seg.style).length > 0);
  });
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
