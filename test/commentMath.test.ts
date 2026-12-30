import { assert } from "chai";
let {
  hasCommentMath,
  hasCommentRichText,
  parseCommentMarkdown,
  renderCommentMarkdownToFragment,
  renderLatexToSvg,
  tokenizeCommentMath,
} = {} as typeof import("../src/modules/annotations/commentMath");

const DAVIS_KAHAN_SAMPLE = `为什么删除部分共现信息之后，这种几何结构仍然具有鲁棒性？
根据公式（18），当 $N$ 足够大时，对于固定频率 $k$，特征值满足：$$\\frac{\\mu_k}{N}\\longrightarrow c_k$$因此，当对应的傅里叶系数 $c_k\\neq0$ 时，$$\\mu_k\\sim Nc_k$$对于具有不同极限系数的两个模态，其谱间隙为$$\\delta=|\\mu_k-\\mu_l| \\sim N|c_k-c_l|$$即：$$\\boxed{\\delta=\\Theta(N)}$$现在假设我们将 12 个月份之间的全部 PMI 元素删除：$$\\widetilde K=K+E$$扰动矩阵 $E$ 只涉及$$12\\times12=144$$个元素。假设每个被修改的元素大小有界，那么$$\\|E\\|_2\\leq\\|E\\|_F=O(1)$$根据 Davis–Kahan 矩阵扰动定理，对具有谱间隙的主要特征子空间，有$$\\|\\sin\\Theta\\|_2 \\lesssim\\frac{\\|E\\|_2}{\\delta}$$代入：$$\\boxed{ \\|\\sin\\Theta\\|_2=O\\left(\\frac1N\\right) }$$当 $N\\to\\infty$ 时：$$\\|\\sin\\Theta\\|_2\\to0$$`;

const USER_TABLE_SAMPLE = `| 候选发现 | 可能具有的能力 | 通俗类比 |
|---|---|---|
| FRIDGE 新型酶家族 | 在 RNA 引导下切割 DNA | 剪刀 |
| 天然碱基编辑器 | 以类似人工碱基编辑的方式修改 DNA | 查找并替换 |
| 拥有137个模板的细菌 | 利用储存的模板重写部分基因 | 调用代码库重写程序 |`;

interface MockNode {
  nodeType: number;
  tagName?: string;
  className?: string;
  textContent: string;
  attrs: Record<string, string>;
  style: Record<string, string>;
  children: MockNode[];
  listeners: Record<string, ((event: any) => void)[]>;
  appendChild: (child: MockNode) => MockNode;
  setAttribute: (name: string, value: string) => void;
  addEventListener: (type: string, fn: (event: any) => void) => void;
}

function createMockNode(nodeType: number, tagName?: string): MockNode {
  const node: MockNode = {
    nodeType,
    tagName,
    className: "",
    textContent: "",
    attrs: {},
    style: {},
    children: [],
    listeners: {},
    appendChild(child: MockNode) {
      node.children.push(child);
      return child;
    },
    setAttribute(name: string, value: string) {
      node.attrs[name] = value;
    },
    addEventListener(type: string, fn: (event: any) => void) {
      node.listeners[type] ||= [];
      node.listeners[type].push(fn);
    },
  };
  return node;
}

function createMockDocument(): Document {
  return {
    createDocumentFragment() {
      return createMockNode(11, "#fragment");
    },
    createElement(tag: string) {
      return createMockNode(1, tag.toLowerCase());
    },
    createTextNode(text: string) {
      const node = createMockNode(3, "#text");
      node.textContent = text;
      return node;
    },
  } as unknown as Document;
}

function collectText(node: MockNode): string {
  if (node.nodeType === 3) return node.textContent;
  if (!node.children.length) return node.textContent;
  return node.children.map(collectText).join("");
}

