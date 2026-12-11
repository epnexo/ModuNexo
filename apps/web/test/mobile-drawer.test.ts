import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

const source = readFileSync(join(import.meta.dirname, "../src/components/shell/mobile-drawer.tsx"), "utf8");

describe("mobile drawer", () => {
  // The top bar has a backdrop filter, which makes it the containing block of any fixed descendant: a drawer
  // rendered inside it is only as tall as the bar, and its links spill over the page without a background.
  test("is rendered in the body, outside the top bar", () => {
    assert.match(source, /createPortal\(/);
    assert.match(source, /document\.body/);
  });

  // `foreground` is near white in the dark theme, so a scrim made of it lightens the page instead of dimming it.
  test("dims the page with a dark scrim in both themes", () => {
    assert.match(source, /bg-black\/50/);
    assert.doesNotMatch(source, /bg-foreground\//);
  });
});
