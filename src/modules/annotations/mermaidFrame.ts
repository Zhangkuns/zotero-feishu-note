// This entry is bundled separately and runs only inside an opaque-origin frame.
import mermaid from "mermaid";

// The plugin's TypeScript environment omits browser window globals.
declare const document: Document;
declare const window: Window;

const source = document.getElementById("source");
const token = source?.getAttribute("data-token") || "";

async function render(): Promise<void> {
  try {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      htmlLabels: false,
      suppressErrorRendering: true,
      maxTextSize: 8192,
      maxEdges: 120,
    });
    const graph = JSON.parse(source?.textContent || '""') as string;
    const { svg } = await mermaid.render("zfn-diagram", graph);
    window.parent?.postMessage(`${token}:${svg}`, "*");
  } catch {
    window.parent?.postMessage(`${token}:`, "*");
  }
}

void render();
