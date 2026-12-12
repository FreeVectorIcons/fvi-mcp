#!/usr/bin/env node
/**
 * Runs the built stdio server against the fake API, reads each `ui://` view and calls its tool, then writes a
 * page that plays the host: it loads each view in a sandboxed frame, answers `ui/initialize`, sends the tool
 * result and logs whatever the view asks for (`ui/message`, `ui/open-link`). It is a manual preview of the same
 * protocol the tests exercise, not a substitute for a real host. The page has a Light/Dark toggle (sent as
 * `host-context-changed`, as a host does) and a Desktop/Mobile 360 width toggle.
 *
 * Usage: node ./build.mjs && node ./scripts/host-preview.mjs [outDir]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeApi } from "./fake-api.mjs";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const distFile = join(packageRoot, "dist", "mcp-server.mjs");
const outDir = process.argv[2] ?? join(tmpdir(), "fvi-mcp-ui-preview");

const VIEWS = [
  { tool: "list_collection_assets", uri: "ui://freevectoricons/widgets/collection-assets", label: "Collection assets" },
  { tool: "list_community_packs", uri: "ui://freevectoricons/widgets/community-packs", label: "Community packs" },
];

const api = await startFakeApi();
// The server reads pack sample icons from the public site; the preview points that read at the fake API (loopback only).
const views = await api.withClient(distFile, async (client) => {
  const { tools } = await client.listTools();
  const out = [];
  for (const view of VIEWS) {
    const tool = tools.find((candidate) => candidate.name === view.tool);
    if (tool?._meta?.ui?.resourceUri !== view.uri) throw new Error(`${view.tool} is not bound to ${view.uri}`);
    const read = await client.readResource({ uri: view.uri });
    const html = read.contents[0]?.text;
    if (typeof html !== "string") throw new Error(`${view.uri} has no text content`);
    const result = await client.callTool({ name: view.tool, arguments: {} });
    if (!result.structuredContent) throw new Error(`${view.tool} returned no structuredContent`);
    out.push({ ...view, html, structuredContent: result.structuredContent, content: result.content });
  }
  return out;
}, { FVI_PREVIEW_SITE_ORIGIN: api.apiUrl });
api.close();

const drawn = (view) => {
  const rows = view.structuredContent.assets ?? view.structuredContent.packs ?? [];
  return rows.filter((row) => row.svg || (row.svgs && row.svgs.length > 0)).length + "/" + rows.length;
};

const data = JSON.stringify(views.map(({ tool, label, html, structuredContent, content }) => ({ tool, label, html, structuredContent, content })))
  .replace(/</g, "\\u003c");

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MCP host preview</title>
<style>
  :root { color-scheme: light; --bg: #f4f4f5; --panel: #ffffff; --text: #141413; --muted: #5e5d59; --line: #d9d8d2; --accent: #1d4ed8; }
  :root[data-host-theme="dark"] { color-scheme: dark; --bg: #1a1918; --panel: #262624; --text: #f5f4ed; --muted: #b7b5a9; --line: #3d3d3a; --accent: #8fb8ff; }
  body { margin: 0; font: 14px/20px system-ui, sans-serif; color: var(--text); background: var(--bg); }
  header { padding: 12px 20px; background: var(--panel); border-bottom: 1px solid var(--line); display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: center; justify-content: space-between; }
  header p { margin: 4px 0 0; color: var(--muted); max-width: 60ch; }
  .controls { display: flex; flex-wrap: wrap; gap: 12px; }
  .seg { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
  .seg button { font: inherit; color: var(--text); background: transparent; border: 0; padding: 6px 14px; cursor: pointer; }
  .seg button + button { border-left: 1px solid var(--line); }
  .seg button[aria-pressed="true"] { background: var(--accent); color: var(--bg); }
  .views { display: flex; flex-wrap: wrap; gap: 16px; padding: 16px; align-items: flex-start; }
  .view { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; width: min(100%, 720px); }
  :root[data-host-width="mobile"] .view { width: 360px; max-width: 100%; }
  .view h2 { margin: 0; padding: 10px 14px; font-size: 13px; color: var(--muted); border-bottom: 1px solid var(--line); }
  .view iframe { display: block; width: 100%; height: 480px; border: 0; background: transparent; }
  .log { margin: 16px; padding: 12px; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; }
  .log h2 { margin: 0 0 8px; font-size: 13px; color: var(--muted); }
  pre { margin: 0; white-space: pre-wrap; font: 12px/18px ui-monospace, monospace; }
</style>
</head>
<body>
<header>
  <div>
    <strong>MCP host preview</strong>
    <p>Each view loads in a sandboxed frame (<code>sandbox="allow-scripts"</code>) from its <code>ui://</code> resource, with the <code>structuredContent</code> of a real tool call against the stdio server. The host border is the only outer surface.</p>
  </div>
  <div class="controls">
    <div class="seg" role="group" aria-label="Theme"><button type="button" data-theme="light" aria-pressed="true">Light</button><button type="button" data-theme="dark" aria-pressed="false">Dark</button></div>
    <div class="seg" role="group" aria-label="Width"><button type="button" data-width="desktop" aria-pressed="true">Desktop</button><button type="button" data-width="mobile" aria-pressed="false">Mobile 360</button></div>
  </div>
</header>
<div class="views" id="views"></div>
<section class="log"><h2>Messages from the views</h2><pre id="log">(none yet)</pre></section>
<script>
const VIEWS = ${data};
const logEl = document.getElementById("log");
const frames = new Map();
const log = (line) => {
  if (logEl.textContent === "(none yet)") logEl.textContent = "";
  logEl.textContent += line + "\\n";
};
const PROTOCOL = "2026-01-26";
// Neutral host variables, as a host such as Claude supplies them. The view maps them onto its own tokens.
const HOST_VARIABLES = {
  light: { "--color-background-primary": "#ffffff", "--color-background-secondary": "#f5f4ed", "--color-background-tertiary": "#ebe9df", "--color-text-primary": "#141413", "--color-text-secondary": "#5e5d59", "--color-border-primary": "#d9d8d2", "--color-border-secondary": "#e8e6dc" },
  dark: { "--color-background-primary": "#262624", "--color-background-secondary": "#30302e", "--color-background-tertiary": "#3d3d3a", "--color-text-primary": "#f5f4ed", "--color-text-secondary": "#b7b5a9", "--color-border-primary": "#3d3d3a", "--color-border-secondary": "#4a4a46" },
};
let theme = "light";
const hostContext = () => ({ theme, displayMode: "inline", styles: { variables: HOST_VARIABLES[theme] } });
const root = document.documentElement;
root.dataset.hostTheme = theme;
root.dataset.hostWidth = "desktop";

for (const view of VIEWS) {
  const box = document.createElement("section");
  box.className = "view";
  box.innerHTML = '<h2></h2><iframe sandbox="allow-scripts" title=""></iframe>';
  box.querySelector("h2").textContent = view.tool + " \\u2192 " + view.label;
  const frame = box.querySelector("iframe");
  frame.title = view.label;
  frame.srcdoc = view.html;
  frames.set(frame, view);
  document.getElementById("views").appendChild(box);
}

function reply(frame, id, result) {
  frame.contentWindow.postMessage({ jsonrpc: "2.0", id, result }, "*");
}

function setPressed(group, attribute, value) {
  for (const button of document.querySelectorAll('[aria-label="' + group + '"] button')) button.setAttribute("aria-pressed", String(button.dataset[attribute] === value));
}
for (const button of document.querySelectorAll("[data-theme]")) {
  button.addEventListener("click", () => {
    theme = button.dataset.theme;
    root.dataset.hostTheme = theme;
    setPressed("Theme", "theme", theme);
    for (const frame of frames.keys()) {
      frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: hostContext() }, "*");
    }
    log("host: theme " + theme);
  });
}
for (const button of document.querySelectorAll("[data-width]")) {
  button.addEventListener("click", () => {
    root.dataset.hostWidth = button.dataset.width;
    setPressed("Width", "width", button.dataset.width);
    log("host: width " + button.dataset.width);
  });
}

window.addEventListener("message", (event) => {
  const frame = [...frames.keys()].find((candidate) => candidate.contentWindow === event.source);
  if (!frame) return;
  const view = frames.get(frame);
  const message = event.data;
  if (!message || message.jsonrpc !== "2.0") return;
  const label = view.tool;
  if (message.method === "ui/initialize") {
    reply(frame, message.id, {
      protocolVersion: PROTOCOL,
      hostInfo: { name: "fvi-host-preview", version: "0.2.0" },
      hostCapabilities: { openLinks: {}, message: { text: {} } },
      hostContext: hostContext(),
    });
    log(label + ": ui/initialize " + JSON.stringify(message.params?.appInfo ?? {}));
  } else if (message.method === "ui/notifications/initialized") {
    frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: {} } }, "*");
    frame.contentWindow.postMessage(
      {
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: { content: view.content, structuredContent: view.structuredContent },
      },
      "*",
    );
    log(label + ": tool-result sent");
  } else if (message.method === "ui/notifications/size-changed") {
    if (typeof message.params?.height === "number") frame.style.height = Math.max(120, message.params.height) + "px";
  } else if (message.method === "ui/message") {
    log(label + ": ui/message " + JSON.stringify(message.params));
    reply(frame, message.id, {});
  } else if (message.method === "ui/open-link") {
    log(label + ": ui/open-link " + JSON.stringify(message.params));
    reply(frame, message.id, {});
  } else if (message.id !== undefined) {
    log(label + ": unanswered request " + message.method);
  }
});
<\/script>
</body>
</html>
`

mkdirSync(outDir, { recursive: true });
const file = join(outDir, "index.html");
writeFileSync(file, page);
console.log(`host preview written: ${file}`);
console.log(`views: ${views.map((view) => `${view.tool} (${drawn(view)} tiles drawn)`).join(", ")}`);
