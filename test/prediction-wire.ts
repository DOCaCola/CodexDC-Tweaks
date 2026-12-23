// macOS integration fixture. Only the installed CLI talks to the mock Responses
// endpoint. It gets an empty home, no credentials and loopback-only networking.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { WebSocketServer, type WebSocket } from "ws";

export const routed = ["anthropic/claude-test", "openrouter/test", "antigravity/test"];
const capabilities = {
  object: "codex_lb.capabilities", service: "codex-lb",
  capabilities: [
    { id: "composer_predictions", models: ["native-test", ...routed] },
    { id: "composer_predictions_manual", models: ["native-manual"] },
  ],
};

// The CLI honors effort overrides only on models that support updates.
const catalog = {
  models: [...routed, "native-test", "native-manual", "native-off"].map((slug, priority) => ({
    slug, display_name: slug, description: "Test", priority,
    default_reasoning_level: "high",
    supported_reasoning_levels: ["high", "low"].map(effort => ({ effort, description: effort })),
    shell_type: "shell_command", visibility: "list", supported_in_api: true,
    base_instructions: "Test", truncation_policy: { mode: "tokens", limit: 10000 },
    experimental_supported_tools: [], supports_parallel_tool_calls: true, support_verbosity: false,
    supports_reasoning_effort_updates: !routed.includes(slug),
    ...(routed.includes(slug) ? { model_provider: "codex-lb" } : {}),
  })),
};

// A local tool makes a lost MCP configuration observable in the request.
const mcp = `
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", line => {
  const request = JSON.parse(line);
  if (request.id == null) return;
  const result = request.method === "initialize"
    ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "demo", version: "1" } }
    : request.method === "tools/list"
      ? { tools: [{ name: "mock_lookup", description: "Test only", inputSchema: { type: "object", properties: {} } }] }
      : {};
  console.log(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
});
`;

function respond(socket: WebSocket, id: string, text: string | null) {
  function send(type: string, event: object) { socket.send(JSON.stringify({ type, ...event })); }
  send("response.created", { response: { id, status: "in_progress", output: [] } });
  if (text !== null) {
    const item = { type: "message", id: "msg_" + id, role: "assistant", phase: "final_answer",
      status: "completed", content: [{ type: "output_text", text }] };
    send("response.output_item.added", { output_index: 0, item: { ...item, content: [], status: "in_progress" } });
    send("response.output_text.delta", { output_index: 0, content_index: 0, item_id: item.id, delta: text });
    send("response.output_item.done", { output_index: 0, item });
  }
  send("response.completed", { response: { id, status: "completed", output: [],
    usage: { input_tokens: 100, output_tokens: 5, total_tokens: 105 } } });
}

export async function mockPredictionServer(t: TestContext, binary: string) {
  const home = mkdtempSync(join(tmpdir(), "codex-predictions-"));
  const server = createServer((req, res) => {
    if (req.url === "/v1/codex-lb/capabilities") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(capabilities));
    } else if (req.url === "/v1/models?client_version=26.1218.42203") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(catalog));
    } else res.writeHead(404).end();
  });
  const ws = new WebSocketServer({ server });
  const frames: any[] = [];
  let count = 0;
  let fail = false;
  ws.on("connection", socket => socket.on("message", data => {
    const frame = JSON.parse(data.toString());
    const warmup = frame.generate === false;
    if (!warmup) frames.push(frame);
    respond(socket, "r_" + ++count, warmup ? null : fail ? "invalid JSON" : JSON.stringify({ suggestion: "Continue" }));
    if (!warmup) fail = false;
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const config = `model = "native-test"
model_provider = "lb"
model_catalog_json = ${JSON.stringify(join(home, "models.json"))}
model_reasoning_effort = "high"
check_for_update_on_startup = false
[model_providers.lb]
name = "OpenAI"
base_url = "http://127.0.0.1:${(server.address() as AddressInfo).port}/v1"
wire_api = "responses"
supports_websockets = true
[mcp_servers.demo]
command = ${JSON.stringify(process.execPath)}
args = [${JSON.stringify(join(home, "mock-mcp.mjs"))}]
required = true
`;
  writeFileSync(join(home, "config.toml"), config);
  writeFileSync(join(home, "models.json"), JSON.stringify(catalog));
  writeFileSync(join(home, "mock-mcp.mjs"), mcp);
  const child = spawn("/usr/bin/sandbox-exec", [
    "-p", '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))',
    binary, "app-server", "--listen", "stdio://",
  ], { cwd: home, env: { HOME: home, CODEX_HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } });
  const closed = once(child, "close");
  child.stderr.resume();
  t.after(async () => {
    child.stdin.end();
    const timeout = setTimeout(() => child.kill("SIGKILL"), 3000);
    try { await closed; } finally {
      clearTimeout(timeout);
      for (const socket of ws.clients) socket.terminate();
      ws.close();
      server.close();
      rmSync(home, { recursive: true, force: true });
    }
  });

  let seq = 0;
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<any>>>();
  const completed = new Map<string, ReturnType<typeof Promise.withResolvers<any>>>();
  const send = (msg: object) => child.stdin.write(JSON.stringify(msg) + "\n");
  function call(method: string, params: object) {
    const result = Promise.withResolvers<any>();
    pending.set(++seq, result);
    send({ id: seq, method, params });
    return result.promise;
  }
  createInterface({ input: child.stdout }).on("line", line => {
    const msg = JSON.parse(line);
    if (msg.method === "turn/completed") completed.get(msg.params.threadId)?.resolve(msg.params.turn);
    const request = pending.get(msg.id);
    if (!request || msg.method) return;
    pending.delete(msg.id);
    if (msg.error) request.reject(new Error(msg.error.message));
    else request.resolve(msg.result);
  });
  child.on("close", code => {
    for (const waiter of [...pending.values(), ...completed.values()]) waiter.reject(new Error("CLI closed " + code));
  });
  await call("initialize", { clientInfo: { name: "predictions_test", version: "0.1.0" }, capabilities: { experimentalApi: true } });
  send({ method: "initialized" });
  return {
    frames, config,
    failNextSample() { fail = true; },
    sampleThread: (args: object) => call("thread/sample", args),
    async parent(model: string) {
      const { thread } = await call("thread/start", {
        model, modelProvider: "lb", cwd: home, approvalPolicy: "never", sandbox: "read-only",
      });
      const done = Promise.withResolvers<any>();
      completed.set(thread.id, done);
      await call("turn/start", { threadId: thread.id, input: [{ type: "text", text: "Parent turn" }] });
      const turn = await done.promise;
      completed.delete(thread.id);
      assert.equal(turn.status, "completed");
      return { hostId: "local", threadId: thread.id, latestTurnId: turn.id };
    },
  };
}
