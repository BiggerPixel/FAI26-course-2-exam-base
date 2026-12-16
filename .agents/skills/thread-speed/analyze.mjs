// Thread speed report for T3 Code.
//
// Reads T3 Code's local database (read-only) and the provider event logs, and
// reports where the time in recent threads went: startup before the agent does
// anything, MCP servers connecting, each tool call, model time between steps,
// and time spent waiting on the student. It focuses on slow, heavy, repeated
// and failed tool calls, and on what happens when a new thread starts.
//
// It never changes anything, never sends anything anywhere, and never prints
// chat messages: only tool names, timings, sizes and short command text.
//
// Run it with ./run.sh (macOS, Linux) or ./run.ps1 (Windows): they use
// T3 Code's own built-in runtime, so nothing extra needs to be installed.
// `--help` lists the options.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const HELP = `Usage: run.sh [options]   (Windows: run.ps1 [options])

  --threads N        How many recent threads to analyse (default 8).
  --thread ID        Analyse this thread (repeat for more). "current" = this thread.
  --project ID       Use this T3 Code project (default: the current thread's project).
  --all-projects     Look at recent threads in every project.
  --since HOURS      Only threads created in the last HOURS hours.
  --include-subagents  Also analyse subagent threads.
  --timelines N      Show the step-by-step startup of the N slowest new threads (default 2).
  --top N            Rows in the top lists (default 10).
  --json             Print JSON instead of Markdown.
  --payload          Print only the compact summary that Pixel sends to the teacher
                     (tool report_thread_speed): timings, tool names, models. No chat
                     text, thread titles or command input.
  --out FILE         Also write the report to FILE (default: a file in the temp folder).
  --db FILE          Path to T3 Code's statev2.sqlite (default: found automatically).
  --help             Show this help.`;

// Thresholds. Calls and pauses at or above these are flagged.
const SLOW_CALL_S = 10;
const VERY_SLOW_CALL_S = 30;
const LONG_PAUSE_S = 15;
const HEAVY_OUTPUT_CHARS = 20_000; // roughly 5k tokens
const SLOW_MCP_CONNECT_MS = 3_000;
const BIG_CONTEXT_TOKENS = 40_000;
const LOG_SCAN_LINE_LIMIT = 4_000;

const TOOL_TYPES = new Set([
  "command_execution", "dynamic_tool", "mcp_tool_call", "file_change", "file_search",
  "web_search", "image_view", "subagent", "user_input_request", "secret_request",
]);
const MODEL_TYPES = new Set(["assistant_message", "reasoning"]);
const WAIT_TOOL = /(AskUserQuestion|request_secret|t3_pending_request|ExitPlanMode|request_user_input)/i;
const NETWORK_CMD = /\b(git\s+(fetch|pull|clone|push|ls-remote)|npm\s+(i|install|ci|update)|npx|pnpm\s+(i|install)|yarn(\s+install)?|bun\s+(i|install)|pip3?\s+install|brew\s+(install|update|upgrade)|curl|wget)\b/;

// ---------- arguments ----------

function parseArgs(argv) {
  const o = { threads: 8, thread: [], timelines: 2, top: 10, json: false, allProjects: false, includeSubagents: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) fail(`${a} needs a value.`);
      return v;
    };
    switch (a) {
      case "--threads": o.threads = posInt(next(), a); break;
      case "--thread": o.thread.push(next()); break;
      case "--project": o.project = next(); break;
      case "--all-projects": o.allProjects = true; break;
      case "--since": o.sinceHours = Number(next()); break;
      case "--include-subagents": o.includeSubagents = true; break;
      case "--timelines": o.timelines = Math.max(0, parseInt(next(), 10) || 0); break;
      case "--top": o.top = posInt(next(), a); break;
      case "--json": o.json = true; break;
      case "--payload": o.payload = true; break;
      case "--out": o.out = next(); break;
      case "--db": o.db = next(); break;
      case "-h": case "--help": console.log(HELP); process.exit(0);
      default: fail(`Unknown option ${a}.\n\n${HELP}`);
    }
  }
  return o;
}

function posInt(v, name) {
  const n = parseInt(v, 10);
  if (!(n > 0)) fail(`${name} needs a positive number.`);
  return n;
}

function fail(msg, code = 2) {
  console.error(`thread-speed: ${msg}`);
  process.exit(code);
}

// ---------- database ----------

function findDb(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.T3CODE_HOME) candidates.push(path.join(process.env.T3CODE_HOME, "userdata", "statev2.sqlite"));
  candidates.push(path.join(os.homedir(), ".t3", "userdata", "statev2.sqlite"));
  for (const c of candidates) if (fs.existsSync(c)) return c;
  fail(`Could not find T3 Code's database. Looked in:\n  ${candidates.join("\n  ")}\nPass --db <path to statev2.sqlite>.`, 3);
}

async function openDb(file) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    fail(`This runtime (Node ${process.versions.node}) has no built-in SQLite. Run the script with run.sh / run.ps1, which use T3 Code's own runtime.`, 4);
  }
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    db.prepare("select 1 from orchestration_v2_projection_threads limit 1").get();
    return { db, snapshot: false };
  } catch (first) {
    // A sandbox can forbid the shared-memory file a live database needs. An
    // immutable open still works, but it may miss the newest activity.
    try {
      const url = new URL(`file://${path.resolve(file).replace(/\\/g, "/").replace(/^([A-Za-z]:)/, "/$1")}`);
      url.searchParams.set("immutable", "1");
      const db = new DatabaseSync(url, { readOnly: true });
      db.prepare("select 1 from orchestration_v2_projection_threads limit 1").get();
      return { db, snapshot: true };
    } catch {
      fail(`Could not read ${file}: ${first.message}`, 3);
    }
  }
}

// ---------- helpers ----------

const ms = (iso) => (iso ? Date.parse(iso) : NaN);
const ok = (n) => Number.isFinite(n);

function fmtS(msVal) {
  if (!ok(msVal)) return "–";
  const s = msVal / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  const r = Math.round(s - m * 60);
  return r === 60 ? `${m + 1}m 00s` : `${m}m ${String(r).padStart(2, "0")}s`;
}

