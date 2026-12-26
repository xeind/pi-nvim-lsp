// A language server for tests. Its first argument is how it reports: "publish" after a delay (second
// argument, in ms), "answer" a diagnostic request, "stall" on one, "refuse" one and publish, or
// "silent".
import rpc from "vscode-jsonrpc/node.js";

const [mode, delay = "0"] = process.argv.slice(2);
const connection = rpc.createMessageConnection(
  new rpc.StreamMessageReader(process.stdin),
  new rpc.StreamMessageWriter(process.stdout),
);
const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
const items = [{ range, severity: 1, message: `reported by ${mode}` }];
connection.onRequest("initialize", () => ({ capabilities: ["answer", "stall", "refuse"].includes(mode) ? { diagnosticProvider: {} } : {} }));
if (mode !== "refuse") connection.onRequest("textDocument/diagnostic", () => (mode === "stall" ? new Promise(() => {}) : { kind: "full", items }));
connection.onRequest("shutdown", () => null);
connection.onNotification("exit", () => process.exit(0));
connection.onNotification("textDocument/didOpen", ({ textDocument }) => {
  if (mode !== "publish" && mode !== "refuse") return;
  setTimeout(() => connection.sendNotification("textDocument/publishDiagnostics", { uri: textDocument.uri, diagnostics: items }), Number(delay));
});
connection.listen();
