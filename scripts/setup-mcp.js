#!/usr/bin/env node
/**
 * NEXUS MCP Setup Wizard — npx create-nexus-mcp
 * ===============================================
 * T4.2 from NEXUS Implementation Plan (Phase 4, P0)
 *
 * One-command setup for Claude Desktop / Cursor integration:
 *   npx create-nexus-mcp
 *
 * Workflow:
 *   1. Detect OS → find Claude Desktop config path
 *   2. Prompt for NEXUS server URL + API key
 *   3. Validate connectivity (GET /health/live)
 *   4. Write claude_desktop_config.json entry
 *   5. Print success + first-run commands
 *
 * Supports:
 *   macOS  → ~/Library/Application Support/Claude/claude_desktop_config.json
 *   Windows → %APPDATA%/Claude/claude_desktop_config.json
 *   Linux  → ~/.config/Claude/claude_desktop_config.json
 *   Local mode (no URL) → stdio transport with node path
 */

import fs from "fs";
import path from "path";
import readline from "readline";
import os from "os";
import { execSync } from "child_process";

const NEXUS_VERSION = "0.4.0";

// ─── ANSI colours ─────────────────────────────────────────────────────────────
const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  red: "\x1b[31m",
  orange: "\x1b[38;5;208m",
};

function c(color, text) { return `${color}${text}${C.reset}`; }
function bold(t) { return c(C.bold, t); }
function ok(t) { return c(C.green, `✓ ${t}`); }
function warn(t) { return c(C.yellow, `⚠ ${t}`); }
function err(t) { return c(C.red, `✗ ${t}`); }
function info(t) { return c(C.cyan, `→ ${t}`); }

// ─── Claude Desktop config path ───────────────────────────────────────────────

function getClaudeConfigPath() {
  const platform = process.platform;
  if (platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json");
  }
  if (platform === "win32") {
    return path.join(process.env.APPDATA || "", "Claude", "claude_desktop_config.json");
  }
  // Linux / other
  return path.join(os.homedir(), ".config", "Claude", "claude_desktop_config.json");
}

// ─── Connectivity check ───────────────────────────────────────────────────────

