import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { getNextWorkspaceTab } from "../.test-build/workspace-tabs.js";

const tabs = ["coach", "moves", "engine", "statistics"];

test("workspace tabs navigate with arrows and wrap at either end", () => {
  assert.equal(getNextWorkspaceTab(tabs, "coach", "ArrowRight"), "moves");
  assert.equal(getNextWorkspaceTab(tabs, "statistics", "ArrowRight"), "coach");
  assert.equal(getNextWorkspaceTab(tabs, "coach", "ArrowLeft"), "statistics");
});

test("workspace tabs support Home and End and ignore unrelated keys", () => {
  assert.equal(getNextWorkspaceTab(tabs, "engine", "Home"), "coach");
  assert.equal(getNextWorkspaceTab(tabs, "moves", "End"), "statistics");
  assert.equal(getNextWorkspaceTab(tabs, "moves", "Enter"), null);
});

test("review layout allows natural page scrolling and defines responsive breakpoints", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.app-shell\.review-mode\s*\{[^}]*height\s*:\s*100dvh/);
  assert.doesNotMatch(css, /\.main-area\.review-main\s*\{[^}]*height\s*:\s*100dvh/);
  assert.doesNotMatch(css, /max-width\s*:\s*1600px/);
  assert.match(css, /@media\s*\(max-width:\s*850px\)/);
  assert.match(css, /@media\s*\(max-width:\s*560px\)/);
});
