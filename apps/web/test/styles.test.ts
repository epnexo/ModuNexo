import assert from "node:assert/strict";
import { DEFAULT_APPEARANCE, DENSITY_REM, appearanceCss } from "@modunexo/core/settings";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = stripComments(readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8"));
const globals = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");

/** The text of every `@media (prefers-reduced-motion: reduce) { ... }` block of a stylesheet. */
function reducedMotionBlocks(css: string): string[] {
  const blocks: string[] = [];
  for (const start of css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{/g)) {
    let depth = 1;
    let i = start.index! + start[0].length;
    const from = i;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    blocks.push(css.slice(from, i - 1));
  }
  return blocks;
}

describe("spacing tokens", () => {
  it("defines the variables modules read, once, in :root", () => {
    for (const name of ["--layout-gap", "--card-pad", "--card-gap", "--card-radius"]) {
      const declared = [...tokens.matchAll(new RegExp(`${name}\\s*:`, "g"))];
      assert.equal(declared.length, 1, `${name} is declared exactly once`);
    }
  });

  it("keeps the dark theme free of spacing values, so a theme change never moves the layout", () => {
    const dark = tokens.slice(tokens.indexOf(':root[data-theme="dark"]'));
    assert.doesNotMatch(dark, /--(layout-gap|card-pad|card-gap)/);
  });
});

describe("motion", () => {
  it("switches the page entrance off for anyone who asked for less motion", () => {
    assert.match(globals, /\.page-enter\s*\{[^}]*animation:\s*page-enter/);
    assert.ok(reducedMotionBlocks(globals).some((block) => /\.page-enter\s*\{[^}]*animation:\s*none/.test(block)));
  });

  it("keeps the entrance short, a fade and a small rise, never a layout change", () => {
    const keyframes = globals.match(/@keyframes page-enter\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    assert.match(keyframes, /opacity/);
    assert.doesNotMatch(keyframes, /\b(width|height|margin|padding|top|left)\b/);
    const ms = Number(globals.match(/animation:\s*page-enter\s+(\d+)ms/)?.[1]);
    assert.ok(ms >= 150 && ms <= 600, `the entrance lasts ${ms} ms`);
  });
});

describe("card, tile and chart styling", () => {
  it("gives the card its accent line from tokens, so a module can switch it off", () => {
    assert.match(tokens, /--card-line-opacity\s*:/);
    const card = globals.match(/\.card::before\s*\{([^}]*)\}/)?.[1] ?? "";
    assert.match(card, /var\(--accent\)/);
    assert.match(card, /opacity:\s*var\(--card-line-opacity\)/);
  });

  it("declares the chart bar shades in both themes and reads only tokens", () => {
    for (const name of ["--chart-top", "--chart-base"]) {
      assert.equal([...tokens.matchAll(new RegExp(`${name}\\s*:`, "g"))].length, 2, `${name} is set for light and dark`);
    }
    assert.match(globals, /\.chart-fill\s*\{[^}]*var\(--chart-top\)[^}]*var\(--chart-base\)/);
  });

  it("keeps the dark neutrals on one petrol hue", () => {
    const dark = tokens.slice(tokens.indexOf('[data-theme="dark"]'));
    const neutrals = ["--background", "--surface", "--panel", "--border"].map((name) => Number(dark.match(new RegExp(`${name}:\\s*oklch\\([^)]*\\s(\\d+)\\)`))?.[1]));
    for (const hue of neutrals) assert.ok(hue >= 218 && hue <= 228, `neutral hue ${hue} is petrol`);
  });

  it("draws a badge from tokens with a dot and one class per tone", () => {
    assert.match(globals, /\.badge::before\s*\{[^}]*background:\s*var\(--badge-tone\)/);
    for (const tone of ["info", "success", "warning", "danger"]) {
      assert.match(globals, new RegExp(`\\.badge-${tone}\\s*\\{[^}]*--badge-tone:\\s*var\\(--(accent|success|warning|danger)\\)`), `badge-${tone}`);
    }
  });

  it("folds a dashboard section by its height and takes the closed body out of the tab order", () => {
    assert.match(globals, /\.fold\[data-open="false"\]\s+\.fold-body\s*\{[^}]*grid-template-rows:\s*0fr/);
    assert.match(globals, /\.fold\[data-open="false"\]\s+\.fold-inner\s*\{[^}]*visibility:\s*hidden/);
    assert.match(globals, /\.fold-body\s*\{[^}]*transition:\s*grid-template-rows var\(--duration-slow\)/);
  });
});