async function checkConnectivity(url, apiKey) {
  const healthUrl = `${url.replace(/\/$/, "")}/health/live`;
  try {
    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers["X-API-Key"] = apiKey;
    const res = await fetch(healthUrl, { headers, signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const data = await res.json();
      return { ok: true, status: data.status };
    }
    return { ok: false, error: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ─── Read/write config ────────────────────────────────────────────────────────

function readConfig(configPath) {
  if (!fs.existsSync(configPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch {
    console.warn(warn("Could not parse existing config — will create fresh entry"));
    return {};
  }
}

function writeConfig(configPath, config) {
  const dir = path.dirname(configPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const backup = configPath + ".bak";
  if (fs.existsSync(configPath)) fs.copyFileSync(configPath, backup);
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
}

// ─── Prompt helper ────────────────────────────────────────────────────────────

function prompt(rl, question, defaultVal = "") {
  return new Promise(resolve => {
    const suffix = defaultVal ? ` [${C.dim}${defaultVal}${C.reset}]` : "";
    rl.question(`${question}${suffix}: `, answer => {
      resolve(answer.trim() || defaultVal);
    });
  });
}

// ─── Find local NEXUS install ─────────────────────────────────────────────────

function findLocalNexus() {
  // Check if running inside a NEXUS repo
  const candidates = [
    path.join(process.cwd(), "packages", "mcp-server", "dist", "index.js"),
    path.join(process.cwd(), "dist", "index.js"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n${bold(c(C.orange, "⬡ NEXUS"))}`);
  console.log(`${c(C.dim, `MCP Setup Wizard v${NEXUS_VERSION}`)}\n`);
  console.log(`${info("Connect NEXUS to Claude Desktop in under 2 minutes.")}\n`);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  // Detect OS config path
  const configPath = getClaudeConfigPath();
  console.log(`${ok("Claude Desktop config:")} ${c(C.dim, configPath)}`);

  // Mode selection
  console.log(`\n${bold("Deployment mode:")}`);
  console.log(`  ${c(C.cyan, "1")} Local  — NEXUS runs on this machine (stdio, free)`);
  console.log(`  ${c(C.cyan, "2")} Hosted — NEXUS running on a server (HTTP + API key)\n`);

  const mode = await prompt(rl, "Select mode", "1");
  const isHosted = mode.trim() === "2";

  let serverUrl = "";
  let apiKey = "";
  let mcpEntry;

  if (isHosted) {
    // Hosted mode: HTTP transport
    serverUrl = await prompt(rl, "NEXUS server URL", "https://your-nexus-server.com");
    serverUrl = serverUrl.replace(/\/$/, "");

    apiKey = await prompt(rl, "API key (nexus:trade:... or nexus:read:...)");
    if (!apiKey) {
      console.log(err("API key required for hosted mode."));
      rl.close();
      process.exit(1);
    }

    // Validate connectivity
    process.stdout.write(`${info("Testing connectivity...")} `);
    const check = await checkConnectivity(serverUrl, apiKey);
    if (check.ok) {
      console.log(ok(`Connected! (status: ${check.status})`));
    } else {
      console.log(warn(`Could not reach server: ${check.error}`));
      const cont = await prompt(rl, "Continue anyway? (y/N)", "N");
      if (cont.toLowerCase() !== "y") {
        rl.close();
        process.exit(1);
      }
    }

    mcpEntry = {
      command: "npx",
      args: ["-y", "@nexus-trading/mcp-server", "--http", serverUrl],
      env: {
        NEXUS_API_KEY: apiKey,
        NEXUS_API_URL: serverUrl,
      },
    };

  } else {
    // Local mode: stdio transport
    const localPath = findLocalNexus();
    let nodePath = "";
    try { nodePath = execSync("which node", { encoding: "utf8" }).trim(); } catch {}

    if (localPath) {
      console.log(ok(`Found local NEXUS: ${c(C.dim, localPath)}`));
      mcpEntry = {
        command: nodePath || "node",
        args: [localPath],
        env: {
          NEXUS_API_URL: await prompt(rl, "Regime API URL", "http://localhost:8000"),
          NEXUS_API_KEY: await prompt(rl, "API key (leave blank for dev mode)", ""),
        },
      };
    } else {
      // Not in a NEXUS repo — install via npm
      console.log(info("Installing @nexus-trading/mcp-server globally..."));
      mcpEntry = {
        command: "npx",
        args: ["-y", "@nexus-trading/mcp-server"],
        env: {
          NEXUS_API_URL: await prompt(rl, "Regime API URL", "http://localhost:8000"),
          NEXUS_API_KEY: await prompt(rl, "API key (leave blank for dev mode)", ""),
        },
      };
    }
  }

  // Remove empty env keys
  for (const k of Object.keys(mcpEntry.env)) {
    if (!mcpEntry.env[k]) delete mcpEntry.env[k];
  }

  // Write config
  const config = readConfig(configPath);
  if (!config.mcpServers) config.mcpServers = {};

  // Check for existing NEXUS entry
  if (config.mcpServers.nexus) {
    const overwrite = await prompt(rl, warn("NEXUS entry already exists. Overwrite? (y/N)"), "N");
    if (overwrite.toLowerCase() !== "y") {
      console.log(info("Keeping existing entry. Setup cancelled."));
      rl.close();
      return;
    }
  }

  config.mcpServers.nexus = mcpEntry;
  writeConfig(configPath, config);

  console.log(`\n${ok("Configuration written!")}\n`);

  // Print first-run guide
  console.log(`${bold("━".repeat(50))}`);
  console.log(`${bold(c(C.green, "NEXUS is connected to Claude Desktop!"))}\n`);
  console.log(`${bold("First commands to try in Claude:")}\n`);
  console.log(`  ${c(C.cyan, "nexus_get_health")}        — Check connectivity + system status`);
  console.log(`  ${c(C.cyan, "nexus_get_regime")}        — Detect BTC/USDT market regime`);
  console.log(`  ${c(C.cyan, "nexus_recommend_strategy")} — Get strategy for current regime`);
  console.log(`  ${c(C.cyan, "nexus_propose_trade")}     — Propose a trade (goes through TrustBridge)\n`);
  console.log(`${c(C.dim, "Restart Claude Desktop to load the new MCP server.")}`);
  console.log(`${bold("━".repeat(50))}\n`);

  // Generate example claude_desktop_config.json snippet
  const snippet = {
    mcpServers: {
      nexus: mcpEntry,
    },
  };
  console.log(`${c(C.dim, "Config entry added:")}`);
  console.log(`${c(C.dim, JSON.stringify(snippet, null, 2))}\n`);

  rl.close();
}

main().catch(e => {
  console.error(err(`Setup failed: ${e.message}`));
  process.exit(1);
});
