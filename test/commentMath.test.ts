import assert from "node:assert/strict";
import {
  hasCommentMath,
  renderLatexToSvg,
  tokenizeCommentMath,
} from "../src/modules/annotations/commentMath";

const DAVIS_KAHAN_SAMPLE = `为什么删除部分共现信息之后，这种几何结构仍然具有鲁棒性？
根据公式（18），当 $N$ 足够大时，对于固定频率 $k$，特征值满足：$$\\frac{\\mu_k}{N}\\longrightarrow c_k$$因此，当对应的傅里叶系数 $c_k\\neq0$ 时，$$\\mu_k\\sim Nc_k$$对于具有不同极限系数的两个模态，其谱间隙为$$\\delta=|\\mu_k-\\mu_l| \\sim N|c_k-c_l|$$即：$$\\boxed{\\delta=\\Theta(N)}$$现在假设我们将 12 个月份之间的全部 PMI 元素删除：$$\\widetilde K=K+E$$扰动矩阵 $E$ 只涉及$$12\\times12=144$$个元素。假设每个被修改的元素大小有界，那么$$\\|E\\|_2\\leq\\|E\\|_F=O(1)$$根据 Davis–Kahan 矩阵扰动定理，对具有谱间隙的主要特征子空间，有$$\\|\\sin\\Theta\\|_2 \\lesssim\\frac{\\|E\\|_2}{\\delta}$$代入：$$\\boxed{ \\|\\sin\\Theta\\|_2=O\\left(\\frac1N\\right) }$$当 $N\\to\\infty$ 时：$$\\|\\sin\\Theta\\|_2\\to0$$`;

describe("annotation comment LaTeX math rendering", function () {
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
    assert.equal(hasCommentMath("Escaped \\$x\\$ is literal."), false);
    assert.equal(hasCommentMath("Plain comment without math."), false);

    const mixed = tokenizeCommentMath("Inline \\(a^2+b^2\\) and \\[c^2\\]");
    const math = mixed.filter((s) => s.type === "math");
    assert.deepEqual(math, [
      { type: "math", tex: "a^2+b^2", display: false },
      { type: "math", tex: "c^2", display: true },
    ]);
  });
});
