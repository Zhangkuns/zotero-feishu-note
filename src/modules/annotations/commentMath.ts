import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";

export type CommentMathSegment =
  | { type: "text"; value: string }
  | { type: "math"; tex: string; display: boolean };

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
        // Bare numbers like "$100$" are unlikely; still allow single-letter vars like "$N$".
        return -1;
      }
      if (pos + 1 < text.length && /\d/.test(text[pos + 1])) return -1;
      return pos;
    }
    pos++;
  }
  return -1;
}

export function tokenizeCommentMath(text: string): CommentMathSegment[] {
  if (!text) return [];
  const segments: CommentMathSegment[] = [];
  let textStart = 0;
  let i = 0;

  const flushText = (end: number) => {
    if (end > textStart) {
      segments.push({ type: "text", value: text.slice(textStart, end) });
    }
  };

  while (i < text.length) {
    if (text[i] === "$" && !isEscaped(text, i)) {
      if (text[i + 1] === "$") {
        const end = findUnescaped(text, "$$", i + 2);
        if (end > i + 2) {
          const inner = text.slice(i + 2, end).trim();
          if (inner) {
            flushText(i);
            segments.push({ type: "math", tex: inner, display: true });
            i = end + 2;
            textStart = i;
            continue;
          }
        }
      } else if (i === 0 || !/\d/.test(text[i - 1])) {
        const end = findInlineDollarEnd(text, i + 1);
        if (end > i + 1) {
          const inner = text.slice(i + 1, end).trim();
          if (inner) {
            flushText(i);
            segments.push({ type: "math", tex: inner, display: false });
            i = end + 1;
            textStart = i;
            continue;
          }
        }
      }
    } else if (text[i] === "\\" && !isEscaped(text, i)) {
      if (text[i + 1] === "[") {
        const end = findUnescaped(text, "\\]", i + 2);
        if (end > i + 2) {
          const inner = text.slice(i + 2, end).trim();
          if (inner) {
            flushText(i);
            segments.push({ type: "math", tex: inner, display: true });
            i = end + 2;
            textStart = i;
            continue;
          }
        }
      } else if (text[i + 1] === "(") {
        const end = findUnescaped(text, "\\)", i + 2);
        if (end > i + 2) {
          const inner = text.slice(i + 2, end).trim();
          if (inner) {
            flushText(i);
            segments.push({ type: "math", tex: inner, display: false });
            i = end + 2;
            textStart = i;
            continue;
          }
        }
      }
    }
    i++;
  }

  flushText(text.length);
  return segments;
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