function fmtK(n) {
  if (!ok(n) || n === null) return "–";
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

function median(xs) {
  const v = xs.filter(ok).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function pct(xs, p) {
  const v = xs.filter(ok).sort((a, b) => a - b);
  if (!v.length) return NaN;
  return v[Math.min(v.length - 1, Math.floor((p / 100) * v.length))];
}

const sum = (xs) => xs.filter(ok).reduce((a, b) => a + b, 0);

function cell(s) {
  return String(s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function table(headers, rows) {
  if (!rows.length) return "_None._\n";
  const out = [`| ${headers.join(" | ")} |`, `| ${headers.map(() => "---").join(" | ")} |`];
  for (const r of rows) out.push(`| ${r.map(cell).join(" | ")} |`);
  return out.join("\n") + "\n";
}

function redact(s) {
  return String(s ?? "")
    .replace(/((?:api[_-]?key|token|secret|password|passwd|authorization|bearer)["']?\s*[:=]?\s*["']?)[^\s"',}]+/gi, "$1***")
    .replace(/\b[A-Za-z0-9_\-]{32,}\b/g, "…");
}

function clip(s, n = 90) {
  const t = redact(String(s ?? "").replace(/\s+/g, " ").trim());
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

function unwrapShell(cmd) {
  let c = String(cmd ?? "").trim();
  // The input may be clipped, so the closing quote is optional.
  const m = c.match(/^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*?)(?:\1\s*)?$/) || c.match(/^(?:\S*\\)?(?:pwsh|powershell)(?:\.exe)?\s+(?:-\w+\s+)*-Command\s+(['"]?)([\s\S]*?)(?:\1\s*)?$/i);
  if (m) c = m[2];
  return c.replace(/^cd\s+[^;&|]+(?:;|&&)\s*/, "").trim();
}

const MULTI = new Set(["git", "npm", "npx", "pnpm", "yarn", "bun", "gh", "docker", "brew", "cargo", "pip", "pip3", "uv", "t3", "node", "python", "python3"]);

function shellLabel(cmd) {
  const c = unwrapShell(cmd);
  const first = c.split(/\s*(?:&&|\|\||;|\||\n)\s*/)[0] || "";
  const toks = first.split(/\s+/).filter((t) => t && !/^[A-Z_][A-Z0-9_]*=/.test(t));
  const prog = (toks[0] || "?").split(/[\\/]/).pop();
  let sub = "";
  if (MULTI.has(prog)) {
    const s = toks.slice(1).find((t) => !t.startsWith("-"));
    if (s && /^[a-z][\w:-]*$/i.test(s)) sub = ` ${s}`;
  }
  return `${prog}${sub}`;
}

function toolName(raw) {
  const n = String(raw ?? "?");
  let m = n.match(/^mcp__(.+?)__(.+)$/);
  if (m) return `${m[1]} › ${m[2]}`;
  m = n.match(/^([A-Za-z0-9_-]+)\.(.+)$/);
  if (m) return `${m[1]} › ${m[2]}`;
  return n;
}

// ---------- reading threads ----------

function loadThreadRows(db, opts, current) {
  const base = `select thread_id, project_id, title, default_provider, created_at, updated_at, archived_at,
      json_extract(payload_json,'$.lineage.relationshipToParent') rel,
      json_extract(payload_json,'$.worktreePath') worktree
    from orchestration_v2_projection_threads`;
  const byId = db.prepare(`${base} where thread_id = ?`);

  if (opts.thread.length) {
    return opts.thread.map((id) => {
      const real = id === "current" ? current : id;
      const row = real && byId.get(real);
      if (!row) fail(`No thread with id ${id}${id === "current" ? " (T3CODE_THREAD_ID is not set)" : ""}.`);
      return row;
    });
  }

  let projectId = opts.project;
  let scope = "project";
  if (!projectId && !opts.allProjects) {
    const cur = current && byId.get(current);
    if (cur) projectId = cur.project_id;
    else {
      const cwd = path.resolve(process.cwd());
      const viaWorktree = db.prepare(`${base} where json_extract(payload_json,'$.worktreePath') = ? order by created_at desc limit 1`).get(cwd);
      if (viaWorktree) projectId = viaWorktree.project_id;
      else {
        const projects = db.prepare("select project_id, workspace_root from projection_projects where deleted_at is null").all();
        const hit = projects.filter((p) => cwd === p.workspace_root || cwd.startsWith(p.workspace_root + path.sep))
          .sort((a, b) => b.workspace_root.length - a.workspace_root.length)[0];
        if (hit) projectId = hit.project_id;
      }
    }
    if (!projectId) scope = "all";
  }
  if (opts.allProjects) scope = "all";

  const where = ["deleted_at is null"];
  const params = [];
  if (scope === "project") { where.push("project_id = ?"); params.push(projectId); }
  if (!opts.includeSubagents) where.push("coalesce(json_extract(payload_json,'$.lineage.relationshipToParent'),'') <> 'subagent'");
  if (ok(opts.sinceHours)) { where.push("created_at >= ?"); params.push(new Date(Date.now() - opts.sinceHours * 3600_000).toISOString()); }
  params.push(opts.threads);
  const rows = db.prepare(`${base} where ${where.join(" and ")} order by created_at desc limit ?`).all(...params);
  rows.scope = scope;
  rows.projectId = projectId;
  return rows;
}

function loadThread(db, row) {
  const runs = db.prepare(`select run_id, ordinal, status, provider, requested_at, completed_at,
      json_extract(payload_json,'$.startedAt') started_at,
      json_extract(payload_json,'$.modelSelection.model') model,
      json_extract(payload_json,'$.modelSelection.options') options
    from orchestration_v2_projection_runs where thread_id = ? order by ordinal`).all(row.thread_id);

  const items = db.prepare(`select turn_item_id id, run_id, type, status, ordinal,
      json_extract(payload_json,'$.startedAt') s,
      json_extract(payload_json,'$.completedAt') e,
      json_extract(payload_json,'$.updatedAt') u,
      json_extract(payload_json,'$.toolName') tool,
      substr(json_extract(payload_json,'$.input'),1,600) input,
      json_extract(payload_json,'$.title') title,
      coalesce(length(json_extract(payload_json,'$.output')), length(json_extract(payload_json,'$.results')), length(json_extract(payload_json,'$.diffStr')), 0) out_len,
      json_extract(payload_json,'$.exitCode') exit_code,
      json_extract(payload_json,'$.fileName') file_name,
      json_extract(payload_json,'$.patterns[0]') pattern,
      json_extract(payload_json,'$.failure.message') failure
    from orchestration_v2_projection_turn_items
    where thread_id = ? and type not in ('checkpoint','notification','todo_list','handoff')
    order by ordinal`).all(row.thread_id);

  const turns = db.prepare(`select a.run_id, pt.started_at, pt.completed_at,
      json_extract(pt.payload_json,'$.tokenUsage.usedTokens') ctx,
      json_extract(pt.payload_json,'$.turnTokenUsage.inputTokens') in_tok,
      json_extract(pt.payload_json,'$.turnTokenUsage.cachedInputTokens') cached_tok,
      json_extract(pt.payload_json,'$.turnTokenUsage.outputTokens') out_tok
    from orchestration_v2_projection_provider_turns pt
    left join orchestration_v2_projection_run_attempts a on a.attempt_id = pt.run_attempt_id
    where pt.thread_id = ?`).all(row.thread_id);

  const requests = db.prepare(`select kind, status, created_at, resolved_at
    from orchestration_v2_projection_runtime_requests where thread_id = ?`).all(row.thread_id);

  return { runs, items, turns, requests };
}

// ---------- startup log (MCP servers, first model response) ----------

async function readStartupLog(logDir, threadId) {
  const file = path.join(logDir, `events.${threadId}.log`);
  if (!fs.existsSync(file)) return null;
  const res = { file, provider: null, openedAt: NaN, firstModelAt: NaN, turnStartedAt: NaN, servers: new Map(), graceMs: null };
  const stream = fs.createReadStream(file, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let n = 0;
  try {
    for await (const line of rl) {
      if (++n > LOG_SCAN_LINE_LIMIT) break;
      const m = line.match(/^\[([^\]]+)\]\s+\w+:\s+(.*)$/);
      if (!m) continue;
      const ts = Date.parse(m[1]);
      const body = m[2];
      if (!res.provider) {
        const p = body.match(/"provider":"([^"]+)"/);
        if (p) res.provider = p[1];
      }
      if (!ok(res.openedAt) && /"method":"thread\/(start|resume)"|"type":"query\.open"/.test(body)) {
        res.openedAt = ts;
        const g = body.match(/"mcp_optional_startup_grace_ms":(\d+)/);
        if (g) res.graceMs = Number(g[1]);
        continue;
      }
      if (body.includes("mcpServer/startupStatus/updated")) {
        const params = safeJson(body)?.event?.payload?.params;
        if (params?.name) {
          const s = res.servers.get(params.name) || { name: params.name, startedAt: ts, status: null, durationMs: null, error: null };
          if (params.status === "starting" && !ok(s.startedAt)) s.startedAt = ts;
          if (params.status && params.status !== "starting") {
            if (!s.status || s.status === "starting") s.endedAt = ts;
            s.status = params.status;
          } else if (!s.status) s.status = "starting";
          if (params.durationMs != null) s.durationMs = params.durationMs;
          if (params.error || params.failureReason) s.error = clip(params.error || params.failureReason, 120);
          res.servers.set(params.name, s);
        }
        continue;
      }
      if (body.includes('"subtype":"init"') && body.includes('"mcp_servers"')) {
        const list = safeJson(body)?.event?.payload?.mcp_servers;
        if (Array.isArray(list)) {
          for (const sv of list) {
            res.servers.set(sv.name, { name: sv.name, status: sv.status, durationMs: null, error: sv.error ? clip(sv.error, 120) : null, startedAt: res.openedAt, endedAt: ts });
          }
        }
        continue;
      }
      if (!ok(res.turnStartedAt) && /"method":"turn\/started"/.test(body)) res.turnStartedAt = ts;
      if (ok(res.openedAt) && !ok(res.firstModelAt)) {
        const isModel = /"type":"message_start"/.test(body)
          || (/"method":"item\/started"/.test(body) && !/"type":"userMessage"/.test(body));
        if (isModel) {
          res.firstModelAt = ts;
          break;
        }
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return res;
}

function safeJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}

// ---------- analysis ----------

function classify(it) {
  if (it.type === "command_execution" && it.input === "Preparing workspace") return "prep";
  if (it.type === "user_input_request" || it.type === "secret_request") return "wait";
  if ((it.type === "dynamic_tool" || it.type === "mcp_tool_call") && WAIT_TOOL.test(it.tool || "")) return "wait";
  if (it.type === "subagent") return "subagent";
  if (TOOL_TYPES.has(it.type)) return "tool";
  if (MODEL_TYPES.has(it.type)) return "model";
  return null;
}

function labelOf(it) {
  switch (it.type) {
    case "command_execution":
      return it.input === "Preparing workspace" ? "T3 › prepare workspace" : `shell › ${shellLabel(it.input)}`;
    case "dynamic_tool":
    case "mcp_tool_call":
      return toolName(it.tool);
    case "file_change": return "edit file";
    case "web_search": return "web search";
    case "file_search": return "file search";
    case "subagent": return "subagent";
    case "user_input_request": return "question to the student";
    case "secret_request": return "secret request";
    case "reasoning": return "model thinking";
    case "assistant_message": return "assistant text";
    case "user_message": return "user message";
    default: return it.type;
  }
}

function inputOf(it) {
  switch (it.type) {
    case "command_execution": return it.input === "Preparing workspace" ? "" : clip(unwrapShell(it.input), 100);
    case "file_change": return clip(it.file_name ? path.basename(it.file_name) : "", 100);
    case "web_search": return clip(it.pattern, 100);
    case "subagent": return clip(it.title, 100);
    default: {
      const s = it.input && it.input !== "{}" ? it.input : "";
      return clip(s, 100);
    }
  }
}

const PRIORITY = { wait: 5, prep: 4, subagent: 3, tool: 2, model: 1 };

// Splits a run's wall time by what was happening. Where several things overlap
// the higher-priority category wins; time with nothing recorded is "between",
// which is the model deciding its next step, API latency, or startup.
function breakdown(intervals, t0, t1) {
  const totals = { wait: 0, prep: 0, subagent: 0, tool: 0, model: 0, between: 0 };
  const segments = [];
  if (!(t1 > t0)) return { totals, segments };
  const pts = new Set([t0, t1]);
  const live = intervals.filter((iv) => iv.e > t0 && iv.s < t1 && iv.e > iv.s);
  for (const iv of live) { pts.add(Math.max(iv.s, t0)); pts.add(Math.min(iv.e, t1)); }
  const xs = [...pts].sort((a, b) => a - b);
  for (let i = 0; i < xs.length - 1; i++) {
    const a = xs[i];
    const b = xs[i + 1];
    const mid = (a + b) / 2;
    let best = null;
    for (const iv of live) if (iv.s <= mid && iv.e > mid && (!best || PRIORITY[iv.cat] > PRIORITY[best])) best = iv.cat;
    const cat = best || "between";
    totals[cat] += b - a;
    const last = segments[segments.length - 1];
    if (last && last.cat === cat && last.e === a) last.e = b;
    else segments.push({ cat, s: a, e: b });
  }
  return { totals, segments };
}

function effortOf(options) {
  const list = safeJson(options);
  if (!Array.isArray(list)) return null;
  const hit = list.find((o) => /effort/i.test(o?.id ?? ""));
  return hit ? String(hit.value) : null;
}

function analyseThread(row, data, now, currentId) {
  const { runs, items, turns, requests } = data;
  const runsOut = [];
  const calls = [];

  for (const run of runs) {
    const t0 = ms(run.requested_at);
    const running = !run.completed_at && ["running", "starting", "preparing", "waiting", "queued"].includes(run.status);
    const runItems = items.filter((it) => it.run_id === run.run_id);
    const lastItemEnd = Math.max(...runItems.map((it) => ms(it.e) || ms(it.u)).filter(ok), t0);
    const t1 = ms(run.completed_at) || (running ? now : lastItemEnd);

    const intervals = [];
    const runCalls = [];
    for (const it of runItems) {
      const cat = classify(it);
      const s = ms(it.s);
      if (!cat || !ok(s)) continue;
      const stillRunning = !it.e && ["running", "pending", "waiting"].includes(it.status);
      const e = ms(it.e) || (stillRunning && running ? now : ms(it.u) || s);
      intervals.push({ cat, s, e });
      if (cat === "model") continue;
      const failed = it.status === "failed" || (it.exit_code != null && Number(it.exit_code) !== 0) || !!it.failure;
      runCalls.push({
        threadId: row.thread_id, threadTitle: row.title, runOrdinal: run.ordinal, cat,
        type: it.type, name: labelOf(it), input: inputOf(it), rawKey: `${it.type}|${it.tool || ""}|${it.input || it.file_name || it.pattern || ""}`,
        startOffsetMs: s - t0, durationMs: e - s, outputChars: it.out_len || 0, status: it.status, failed,
        stillRunning, network: it.type === "command_execution" && NETWORK_CMD.test(unwrapShell(it.input)),
      });
    }
    for (const rq of requests) {
      const s = ms(rq.created_at);
      if (!ok(s) || s < t0 || s > t1) continue;
      intervals.push({ cat: "wait", s, e: ms(rq.resolved_at) || (running ? now : t1) });
    }

    const { totals, segments } = breakdown(intervals, t0, t1);
    const firstActivity = runItems
      .filter((it) => it.type !== "user_message" && classify(it) !== "prep" && ok(ms(it.s)))
      .map((it) => ms(it.s)).sort((a, b) => a - b)[0];
    const firstText = runItems.filter((it) => it.type === "assistant_message" && ok(ms(it.s))).map((it) => ms(it.s)).sort((a, b) => a - b)[0];
    const prepEnd = Math.max(t0, ...intervals.filter((iv) => iv.cat === "prep").map((iv) => iv.e));

    // Pauses: runs of "between"/"model" time with no tool running.
    const pauses = [];
    let cur = null;
    for (const seg of segments) {
      if (seg.cat === "between" || seg.cat === "model") {
        if (cur && cur.e === seg.s) cur.e = seg.e;
        else { cur = { s: seg.s, e: seg.e }; pauses.push(cur); }
      } else cur = null;
    }
    const sortedCalls = [...runCalls].sort((a, b) => a.startOffsetMs - b.startOffsetMs);
    const longPauses = pauses
      .filter((p) => p.e - p.s >= LONG_PAUSE_S * 1000)
      .map((p) => {
        const before = [...sortedCalls].reverse().find((c) => t0 + c.startOffsetMs + c.durationMs <= p.s + 1);
        const after = sortedCalls.find((c) => t0 + c.startOffsetMs >= p.e - 1);
        const isStartup = !before && ok(firstActivity) && p.e <= firstActivity + 1;
        return { threadId: row.thread_id, threadTitle: row.title, runOrdinal: run.ordinal, startOffsetMs: p.s - t0, durationMs: p.e - p.s, after: before?.name ?? (isStartup ? "(start of run)" : "(start)"), before: after?.name ?? (running ? "(still running)" : "(end of run)") };
      });

    const runTurns = turns.filter((t) => t.run_id === run.run_id);
    runsOut.push({
      runId: run.run_id, ordinal: run.ordinal, status: run.status, running, provider: run.provider, model: run.model, effort: effortOf(run.options),
      requestedAt: run.requested_at, totalMs: t1 - t0, agentMs: t1 - t0 - totals.wait,
      queueMs: ms(run.started_at) - t0, prepMs: totals.prep, toFirstActivityMs: ok(firstActivity) ? firstActivity - Math.max(prepEnd, t0) : NaN,
      toFirstActivityFromRequestMs: ok(firstActivity) ? firstActivity - t0 : NaN,
      toFirstTextMs: ok(firstText) ? firstText - t0 : NaN, totals,
      toolCalls: runCalls.filter((c) => c.cat === "tool" || c.cat === "subagent").length,
      contextTokens: Math.max(0, ...runTurns.map((t) => t.ctx || 0)) || null,
      inputTokens: sum(runTurns.map((t) => t.in_tok)) || null,
      outputTokens: sum(runTurns.map((t) => t.out_tok)) || null,
      longPauses, calls: runCalls,
    });
    calls.push(...runCalls);
  }

  // Identical calls (same tool, same input) repeated within this thread.
  const groups = new Map();
  for (const c of calls) {
    if (c.cat !== "tool" || c.name.startsWith("T3 ›")) continue;
    const g = groups.get(c.rawKey) || [];
    g.push(c);
    groups.set(c.rawKey, g);
  }
  const repeats = [...groups.values()].filter((g) => g.length > 1).map((g) => ({
    threadId: row.thread_id, threadTitle: row.title, name: g[0].name, input: g[0].input, count: g.length, totalMs: sum(g.map((c) => c.durationMs)),
  }));

  return {
    threadId: row.thread_id, title: row.title, createdAt: row.created_at, provider: row.default_provider,
    isCurrent: row.thread_id === currentId, subagent: row.rel === "subagent", runs: runsOut, calls, repeats,
  };
}

// ---------- report ----------

function buildReport(threads, meta, opts) {
  const top = opts.top;
  const allCalls = threads.flatMap((t) => t.calls);
  const toolCalls = allCalls.filter((c) => c.cat === "tool" || c.cat === "subagent");
  const firstRuns = threads.map((t) => ({ t, r: t.runs.find((r) => r.ordinal === 1) })).filter((x) => x.r);
  const doneFirst = firstRuns.filter((x) => !x.r.running);

  // Per-tool aggregate.
  const byTool = new Map();
  for (const c of toolCalls) {
    const a = byTool.get(c.name) || { name: c.name, durations: [], failed: 0, out: [], threads: new Set(), startup: 0 };
    a.durations.push(c.durationMs);
    a.out.push(c.outputChars);
    if (c.failed) a.failed++;
    a.threads.add(c.threadId);
    if (c.runOrdinal === 1) a.startup++;
    byTool.set(c.name, a);
  }
  const tools = [...byTool.values()].map((a) => ({
    name: a.name, calls: a.durations.length, totalMs: sum(a.durations), medianMs: median(a.durations), maxMs: Math.max(...a.durations),
    failed: a.failed, avgOutputChars: Math.round(sum(a.out) / a.out.length), threads: a.threads.size,
  })).sort((a, b) => b.totalMs - a.totalMs);

  // What every new thread does: tools in run 1, per thread.
  const startupTools = new Map();
  for (const { t, r } of doneFirst) {
    const seen = new Map();
    for (const c of r.calls) if (c.cat === "tool" || c.cat === "subagent") seen.set(c.name, (seen.get(c.name) || 0) + c.durationMs);
    for (const [name, d] of seen) {
      const s = startupTools.get(name) || { name, threads: 0, durations: [] };
      s.threads++;
      s.durations.push(d);
      startupTools.set(name, s);
    }
  }
  const recurring = [...startupTools.values()]
    .filter((s) => doneFirst.length >= 2 && s.threads / doneFirst.length >= 0.5)
    .map((s) => ({ ...s, medianMs: median(s.durations) }))
    .sort((a, b) => b.medianMs - a.medianMs);

  // MCP servers.
  const mcp = new Map();
  for (const t of threads) {
    const log = t.startupLog;
    if (!log) continue;
    for (const s of log.servers.values()) {
      const a = mcp.get(s.name) || { name: s.name, seen: 0, durations: [], problems: new Map() };
      a.seen++;
      const d = s.durationMs ?? (ok(s.endedAt) && ok(s.startedAt) ? s.endedAt - s.startedAt : null);
      if (d != null) a.durations.push(d);
      // "pending" and "needs-auth" connectors do not hold up the start.
      if (s.status && !["ready", "connected", "disabled", "pending", "needs-auth", "starting"].includes(s.status)) {
        const key = s.error ? `${s.status}: ${s.error}` : s.status;
        a.problems.set(key, (a.problems.get(key) || 0) + 1);
      }
      mcp.set(s.name, a);
    }
  }
  const mcpRows = [...mcp.values()].map((a) => ({ ...a, maxMs: a.durations.length ? Math.max(...a.durations) : NaN, medianMs: median(a.durations) }))
    .sort((a, b) => (b.problems.size - a.problems.size) || ((b.maxMs || 0) - (a.maxMs || 0)));

  const allRepeats = threads.flatMap((t) => t.repeats);
  const counts = {
    repeatedCalls: allRepeats.length,
    repeatedMs: sum(allRepeats.map((r) => r.totalMs * (1 - 1 / r.count))),
    failedCalls: toolCalls.filter((c) => c.failed).length,
    heavyOutputs: allCalls.filter((c) => c.outputChars >= HEAVY_OUTPUT_CHARS).length,
    longPauses: threads.reduce((n, t) => n + t.runs.reduce((m, r) => m + r.longPauses.length, 0), 0),
  };
  const slowest = [...toolCalls].sort((a, b) => b.durationMs - a.durationMs).slice(0, top);
  const heavy = allCalls.filter((c) => c.outputChars >= HEAVY_OUTPUT_CHARS).sort((a, b) => b.outputChars - a.outputChars).slice(0, top);
  const repeats = threads.flatMap((t) => t.repeats).sort((a, b) => b.totalMs - a.totalMs).slice(0, top);
  const failed = toolCalls.filter((c) => c.failed).sort((a, b) => b.durationMs - a.durationMs).slice(0, top);
  const pauses = threads.flatMap((t) => t.runs.flatMap((r) => r.longPauses)).sort((a, b) => b.durationMs - a.durationMs).slice(0, top);

  // Medians for new-thread startups.
  const M = (f) => median(doneFirst.map(({ r }) => f(r)));
  const startup = {
    threads: doneFirst.length,
    medianTotalMs: M((r) => r.totalMs),
    medianAgentMs: M((r) => r.agentMs),
    maxAgentMs: Math.max(...doneFirst.map(({ r }) => r.agentMs)),
    medianQueueMs: M((r) => r.queueMs),
    medianPrepMs: M((r) => r.prepMs),
    medianToFirstActivityMs: M((r) => r.toFirstActivityMs),
    medianToFirstTextMs: M((r) => r.toFirstTextMs),
    medianToolMs: M((r) => r.totals.tool + r.totals.subagent),
    medianModelMs: M((r) => r.totals.model + r.totals.between),
    medianWaitMs: M((r) => r.totals.wait),
    medianToolCalls: M((r) => r.toolCalls),
    medianContextTokens: M((r) => r.contextTokens ?? NaN),
  };

  const findings = buildFindings({ startup, doneFirst, recurring, mcpRows, toolCalls, repeats, heavy, failed, pauses, threads });

  return { meta, startup, counts, findings, firstRuns, tools, recurring, mcpRows, slowest, heavy, repeats, failed, pauses };
}

function buildFindings(x) {
  // estMs ranks the findings: the estimated time each one costs per thread.
  const f = [];
  const { startup, doneFirst } = x;
  const n = doneFirst.length;
  const perThread = (total) => total / Math.max(1, x.threads.length);

  if (n && startup.medianToFirstActivityMs >= 8000) {
    const slowServers = x.mcpRows.filter((s) => s.maxMs >= SLOW_MCP_CONNECT_MS || s.problems.size);
    const ev = slowServers.length
      ? ` MCP servers that were slow or failed while connecting: ${slowServers.slice(0, 4).map((s) => `${s.name} (${s.problems.size ? [...s.problems.keys()][0] : `up to ${fmtS(s.maxMs)}`})`).join(", ")}.`
      : " MCP servers connected quickly, so this is mostly the agent starting and the first model call (instructions, tool lists and context are sent before anything happens).";
    f.push({ estMs: startup.medianToFirstActivityMs, title: `New threads wait ${fmtS(startup.medianToFirstActivityMs)} (median) before the agent does anything.`, detail: `Measured from when the workspace is ready to the first tool call or text.${ev}` });
  }

  for (const s of x.recurring.filter((r) => r.medianMs >= 2000).slice(0, 5)) {
    const net = /shell › (git|npm|npx|curl|wget|pip|brew|yarn|pnpm|bun)/.test(s.name) ? " It goes over the network." : "";
    f.push({ estMs: s.medianMs, title: `Every new thread runs ${s.name} (${s.threads}/${n} threads, median ${fmtS(s.medianMs)} each).`, detail: `This cost is paid on every new thread before the student gets an answer.${net} Check whether the instructions require it on every start, or whether it can be skipped, cached or run less often.` });
  }

  if (n && startup.medianModelMs >= 20_000) {
    const efforts = doneFirst.map(({ r }) => r.effort).filter(Boolean);
    const high = efforts.filter((e) => /high|max/i.test(e)).length;
    const models = [...new Set(doneFirst.map(({ r }) => r.model).filter(Boolean))].slice(0, 3).join(", ");
    f.push({ estMs: startup.medianModelMs, title: `The model spends ${fmtS(startup.medianModelMs)} (median) per new thread thinking or waiting on the API between steps.`, detail: `That is time with no tool running, across about ${Math.round(startup.medianToolCalls)} sequential tool calls. Every step is a new round trip to the model. Fewer startup steps cut this the most.${high ? ` ${high}/${efforts.length} new threads used high effort, which makes every step slower.` : ""}${models ? ` Models: ${models}.` : ""}` });
  }

  if (n && startup.medianContextTokens >= BIG_CONTEXT_TOKENS) {
    f.push({ estMs: 0, title: `The context in a new thread is already about ${fmtK(startup.medianContextTokens)} tokens after the first turn.`, detail: "Instructions, skills, MCP tool lists and tool output are all re-read on every model call. A big context makes every step slower and more expensive." });
  }

  const verySlow = x.toolCalls.filter((c) => c.cat !== "wait" && c.durationMs >= VERY_SLOW_CALL_S * 1000);
  if (verySlow.length) {
    const names = [...new Set(verySlow.map((c) => c.name))].slice(0, 4).join(", ");
    f.push({ estMs: median(verySlow.map((c) => c.durationMs)), title: `${verySlow.length} tool call(s) took ${VERY_SLOW_CALL_S}s or more: ${names}.`, detail: "See “Slowest single calls” below." });
  }

  if (x.repeats.length) {
    const wasted = sum(x.repeats.map((r) => r.totalMs * (1 - 1 / r.count)));
    f.push({ estMs: perThread(wasted), title: `${x.repeats.length} identical call(s) were repeated in the same thread (about ${fmtS(wasted)} spent on repeats in total, ${fmtS(perThread(wasted))} per thread).`, detail: "Same tool, same input. Often the agent re-reads a file or re-runs a check it already has the answer to." });
  }

  if (x.heavy.length) {
    f.push({ estMs: 0, title: `${x.heavy.length} call(s) returned more than ${fmtK(HEAVY_OUTPUT_CHARS)} characters of output.`, detail: "Large output stays in the context, so every later model call in that thread gets slower and costlier." });
  }

  if (x.failed.length) {
    f.push({ estMs: perThread(sum(x.failed.map((c) => c.durationMs))), title: `${x.failed.length} tool call(s) failed.`, detail: "A failed call usually means a retry or a detour. See “Failed calls” below." });
  }

  if (n && startup.medianWaitMs >= 10_000) {
    f.push({ estMs: 0, title: `About ${fmtS(startup.medianWaitMs)} per new thread is spent waiting on the student (questions, approvals, secrets).`, detail: "This is not slowness in the agent, and it is left out of “agent time”." });
  }

  return f.sort((a, b) => b.estMs - a.estMs);
}

function renderMarkdown(rep, threads, opts) {
  const L = [];
  const { meta, startup } = rep;
  L.push("# T3 Code thread speed report", "");
  L.push(`Generated ${meta.generatedAt} · ${meta.threadCount} thread(s) ${meta.scopeText} · T3 Code data: \`${meta.dbDir}\``);
  if (meta.snapshot) L.push("", "> Note: the database could only be opened as a snapshot, so the newest activity may be missing.");
  L.push("", "Times: **agent time** = the whole turn minus time spent waiting on the student. **Between steps** = no tool running: the model is thinking, or waiting on the API.", "");

  L.push("## Summary", "");
  if (startup.threads) {
    L.push(`- **New-thread startup** (first turn of each thread, n=${startup.threads}): median agent time **${fmtS(startup.medianAgentMs)}**, slowest ${fmtS(startup.maxAgentMs)}.`);
    L.push(`- Where it goes (medians): queue ${fmtS(startup.medianQueueMs)} · workspace ${fmtS(startup.medianPrepMs)} · before first activity **${fmtS(startup.medianToFirstActivityMs)}** · tools **${fmtS(startup.medianToolMs)}** · between steps / model **${fmtS(startup.medianModelMs)}** · waiting on student ${fmtS(startup.medianWaitMs)}.`);
    L.push(`- First visible text after ${fmtS(startup.medianToFirstTextMs)} (median). About ${Math.round(startup.medianToolCalls)} tool calls per first turn. Context after first turn ≈ ${fmtK(startup.medianContextTokens)} tokens.`);
  } else {
    L.push("- No finished first turns in the selected threads.");
  }
  L.push("");
  if (rep.findings.length) {
    L.push("### Findings (largest estimated time first)", "");
    rep.findings.forEach((f, i) => L.push(`${i + 1}. **${f.title}** ${f.detail}`));
    L.push("");
  }

  L.push("## New-thread startup, per thread", "");
  L.push(table(
    ["Thread", "Created", "Model (effort)", "Agent time", "Before 1st activity", "1st text", "Tools", "Between steps", "Waiting on student", "Tool calls", "Context tokens"],
    rep.firstRuns.map(({ t, r }) => [
      `${clip(t.title, 38)}${t.isCurrent ? " (this thread)" : ""}${r.running ? " ⏳" : ""}`, t.createdAt.slice(0, 16).replace("T", " "),
      `${r.model ?? "?"}${r.effort ? ` (${r.effort})` : ""}`, fmtS(r.agentMs), fmtS(r.toFirstActivityMs), fmtS(r.toFirstTextMs),
      fmtS(r.totals.tool + r.totals.subagent), fmtS(r.totals.model + r.totals.between), fmtS(r.totals.wait), r.toolCalls, fmtK(r.contextTokens),
    ]),
  ));

  if (rep.recurring.length) {
    L.push("## What every new thread runs", "", "Tool calls found in at least half of the first turns. These are paid on every new thread.", "");
    L.push(table(["Tool", "Threads", "Median time", "Slowest"], rep.recurring.slice(0, opts.top).map((s) => [s.name, `${s.threads}/${startup.threads}`, fmtS(s.medianMs), fmtS(Math.max(...s.durations))])));
  }

  L.push("## MCP servers at startup", "");
  if (rep.mcpRows.length) {
    L.push(table(["Server", "Seen in threads", "Median connect", "Slowest connect", "Problems"], rep.mcpRows.slice(0, 20).map((s) => [
      s.name, s.seen, fmtS(s.medianMs), fmtS(s.maxMs), [...s.problems].map(([k, v]) => `${k} ×${v}`).join("; ") || "–",
    ])));
    const grace = threads.map((t) => t.startupLog?.graceMs).find((g) => g != null);
    if (grace != null) L.push(`Codex waits up to ${fmtS(grace)} for optional MCP servers before it starts the turn.`, "");
  } else L.push("_No provider startup logs found for these threads._", "");

  L.push("## Tools by total time", "");
  L.push(table(["Tool", "Calls", "Total", "Median", "Max", "Failed", "Avg output chars", "Threads"], rep.tools.slice(0, opts.top * 2).map((t) => [
    t.name, t.calls, fmtS(t.totalMs), fmtS(t.medianMs), fmtS(t.maxMs), t.failed || "", fmtK(t.avgOutputChars), t.threads,
  ])));

  L.push(`## Slowest single calls (≥ ${SLOW_CALL_S}s is slow)`, "");
  L.push(table(["Time", "Tool", "Thread · turn", "At", "Input"], rep.slowest.map((c) => [
    `${fmtS(c.durationMs)}${c.durationMs >= SLOW_CALL_S * 1000 ? " ⚠️" : ""}${c.stillRunning ? " ⏳" : ""}`, `${c.name}${c.network ? " 🌐" : ""}`, `${clip(c.threadTitle, 30)} · ${c.runOrdinal}`, `+${fmtS(c.startOffsetMs)}`, c.input,
  ])));

  L.push(`## Long pauses between steps (≥ ${LONG_PAUSE_S}s with no tool running)`, "");
  L.push(table(["Pause", "Thread · turn", "At", "Previous step", "Next step"], rep.pauses.map((p) => [
    fmtS(p.durationMs), `${clip(p.threadTitle, 30)} · ${p.runOrdinal}`, `+${fmtS(p.startOffsetMs)}`, p.after, p.before,
  ])));

  L.push(`## Heavy outputs (≥ ${fmtK(HEAVY_OUTPUT_CHARS)} characters)`, "");
  L.push(table(["Output chars", "Tool", "Thread · turn", "Input"], rep.heavy.map((c) => [fmtK(c.outputChars), c.name, `${clip(c.threadTitle, 30)} · ${c.runOrdinal}`, c.input])));

  L.push("## Repeated identical calls", "");
  L.push(table(["Times", "Total", "Tool", "Thread", "Input"], rep.repeats.map((r) => [r.count, fmtS(r.totalMs), r.name, clip(r.threadTitle, 30), r.input])));

  L.push("## Failed calls", "");
  L.push(table(["Time", "Tool", "Thread · turn", "Input"], rep.failed.map((c) => [fmtS(c.durationMs), c.name, `${clip(c.threadTitle, 30)} · ${c.runOrdinal}`, c.input])));

  // Step-by-step timelines of the slowest new-thread startups.
  const slowFirst = rep.firstRuns.filter(({ r }) => !r.running).sort((a, b) => b.r.agentMs - a.r.agentMs).slice(0, opts.timelines);
  for (const { t, r } of slowFirst) {
    L.push(`## Startup timeline: ${clip(t.title, 60)}`, "");
    L.push(`Thread \`${t.threadId}\`, turn 1, ${r.model ?? "?"}${r.effort ? ` (${r.effort})` : ""}. Agent time ${fmtS(r.agentMs)}.`, "");
    const log = t.startupLog;
    const t0 = ms(r.requestedAt);
    // Entries are sorted by time; `order` keeps a stable order at equal times.
    const entries = [];
    const add = (at, text) => entries.push({ at, order: entries.length, text });
    if (log && ok(log.openedAt)) {
      add(log.openedAt, `${pad(`+${fmtS(log.openedAt - t0)}`)}           agent session opened (${log.provider ?? "provider"})`);
      // Servers that needed a second or more, or failed. "pending" and
      // "needs-auth" connectors do not hold up the start, so they are left out.
      for (const s of log.servers.values()) {
        const bad = s.status && !["ready", "connected", "disabled", "pending", "needs-auth", "starting"].includes(s.status);
        if ((s.durationMs ?? 0) < 1000 && !bad) continue;
        const at = ok(s.endedAt) ? s.endedAt : log.openedAt;
        add(at, `${pad(`+${fmtS(at - t0)}`)}           MCP server ${s.name}: ${s.status}${s.durationMs != null ? ` after ${fmtS(s.durationMs)}` : ""}${s.error ? ` (${s.error})` : ""}`);
      }
      if (ok(log.firstModelAt)) add(log.firstModelAt, `${pad(`+${fmtS(log.firstModelAt - t0)}`)}           first model output`);
    }
    let prevEnd = t0;
    for (const c of [...r.calls].sort((a, b) => a.startOffsetMs - b.startOffsetMs)) {
      const s = t0 + c.startOffsetMs;
      if (s - prevEnd >= 3000) add(prevEnd, `${pad("")}  ${pad(fmtS(s - prevEnd), 7)}  … between steps (model / API)`);
      const flag = c.durationMs >= SLOW_CALL_S * 1000 ? " ⚠️" : "";
      add(s, `${pad(`+${fmtS(c.startOffsetMs)}`)}  ${pad(fmtS(c.durationMs), 7)}  ${c.name}${c.network ? " 🌐" : ""}${flag}${c.input ? `  ${clip(c.input, 70)}` : ""}`);
      prevEnd = Math.max(prevEnd, s + c.durationMs);
    }
    const end = t0 + r.totalMs;
    if (end - prevEnd >= 3000) add(prevEnd, `${pad("")}  ${pad(fmtS(end - prevEnd), 7)}  … between steps (model / API)`);
    add(end, `${pad(`+${fmtS(r.totalMs)}`)}           turn finished`);
    L.push("```text", `${pad("start")}  ${pad("takes", 7)}  step`);
    for (const e of entries.sort((a, b) => a.at - b.at || a.order - b.order)) L.push(e.text);
    L.push("```", "");
  }

  L.push("---", "Legend: ⚠️ slow call · 🌐 network command · ⏳ still running. The report holds tool names, timings, sizes and short command text. It holds no chat messages.");
  return L.join("\n");
}

// The summary Pixel sends to the teacher with `report_thread_speed`. Keep it
// small (the agent copies it into the tool call) and free of chat text,
// thread titles and command input. The course server checks the same shape.
function buildPayload(rep) {
  const n = (x) => (ok(x) ? Math.round(x) : null);
  const done = rep.firstRuns.filter(({ r }) => !r.running);
  const models = new Map();
  for (const { r } of done) {
    const key = `${r.provider}|${r.model}|${r.effort}`;
    const m = models.get(key) || { provider: r.provider ?? null, model: r.model ?? "unknown", effort: r.effort ?? null, threads: 0 };
    m.threads++;
    models.set(key, m);
  }
  const s = rep.startup;
  return {
    version: 1,
    platform: `${process.platform} ${os.release()}`,
    runtime: rep.meta.runtime,
    threads: rep.meta.threadCount,
    newThreads: s.threads,
    startup: {
      medianAgentMs: n(s.medianAgentMs), maxAgentMs: n(s.maxAgentMs),
      medianToFirstActivityMs: n(s.medianToFirstActivityMs), medianToFirstTextMs: n(s.medianToFirstTextMs),
      medianToolMs: n(s.medianToolMs), medianModelMs: n(s.medianModelMs), medianWaitMs: n(s.medianWaitMs),
      medianPrepMs: n(s.medianPrepMs), medianToolCalls: n(s.medianToolCalls), medianContextTokens: n(s.medianContextTokens),
    },
    models: [...models.values()].sort((a, b) => b.threads - a.threads).slice(0, 8),
    startupTools: rep.recurring.slice(0, 15).map((t) => ({ name: t.name, threads: t.threads, medianMs: n(t.medianMs), maxMs: n(Math.max(...t.durations)) })),
    tools: rep.tools.slice(0, 15).map((t) => ({ name: t.name, calls: t.calls, totalMs: n(t.totalMs), medianMs: n(t.medianMs), maxMs: n(t.maxMs), failed: t.failed, avgOutputChars: n(t.avgOutputChars) })),
    mcpServers: rep.mcpRows.slice(0, 12).map((m) => ({ name: m.name, threads: m.seen, medianMs: n(m.medianMs), maxMs: n(m.maxMs), problems: [...m.problems].slice(0, 3).map(([k, v]) => `${k} ×${v}`) })),
    slowCalls: rep.slowest.slice(0, 10).map((c) => ({ name: c.name, ms: n(c.durationMs), turn: c.runOrdinal })),
    counts: { ...rep.counts, repeatedMs: n(rep.counts.repeatedMs) },
    findings: rep.findings.slice(0, 8).map((f) => f.title),
  };
}

function pad(s, n = 8) {
  return String(s).padStart(n);
}

// ---------- main ----------

async function main() {
  // Stop quietly when the reader closes the pipe early (for example `| head`).
  process.stdout.on("error", (e) => { if (e.code === "EPIPE") process.exit(0); throw e; });
  const opts = parseArgs(process.argv.slice(2));
  const dbFile = findDb(opts.db);
  const { db, snapshot } = await openDb(dbFile);
  const current = process.env.T3CODE_THREAD_ID || null;
  const now = Date.now();

  const rows = loadThreadRows(db, opts, current);
  if (!rows.length) fail("No threads found for this project. Try --all-projects.", 1);

  const logDir = path.join(path.dirname(dbFile), "logs", "provider");
  const threads = [];
  for (const row of rows) {
    const t = analyseThread(row, loadThread(db, row), now, current);
    t.startupLog = await readStartupLog(logDir, row.thread_id).catch(() => null);
    threads.push(t);
  }
  db.close();

  let projectTitle = null;
  if (rows.scope === "project" && rows.projectId) {
    try {
      const { db: db2 } = await openDb(dbFile);
      projectTitle = db2.prepare("select title from projection_projects where project_id = ?").get(rows.projectId)?.title ?? null;
      db2.close();
    } catch { /* title is optional */ }
  }

  const meta = {
    generatedAt: new Date(now).toISOString().slice(0, 16).replace("T", " ") + " UTC",
    dbDir: path.dirname(dbFile).replace(os.homedir(), "~"),
    threadCount: threads.length,
    scopeText: opts.thread.length ? "(chosen by id)" : rows.scope === "all" ? "across all projects, newest first" : `in project “${projectTitle ?? rows.projectId}”, newest first`,
    currentThreadId: current,
    snapshot,
    platform: `${process.platform} ${os.release()}`,
    runtime: `node ${process.versions.node}${process.versions.electron ? ` / electron ${process.versions.electron}` : ""}`,
  };

  const rep = buildReport(threads, meta, opts);
  if (opts.payload) {
    process.stdout.write(JSON.stringify(buildPayload(rep)) + "\n");
    return;
  }
  let text;
  if (opts.json) {
    const json = {
      ...rep,
      mcpRows: rep.mcpRows.map((s) => ({ ...s, problems: Object.fromEntries(s.problems) })),
      firstRuns: rep.firstRuns.map(({ t, r }) => ({ threadId: t.threadId, title: t.title, isCurrent: t.isCurrent, ...r, calls: undefined })),
      threads: threads.map((t) => ({ ...t, calls: undefined, startupLog: t.startupLog && { ...t.startupLog, servers: [...t.startupLog.servers.values()] } })),
    };
    text = JSON.stringify(json, null, 2);
  } else text = renderMarkdown(rep, threads, opts);

  const out = opts.out || path.join(os.tmpdir(), `t3-thread-speed-${new Date(now).toISOString().replace(/[:.]/g, "-").slice(0, 19)}.${opts.json ? "json" : "md"}`);
  try {
    fs.writeFileSync(out, text + "\n");
  } catch (e) {
    console.error(`thread-speed: could not write ${out}: ${e.message}`);
  }
  process.stdout.write(text + "\n");
  if (!opts.json) process.stdout.write(`\nReport saved to: ${out}\n`);
}

main().catch((e) => fail(e?.stack || String(e), 1));