/** The text of the `@layer components { ... }` block of globals.css. */
function componentsLayer(): string {
  const start = globals.indexOf("@layer components {");
  let depth = 0;
  for (let i = globals.indexOf("{", start); i < globals.length; i++) {
    if (globals[i] === "{") depth++;
    else if (globals[i] === "}" && --depth === 0) return globals.slice(start, i + 1);
  }
  return "";
}

describe("components every module can use", () => {
  const layer = componentsLayer();
  const rule = (selector: string) => layer.match(new RegExp(`${selector.replace(/[.[\]()|]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

  it("defines the segmented control, the figures, the notice and the table in the components layer", () => {
    for (const selector of [".seg", ".stats", ".stat", ".stat-label", ".stat-value", ".stat-sub", ".notice", ".notice-info", ".notice-error", ".table-scroll", ".data-table"]) {
      assert.notEqual(rule(selector), "", `${selector} is defined`);
    }
  });

  it("draws all of them from tokens: no colour value in the whole components layer", () => {
    assert.doesNotMatch(layer.replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-fA-F]{3,8}\b|oklch\(|rgba?\(/);
  });

  it("marks the current segment by aria and a tick, not by colour alone", () => {
    assert.match(layer, /\.seg \[aria-current="page"\]::before/);
    assert.match(layer, /\.seg \[aria-pressed="true"\]/);
  });

  it("lets a module tone a figure and thicken its line through variables, with the platform default", () => {
    assert.match(rule(".stat"), /--stat-tone:\s*var\(--accent\)/);
    assert.match(rule(".stat"), /border-top:\s*var\(--stat-line,\s*1px\)/);
    assert.match(rule(".stat-value"), /color:\s*var\(--stat-tone\)/);
  });

  it("fills the row with figures however many there are, two to a row on a phone", () => {
    assert.match(rule(".stats"), /repeat\(auto-fit,\s*minmax\(10\.625rem,\s*1fr\)\)/);
    assert.match(layer, /@media \(max-width: 900px\)\s*\{\s*\.stats\s*\{[^}]*repeat\(2,/);
  });

  it("ships the shared page kit once each: header, KPI, raised card, status dot, toggle and option cards", () => {
    for (const selector of [".page-header", ".page-header-tools", ".kpi", ".kpi-value", ".kpi-tile", ".kpi-ring", ".avatar", ".card-raised", ".status-dot", ".toggle", ".option-grid", ".option-card"]) {
      assert.notEqual(rule(selector), "", `${selector} is defined`);
      assert.equal(layer.split(new RegExp(`${selector.replace(/[.[\]()|]/g, "\\$&")}\\s*\\{`)).length - 1, 1, `${selector} is declared once`);
    }
  });

  it("lays the figures of a page out four across, two on a tablet and one on a phone", () => {
    assert.match(rule(".kpi-grid"), /repeat\(4,/);
    assert.match(layer, /@media \(max-width: 1100px\)\s*\{\s*\.kpi-grid\s*\{[^}]*repeat\(2,/);
    assert.match(layer, /@media \(max-width: 600px\)\s*\{\s*\.kpi-grid\s*\{[^}]*minmax\(0, 1fr\)/);
  });

  it("tones a KPI through --kpi-tone and draws its ring from a percentage variable, with the platform default", () => {
    assert.match(rule(".kpi"), /--kpi-tone:\s*var\(--accent\)/);
    assert.match(rule(".kpi-ring"), /conic-gradient\([^)]*var\(--kpi-tone\)[^)]*var\(--kpi-ring,\s*0%\)/);
    for (const tone of [".kpi-success", ".kpi-warning", ".kpi-danger"]) assert.notEqual(rule(tone), "", `${tone} is defined`);
  });

  it("raises a card with the shadow token and pulses the live dot only when motion is allowed", () => {
    assert.match(rule(".card-raised"), /box-shadow:\s*var\(--shadow-raised\)/);
    assert.match(layer, /\.status-dot-on\s*\{[^}]*animation:/);
    assert.match(layer, /@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*\.status-dot-on\s*\{[^}]*animation:\s*none/);
  });

  it("makes the toggle and the option card keyboard-visible and marks a checked option by more than colour", () => {
    assert.match(layer, /\.toggle:focus-visible/);
    assert.match(layer, /\.option-card:has\(input:checked\)/);
    assert.match(layer, /\.option-card-danger/);
  });

  it("gives errors and information their own tones, and warnings the default", () => {
    assert.match(rule(".notice"), /--warning-soft/);
    assert.match(rule(".notice-error"), /--danger-soft/);
    assert.match(rule(".notice-info"), /--accent-soft/);
  });

  it("keeps a row header in a table readable, not styled as a column heading", () => {
    const row = rule(".data-table tbody th");
    assert.match(row, /text-transform:\s*none/);
    assert.match(row, /color:\s*var\(--foreground\)/);
  });

  it("keeps a larger target for the segmented control on coarse pointers", () => {
    assert.match(layer, /@media \(pointer: coarse\)\s*\{[^@]*\.seg a[^}]*min-height:\s*2\.75rem/);
  });

  it("offers the forms kit: buttons, a control, a field and its states, and the form layouts", () => {
    for (const selector of [".btn", ".btn-primary", ".btn-sm", ".input", ".field", ".field-label", ".field-help", ".field-error", ".form", ".form-grid", ".form-actions", ".detail-list", ".notice-success"]) {
      assert.notEqual(rule(selector), "", `${selector} is defined`);
    }
    assert.match(rule(".btn-primary"), /background:\s*var\(--accent\)/);
    assert.match(layer, /\.input\[aria-invalid="true"\]\s*\{[^}]*--danger/);
  });

  it("packs a field's rows at the top, so a field with help does not push its neighbours' controls down", () => {
    assert.match(rule(".field"), /align-content:\s*start/);
  });

  it("keeps the page's focus ring on a control instead of hiding it", () => {
    assert.doesNotMatch(layer, /outline:\s*(none|0)/);
    assert.match(layer, /\.input:focus-visible\s*\{[^}]*border-color:\s*var\(--accent\)/);
  });
});

describe("the accent in tokens.css and in the appearance layer", () => {
  // The appearance layer writes --accent and its companions on :root for every page, so whatever it writes is what people see.
  // If tokens.css says something else, tokens.css is not the look: this keeps the two equal at the default hue.
  const written = appearanceCss({ platform: DEFAULT_APPEARANCE, modules: {} });
  const names = ["--accent", "--accent-hover", "--accent-soft", "--accent-soft-foreground", "--ring"];
  const read = (css: string, selector: string, name: string) => css.match(new RegExp(`${selector.replace(/[[\]"=]/g, "\\$&")}\\s*\\{[^}]*?${name}\\s*:\\s*(oklch\\([^)]*\\))`))?.[1];
  const darkTokens = tokens.slice(tokens.indexOf(':root[data-theme="dark"]'));

  for (const name of names) {
    it(`${name} is the same in light`, () => {
      const lightTokens = tokens.slice(0, tokens.indexOf(':root[data-theme="dark"]'));
      assert.equal(lightTokens.match(new RegExp(`${name}\\s*:\\s*(oklch\\([^)]*\\))`))?.[1], written.match(new RegExp(`:root\\[data-theme="light"\\]\\{[^}]*?${name}:(oklch\\([^)]*\\))`))?.[1]);
    });
    it(`${name} is the same in dark`, () => {
      assert.equal(darkTokens.match(new RegExp(`${name}\\s*:\\s*(oklch\\([^)]*\\))`))?.[1], written.match(new RegExp(`:root\\[data-theme="dark"\\]\\{[^}]*?${name}:(oklch\\([^)]*\\))`))?.[1]);
    });
  }
  void read;
});

describe("generic classes shared by modules", () => {
  const rule = (selector: string): string => globals.match(new RegExp(`${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

  it("defines the interactive card, the entrance, the empty state, the chip and the section title once, in the components layer", () => {
    const start = globals.indexOf("@layer components");
    const components = globals.slice(start, globals.indexOf("\n}\n", start));
    for (const selector of [".card-link", ".rise", ".empty", ".chip", ".section-title"]) {
      const declared = [...components.matchAll(new RegExp(`^  ${selector.replace(".", "\\.")}\\s*\\{`, "gm"))];
      assert.equal(declared.length, 1, `${selector} is declared once in @layer components`);
    }
  });

  it("reads colors, radius and timing only from tokens, so one change reaches every module", () => {
    for (const selector of [".card-link", ".rise", ".empty", ".chip", ".section-title"]) {
      assert.doesNotMatch(rule(selector), /#[0-9a-f]{3,8}\b|\brgb\(|\bhsl\(|\boklch\(|\d+ms\b/i, `${selector} holds no literal color or duration`);
    }
    assert.match(rule(".card-link:hover"), /translateY\(/);
  });

  it("moves the interactive card and the entrance only for anyone who did not ask for less motion", () => {
    const reduced = reducedMotionBlocks(globals).join("\n");
    assert.match(reduced, /\.rise\s*\{[^}]*animation:\s*none/);
    assert.match(reduced, /\.card-link:hover[^{]*\{[^}]*transform:\s*none/);
  });

  it("staggers the entrance from one variable a module sets per item", () => {
    assert.match(rule(".rise"), /animation-delay:\s*calc\(var\(--rise-i,\s*0\)/);
  });
});

describe("cascade layers", () => {
  it("orders module, then the company's custom, then the person's, after Tailwind's own layers, so a module keeps beating utilities and only customization beats a module", () => {
    const tailwind = globals.indexOf('@import "tailwindcss"');
    const order = globals.search(/^@layer module,\s*custom,\s*person;/m);
    assert.ok(tailwind >= 0 && order > tailwind, "the order is declared once, after the Tailwind import");
    assert.equal([...globals.matchAll(/^@layer [a-z, ]+;/gm)].length, 1, "one order statement in the file");
  });
});

describe("density", () => {
  it("keeps the default density equal to the spacing tokens tokens.css ships", () => {
    const value = (name: string) => tokens.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1]?.trim();
    assert.equal(value("--layout-gap"), DENSITY_REM.default.layoutGap);
    assert.equal(value("--card-pad"), DENSITY_REM.default.cardPad);
    assert.equal(value("--card-gap"), DENSITY_REM.default.cardGap);
  });

  it("keeps the motion tokens equal to the ones tokens.css ships", () => {
    for (const [name, ms] of [["--duration-fast", "120ms"], ["--duration", "180ms"], ["--duration-slow", "260ms"], ["--stagger", "60ms"]] as const) {
      assert.equal(tokens.match(new RegExp(`^\\s*${name}\\s*:\\s*([^;]+);`, "m"))?.[1]?.trim(), ms, name);
    }
  });
});

describe("admin panel styling", () => {
  it("defines separated panel headers and bodies using shared tokens", () => {
    assert.match(globals, /\.admin-panel-header\s*\{[^}]*border-bottom:[^}]*var\(--border\)/);
    assert.match(globals, /\.admin-panel-body\s*\{[^}]*padding:[^}]*var\(--card-pad\)/);
  });
});

describe("module settings layout", () => {
  it("provides room for module settings while keeping help readable", () => {
    const page = readFileSync(new URL("../src/app/(shell)/settings/page.tsx", import.meta.url), "utf8");
    const form = readFileSync(new URL("../src/components/settings/module-settings.tsx", import.meta.url), "utf8");
    assert.match(page, /max-w-7xl/);
    assert.match(form, /module-setting-input/);
    assert.match(globals, /\.module-setting-input\s*\{[^}]*max-width:/);
    assert.match(globals, /\.module-setting-help\s*\{[^}]*max-width:/);
  });
});

it("lets module endpoint addresses occupy a full row on narrow screens", () => {
  const access = readFileSync(new URL("../src/components/settings/api-access.tsx", import.meta.url), "utf8");
  assert.match(access, /module-endpoint-url/);
  assert.match(globals, /\.module-endpoint-url\s*\{[^}]*flex-basis:\s*100%/);
});