function findAll(
  root: MockNode,
  predicate: (node: MockNode) => boolean,
): MockNode[] {
  const result: MockNode[] = [];
  const visit = (node: MockNode) => {
    if (predicate(node)) result.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return result;
}

describe("annotation comment LaTeX math and Markdown rendering", function () {
  before(async function () {
    // Scaffold's browser test bundle does not use the plugin's esbuild define.
    Object.assign(globalThis, { PACKAGE_VERSION: "3.2.1" });
    ({
      hasCommentMath,
      hasCommentRichText,
      parseCommentMarkdown,
      renderCommentMarkdownToFragment,
      renderLatexToSvg,
      tokenizeCommentMath,
    } = await import("../src/modules/annotations/commentMath"));
  });

  it("parses and renders Davis-Kahan sample with inline and display math", function () {
    assert.equal(hasCommentMath(DAVIS_KAHAN_SAMPLE), true);
    const segments = tokenizeCommentMath(DAVIS_KAHAN_SAMPLE);
    const mathSegments = segments.filter((s) => s.type === "math");
    assert.equal(mathSegments.length, 15);
    assert.equal(
      mathSegments.filter((s) => s.type === "math" && s.display).length,
      10,
    );
    assert.equal(
      mathSegments.filter((s) => s.type === "math" && !s.display).length,
      5,
    );
    for (const seg of mathSegments) {
      if (seg.type === "math") {
        const svg = renderLatexToSvg(seg.tex, seg.display);
        assert.ok(svg && svg.startsWith("<svg"), `failed to render ${seg.tex}`);
      }
    }
  });

  it("handles backslash delimiters and ignores plain text / currency", function () {
    assert.equal(hasCommentMath("Price is $10 and $20 today."), false);
    assert.equal(hasCommentRichText("Price is $10 and $20 today."), false);
    assert.equal(hasCommentMath("Escaped \\$x\\$ is literal."), false);
    assert.equal(hasCommentMath("Plain comment without math."), false);
    assert.equal(hasCommentRichText("Plain comment without math."), false);
    assert.equal(hasCommentRichText("Line 1\nLine 2"), false);

    const mixed = tokenizeCommentMath("Inline \\(a^2+b^2\\) and \\[c^2\\]");
    const math = mixed.filter((s) => s.type === "math");
    assert.deepEqual(math, [
      { type: "math", tex: "a^2+b^2", display: false },
      { type: "math", tex: "c^2", display: true },
    ]);
  });

  it("renders Zotero rich-text tags instead of showing raw <b> markup", function () {
    const segments = tokenizeCommentMath(
      "公式 <b>深度学习</b>、<i>斜体</i>、H<sub>2</sub>O 和 x<sup>2</sup>",
    );
    const styled = segments.filter((s) => s.type === "text" && s.style);
    assert.ok(
      styled.some(
        (s) => s.type === "text" && s.style?.bold && s.value === "深度学习",
      ),
    );
    assert.ok(
      styled.some(
        (s) => s.type === "text" && s.style?.italic && s.value === "斜体",
      ),
    );
    assert.ok(
      styled.some((s) => s.type === "text" && s.style?.sub && s.value === "2"),
    );
    assert.ok(
      styled.some((s) => s.type === "text" && s.style?.sup && s.value === "2"),
    );
    const joined = segments
      .filter((s) => s.type === "text")
      .map((s) => (s.type === "text" ? s.value : ""))
      .join("");
    assert.equal(joined.includes("<b>"), false);
    assert.equal(joined.includes("</b>"), false);
  });

  it("renders Codex-style Markdown copied as text", function () {
    const markdown = [
      "## 结论",
      "这是 **加粗** 和 *斜体*，还有 `inline code`。",
      "- 第一项",
      "- [x] 已完成",
      "```bash",
      "echo $HOME",
      "```",
      "公式 $x^2$ 和 $$\\frac{1}{2}$$",
    ].join("\n");
    const segments = tokenizeCommentMath(markdown);
    assert.equal(hasCommentRichText(markdown), true);
    assert.ok(
      segments.some(
        (s) =>
          s.type === "text" && s.style?.heading === 2 && s.value === "结论",
      ),
    );
    assert.ok(
      segments.some(
        (s) => s.type === "text" && s.style?.bold && s.value === "加粗",
      ),
    );
    assert.ok(
      segments.some(
        (s) => s.type === "text" && s.style?.italic && s.value === "斜体",
      ),
    );
    assert.ok(
      segments.some(
        (s) => s.type === "text" && s.style?.code && s.value === "inline code",
      ),
    );
    const codeBlock = segments.find((s) => s.type === "codeBlock");
    assert.ok(codeBlock && codeBlock.type === "codeBlock");
    assert.equal(codeBlock.value, "echo $HOME");
    assert.equal(codeBlock.language, "bash");
    // $HOME inside fenced code must not become a math error/segment.
    const math = segments.filter((s) => s.type === "math");
    assert.equal(math.length, 2);
    assert.equal(hasCommentMath("```bash\necho $HOME\n```"), false);
  });

  it("parses and renders GFM Markdown tables cleanly", function () {
    assert.equal(hasCommentRichText(USER_TABLE_SAMPLE), true);
    const parsed = parseCommentMarkdown(USER_TABLE_SAMPLE);
    assert.equal(parsed.tokens.length, 1);
    assert.equal(parsed.tokens[0].type, "table");

    const doc = createMockDocument();
    const frag = renderCommentMarkdownToFragment(
      doc,
      USER_TABLE_SAMPLE,
    ) as unknown as MockNode;
    const wraps = findAll(frag, (n) => n.className === "zfn-md-table-wrap");
    assert.equal(wraps.length, 1);
    const tables = findAll(frag, (n) => n.tagName === "table");
    assert.equal(tables.length, 1);
    const headers = findAll(frag, (n) => n.tagName === "th").map(collectText);
    assert.deepEqual(headers, ["候选发现", "可能具有的能力", "通俗类比"]);
    const rows = findAll(frag, (n) => n.tagName === "tbody")[0].children.map(
      (tr) => tr.children.map(collectText),
    );
    assert.deepEqual(rows, [
      ["FRIDGE 新型酶家族", "在 RNA 引导下切割 DNA", "剪刀"],
      ["天然碱基编辑器", "以类似人工碱基编辑的方式修改 DNA", "查找并替换"],
      [
        "拥有137个模板的细菌",
        "利用储存的模板重写部分基因",
        "调用代码库重写程序",
      ],
    ]);
  });

  it("preserves LaTeX pipes and inline Markdown inside table cells with alignment", function () {
    const md = [
      "| Method | Formula | Notes |",
      "|:---|:---:|---:|",
      "| **A** | $\\delta = |\\mu_k - \\mu_l|$ | ~~old~~ `new` |",
    ].join("\n");
    const doc = createMockDocument();
    const frag = renderCommentMarkdownToFragment(doc, md, {
      parseSvg: () => createMockNode(1, "svg") as unknown as Element,
    }) as unknown as MockNode;

    const ths = findAll(frag, (n) => n.tagName === "th");
    assert.deepEqual(
      ths.map((n) => n.style.textAlign),
      ["left", "center", "right"],
    );
    const tds = findAll(frag, (n) => n.tagName === "td");
    assert.equal(tds.length, 3);
    assert.equal(findAll(tds[0], (n) => n.tagName === "strong").length, 1);
    const mathSpans = findAll(tds[1], (n) => n.className === "zfn-math-inline");
    assert.equal(mathSpans.length, 1);
    assert.equal(mathSpans[0].attrs["data-tex"], "\\delta = |\\mu_k - \\mu_l|");
    assert.equal(findAll(tds[2], (n) => n.tagName === "del").length, 1);
    assert.equal(findAll(tds[2], (n) => n.tagName === "code").length, 1);
  });

  it("renders full GFM blocks, multiline display math, and blocks unsafe HTML/links", function () {
    assert.equal(hasCommentRichText("- item 1\n- item 2"), true);
    assert.equal(hasCommentRichText("> quote"), true);

    const md = [
      "> Quoted **point**",
      "",
      "---",
      "",
      "3. Third",
      "4. Fourth",
      "",
      "- [x] Done",
      "- [ ] Pending",
      "  - nested ~~strike~~",
      "",
      "$$",
      "\\begin{aligned}",
      "a &= b \\\\",
      "c &= d",
      "\\end{aligned}",
      "$$",
      "",
      "<script>alert(1)</script>",
      "[bad](javascript:alert(1)) and [good](https://example.com)",
    ].join("\n");

    const opened: string[] = [];
    const doc = createMockDocument();
    const frag = renderCommentMarkdownToFragment(doc, md, {
      parseSvg: () => createMockNode(1, "svg") as unknown as Element,
      openLink: (url) => opened.push(url),
    }) as unknown as MockNode;

    assert.equal(findAll(frag, (n) => n.tagName === "blockquote").length, 1);
    assert.equal(findAll(frag, (n) => n.tagName === "hr").length, 1);
    const ols = findAll(frag, (n) => n.tagName === "ol");
    assert.equal(ols.length, 1);
    assert.equal(ols[0].attrs.start, "3");
    const checkboxes = findAll(frag, (n) => n.className === "zfn-md-checkbox");
    assert.deepEqual(
      checkboxes.map((n) => n.attrs["data-checked"]),
      ["true", "false"],
    );
    assert.equal(findAll(frag, (n) => n.tagName === "del").length, 1);
    const blockMath = findAll(frag, (n) => n.className === "zfn-math-block");
    assert.equal(blockMath.length, 1);
    assert.equal(
      blockMath[0].attrs["data-tex"],
      "\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}",
    );

    // Unsafe HTML and javascript: links must never produce executable elements.
    assert.equal(findAll(frag, (n) => n.tagName === "script").length, 0);
    const links = findAll(frag, (n) => n.tagName === "a");
    assert.equal(links.length, 1);
    assert.equal(links[0].attrs.href, "https://example.com");
    links[0].listeners.click?.[0]?.({
      preventDefault() {},
      stopPropagation() {},
    });
    assert.deepEqual(opened, ["https://example.com"]);
  });
});
