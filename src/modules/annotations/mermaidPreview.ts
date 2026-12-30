import { config } from "../../../package.json";

const MAX_SOURCE_LENGTH = 8192;
const MAX_SVG_LENGTH = 384 * 1024;
const MAX_CACHED_DIAGRAMS = 32;
const diagrams = new Map<string, string>();
let rendererScript: Promise<string> | undefined;
let queue = Promise.resolve();

function loadRenderer(): Promise<string> {
  rendererScript ??= Zotero.File.getContentsFromURLAsync(
    `chrome://${config.addonRef}/content/scripts/mermaid-frame.js`,
  )
    .then((script) => script.replace(/<\/script/gi, "<\\/script"))
    .catch((error) => {
      rendererScript = undefined;
      throw error;
    });
  return rendererScript;
}

async function draw(
  container: HTMLElement,
  source: string,
): Promise<string | undefined> {
  const script = await loadRenderer();
  const doc = container.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win || !container.isConnected) return;

  const token = win.crypto.randomUUID();
  const frame = doc.createElement("iframe");
  frame.setAttribute("type", "content");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // It needs a layout box to measure labels, but must not affect reader layout.
  frame.style.cssText =
    "position:fixed;left:-10000px;top:0;width:1000px;height:800px;visibility:hidden";

  // The source is inert JSON, never HTML or JavaScript. No network, same-origin
  // access, navigation of the reader, or execution of diagram-provided scripts.
  const json = JSON.stringify(source).replace(/</g, "\\u003c");
  frame.srcdoc = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${token}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<body><script type="application/json" id="source" data-token="${token}">${json}</script>
<script nonce="${token}">${script}</script></body>`;

  return new Promise((resolve) => {
    const finish = (svg?: string) => {
      clearTimeout(timeout);
      win.removeEventListener("message", onMessage);
      frame.remove();
      resolve(svg);
    };
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== "null" ||
        (event.source && event.source !== frame.contentWindow) ||
        typeof event.data !== "string" ||
        !event.data.startsWith(`${token}:`)
      )
        return;
      const svg = event.data.slice(token.length + 1);
      finish(
        svg.startsWith("<svg ") && svg.length <= MAX_SVG_LENGTH
          ? svg
          : undefined,
      );
    };
    const timeout = setTimeout(finish, 5000);
    win.addEventListener("message", onMessage);
    container.appendChild(frame);
  });
}

export function renderMermaidPreview(
  source: string,
  fallback: HTMLElement,
): HTMLElement {
  const doc = fallback.ownerDocument;
  if (!doc || !source.trim() || source.length > MAX_SOURCE_LENGTH)
    return fallback;
  const container = doc.createElement("div");
  container.className = "zfn-mermaid-preview";
  container.appendChild(fallback);
  // A sidebar may mount many comments at once. Only run one renderer at a time.
  queue = queue
    .then(async () => {
      if (!container.isConnected) return;
      let svg = diagrams.get(source);
      if (!svg) {
        svg = await draw(container, source);
        if (!svg) return;
        if (diagrams.size >= MAX_CACHED_DIAGRAMS) {
          diagrams.delete(diagrams.keys().next().value!);
        }
        diagrams.set(source, svg);
      }
      if (!container.isConnected) return;
      // SVG-as-image disables scripting, interaction and external resources.
      // Never import Mermaid's SVG markup into the privileged reader DOM.
      const image = doc.createElement("img");
      image.alt = "Mermaid diagram";
      image.addEventListener("load", () => container.replaceChildren(image), {
        once: true,
      });
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    })
    .catch(() => {
      // Keep the raw code readable if the renderer or image cannot load.
    });
  return container;
}
