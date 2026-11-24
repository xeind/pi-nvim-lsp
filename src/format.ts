// Text the tools return to the model: short, one finding per line, with
// 1-based line and column numbers as editors show them.
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Diagnostic } from "./language-server.ts";

const SEVERITY = ["", "error", "warning", "info", "hint"];

export function formatDiagnostic(path: string, diagnostic: Diagnostic, server: string): string {
  const { line, character } = diagnostic.range.start;
  const severity = SEVERITY[diagnostic.severity ?? 1] ?? "error";
  const source = diagnostic.source ?? server;
  const code = diagnostic.code === undefined ? "" : ` (${diagnostic.code})`;
  const message = diagnostic.message.replace(/\s*\n\s*/g, " ");
  return `${path}:${line + 1}:${character + 1} ${severity} ${source}${code}: ${message}`;
}

interface Location {
  uri?: string;
  targetUri?: string;
  range?: { start: { line: number; character: number } };
  targetSelectionRange?: { start: { line: number; character: number } };
}

/** Definition and reference results: Location, Location[] or LocationLink[]. */
export function formatLocations(result: unknown, cwd: string): string[] {
  const list = (Array.isArray(result) ? result : result ? [result] : []) as Location[];
  return list.flatMap((location) => {
    const uri = location.targetUri ?? location.uri;
    const start = (location.targetSelectionRange ?? location.range)?.start;
    if (!uri || !start || !uri.startsWith("file:")) return [];
    return [`${relative(cwd, fileURLToPath(uri)) || "."}:${start.line + 1}:${start.character + 1}`];
  });
}

/** Hover contents: MarkupContent, MarkedString or MarkedString[]. */
export function formatHover(result: unknown): string {
  const contents = (result as { contents?: unknown } | null)?.contents;
  const parts = Array.isArray(contents) ? contents : contents === undefined ? [] : [contents];
  return parts
    .map((part) => (typeof part === "string" ? part : ((part as { value?: string }).value ?? "")))
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

interface DocumentSymbol {
  name: string;
  kind: number;
  range?: { start: { line: number } };
  location?: { range: { start: { line: number } } };
  children?: DocumentSymbol[];
}

const SYMBOL_KIND: Record<number, string> = {
  2: "module", 5: "class", 6: "method", 7: "property", 8: "field", 9: "constructor", 10: "enum",
  11: "interface", 12: "function", 13: "variable", 14: "constant", 23: "struct", 26: "type",
};

/** Document symbols, hierarchical or flat, indented by depth. */
export function formatSymbols(result: unknown, depth = 0): string[] {
  const list = (Array.isArray(result) ? result : []) as DocumentSymbol[];
  return list.flatMap((symbol) => {
    const line = (symbol.range ?? symbol.location?.range)?.start.line ?? 0;
    const kind = SYMBOL_KIND[symbol.kind] ?? "symbol";
    return [`${"  ".repeat(depth)}${kind} ${symbol.name} (line ${line + 1})`, ...formatSymbols(symbol.children, depth + 1)];
  });
}

/** 0-based position of the first whole-word match of the symbol, for tools called with a name. */
export function positionOfSymbol(text: string, symbol: string): { line: number; character: number } | undefined {
  const pattern = new RegExp(`(^|[^\\w$])${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`);
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    const match = pattern.exec(line);
    if (match) return { line: index, character: match.index + (match[1]?.length ?? 0) };
  }
  return undefined;
}
