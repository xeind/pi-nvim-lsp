import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDiagnostic, formatHover, formatLocations, formatSymbols, positionOfSymbol } from "../src/format.ts";

test("diagnostics use 1-based positions and keep the source", () => {
  const line = formatDiagnostic(
    "src/a.ts",
    { range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } }, severity: 1, message: "Bad\n  type", source: "typescript", code: 2322 },
    "ts_ls",
  );
  assert.equal(line, "src/a.ts:1:7 error typescript (2322): Bad type");
});

test("locations accept Location, Location[] and LocationLink[]", () => {
  const range = { start: { line: 4, character: 2 } };
  assert.deepEqual(formatLocations({ uri: "file:///p/src/a.ts", range }, "/p"), ["src/a.ts:5:3"]);
  assert.deepEqual(
    formatLocations([{ targetUri: "file:///p/b.ts", targetSelectionRange: range }], "/p"),
    ["b.ts:5:3"],
  );
  assert.deepEqual(formatLocations(null, "/p"), []);
});

test("hover joins markup and marked strings", () => {
  assert.equal(formatHover({ contents: { kind: "markdown", value: "```ts\nconst a: number\n```" } }), "```ts\nconst a: number\n```");
  assert.equal(formatHover({ contents: ["one", { language: "ts", value: "two" }] }), "one\n\ntwo");
  assert.equal(formatHover(null), "");
});

test("symbols are indented by depth", () => {
  const symbols = [{ name: "Box", kind: 5, range: { start: { line: 0 } }, children: [{ name: "open", kind: 6, range: { start: { line: 2 } } }] }];
  assert.deepEqual(formatSymbols(symbols), ["class Box (line 1)", "  method open (line 3)"]);
});

test("finds the first whole-word match of a symbol", () => {
  const source = "const totalCount = 1;\nconst count = totalCount + 1;\n";
  assert.deepEqual(positionOfSymbol(source, "count"), { line: 1, character: 6 });
  assert.deepEqual(positionOfSymbol(source, "$value"), undefined);
  assert.deepEqual(positionOfSymbol("let $value = 1", "$value"), { line: 0, character: 4 });
});
