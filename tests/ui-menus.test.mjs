import test from "node:test";
import assert from "node:assert/strict";

import {
  computeMenuPosition,
  computeTooltipPosition,
  computeNextOptionIndex,
  findTypeaheadIndex,
  normalizeSelectOptions
} from "../public/js/ui-menus.js";

test("computeMenuPosition opens below trigger when viewport space is ample", () => {
  const pos = computeMenuPosition(
    { top: 180, bottom: 204, left: 120, right: 240, width: 120, height: 24 },
    { width: 210, height: 180 },
    { width: 1440, height: 900 }
  );
  assert.equal(pos.placement, "bottom");
  assert.equal(pos.align, "start");
  assert.equal(pos.top, 209);
  assert.equal(pos.left, 120);
  assert.equal(pos.origin, "top left");
  assert.ok(pos.width >= 210);
});

test("computeMenuPosition flips upward when near bottom viewport edge", () => {
  const pos = computeMenuPosition(
    { top: 760, bottom: 784, left: 200, right: 320, width: 120, height: 24 },
    { width: 210, height: 190 },
    { width: 1280, height: 800 }
  );
  assert.equal(pos.placement, "top");
  assert.equal(pos.top, 760 - 5 - 190);
  assert.equal(pos.origin, "bottom left");
});

test("computeMenuPosition right-aligns and clamps when near right viewport edge", () => {
  const pos = computeMenuPosition(
    { top: 120, bottom: 144, left: 1180, right: 1268, width: 88, height: 24 },
    { width: 220, height: 160 },
    { width: 1280, height: 800 }
  );
  assert.equal(pos.align, "end");
  assert.equal(pos.left, 1268 - 220);
  assert.equal(pos.origin, "top right");
  assert.ok(pos.left + pos.width <= 1280 - 8);
});

test("computeTooltipPosition flips to bottom for top telemetry bar and clamps edges", () => {
  const topBarTip = computeTooltipPosition(
    { top: 6, bottom: 30, left: 12, right: 120, width: 108, height: 24 },
    { width: 220, height: 30 },
    { width: 1280, height: 800 },
    { preferred: "auto" }
  );
  assert.equal(topBarTip.placement, "bottom");
  assert.equal(topBarTip.left, 8);
  assert.equal(topBarTip.top, 38);
  assert.ok(topBarTip.arrowLeft >= 12 && topBarTip.arrowLeft <= 208);

  const lowerTip = computeTooltipPosition(
    { top: 600, bottom: 630, left: 600, right: 700, width: 100, height: 30 },
    { width: 180, height: 28 },
    { width: 1280, height: 800 },
    { preferred: "auto" }
  );
  assert.equal(lowerTip.placement, "top");
  assert.equal(lowerTip.top, 600 - 8 - 28);
  assert.equal(lowerTip.left, 560);
  assert.equal(lowerTip.arrowLeft, 90);
});

test("computeNextOptionIndex handles wrap-around Arrow, Home, and End navigation", () => {
  assert.equal(computeNextOptionIndex(0, "ArrowDown", 5), 1);
  assert.equal(computeNextOptionIndex(4, "ArrowDown", 5), 0);
  assert.equal(computeNextOptionIndex(0, "ArrowUp", 5), 4);
  assert.equal(computeNextOptionIndex(2, "Home", 5), 0);
  assert.equal(computeNextOptionIndex(2, "End", 5), 4);
  assert.equal(computeNextOptionIndex(0, "ArrowDown", 0), -1);
});

test("findTypeaheadIndex matches both full label and stripped SSI sector prefix", () => {
  const opts = normalizeSelectOptions([
    { value: "ssimag7", label: "SSI MAG7", meta: "-2.15%", metaTone: "neg" },
    { value: "ssipayfi", label: "SSI PayFi", meta: "+0.84%", metaTone: "pos" },
    { value: "ssilayer1", label: "SSI Layer 1", meta: "-1.89%", metaTone: "neg" },
    { value: "ssidefi", label: "SSI DeFi", meta: "-3.10%", metaTone: "neg" },
    { value: "ssiai", label: "SSI AI", meta: "+2.40%", metaTone: "pos" }
  ]);
  assert.equal(findTypeaheadIndex(opts, "ai", 0), 4);
  assert.equal(findTypeaheadIndex(opts, "pay", 0), 1);
  assert.equal(findTypeaheadIndex(opts, "ssi d", 0), 3);
  assert.equal(findTypeaheadIndex(opts, "zzz", 0), -1);
});
