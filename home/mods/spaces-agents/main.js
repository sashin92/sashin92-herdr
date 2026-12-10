// Workspace spaces with their agents under them, in one list (the Spaces and
// Agents lists merged; made from the spaces mod, with the agents mod's rows).
//
// Spaces: stable colored avatars, worktrees under their checkout, grouped by
// machine when more than one is known. After a space's name, the repo its first
// terminal is in now, only where unusual: branch, ahead/behind. Click to switch,
// right-click for its menu, drag to reorder.
//
// Agents: under their space, in the order agents() gives them, each with its
// program's icon, a name (a tab someone named, else the agent's own title), how
// long since its state changed, and its status; its sub-agents under it as a
// tree. Click to go to its pane. The chevron at the end of a space's row folds
// its agents. No priority view and no pins here: the agents mod has those.
//
// Folding: spaces fold by themselves unless that is switched off (the button
// in the sidebar's header, sidebar-header; kept as shared "spaces.autofold"). Then
// only the space you're in is unfolded, plus any you unfolded by its chevron
// (they stay until folded again), and a folded space still shows the agents
// that need you. A folded space, and a folded machine, sums its agents up as
// one mark per state.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, InputState, Input } from "gpui-base";
import { spaces, machines, panes, agents, terminals, focused, setAgentOrder, run, openOverlay, exec, hc, notify, nextCommand, checking, props, settings, theme, shared, setShared, watchFolder, window, layout } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Text sizes are written for a 12px sidebar; all of them move with the terminals'
// font size (settings' `font_size`) plus what the layout gives this mod
// (`"props": { "font_offset": -1 }` on its block; default -1): 11 gives a 10px sidebar.
const fs = (n) => n + (settings().font_size ?? 11) + (props()?.font_offset ?? -1) - 12;

// Display cells: wide characters (Hangul, CJK, full-width, emoji) take two.
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u;
const cells = (text) => [...text].reduce((n, ch) => n + (WIDE.test(ch) ? 2 : 1), 0);

// A name as one line, or as two when it doesn't fit in `fit` cells: broken after
// the last space that fits (unless that leaves the first line under half full),
// else inside the word. What the second line can't hold is cut where it's drawn.
function twoLines(text, fit) {
  if (cells(text) <= fit) return [text];
  let n = 0, cut = 0, space = 0;
  for (const ch of text) {
    const w = cells(ch);
    if (n + w > fit) break;
    n += w;
    cut += ch.length;
    if (ch === " ") space = cut;
  }
  if (space * 2 >= cut) cut = space;
  return cut ? [text.slice(0, cut).trimEnd(), text.slice(cut).trimStart()] : [text];
}

// The space you're in: a tint of the accent, clear of the sidebar and of hover.
const picked = (t) => t.accent.slice(0, 7) + "40";

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 23 : 24);
const RAIL_CELL = 32;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// From the agents mod: how an agent's row is named, ranked and timed.
// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it, and Codex's blinking "[ ! ] " / "[ . ] " mark.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const st = listed.get(k.address) ?? k.status;
  return st === "error" ? "blocked" : st === "done" ? "idle" : st;
};

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.retrying = new Set(); // unreachable machines being dialed again
    this.lost = new Set(); // machines that couldn't be reached and haven't connected since
    this.renaming = null; // { name, input }: the machine whose title is a text box now
    this.nameWidth = new Map(); // agent address -> the width its name has in its row, px
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    // Agents: the spaces whose agents are folded away (kept across restarts) and the agents whose sub-agents are.
    try { this.foldedSpaces = new Set(JSON.parse(localStorage.getItem("spaces.folded") ?? "[]")); } catch { this.foldedSpaces = new Set(); }
    // Spaces unfolded by hand while they fold by themselves: they stay open.
    try { this.pinned = new Set(JSON.parse(localStorage.getItem("spaces.pinned") ?? "[]")); } catch { this.pinned = new Set(); }
    this.foldedAgents = new Set();
    this.foldPress = null;
    this.listed = new Map();
    cx.timer.every(30000, (cx) => cx.notify()); // the rows' "5m" moves on
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    if (!checking()) cx.spawn(async cx => {
      for (;;) {
        if ((await nextCommand()) !== "rename") continue;
        const name = shared("machine.rename");
        if (this.machines.some(m => m.name === name)) this.startRename(name, cx);
      }
    });
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  // Dials an unreachable machine now, not at the core's next try: `machine.connect`,
  // which hc has no command for, so the request goes in through `hc connect`.
  retry(name, cx) {
    if (this.retrying.has(name)) return;
    this.retrying.add(name);
    cx.notify();
    cx.spawn(async cx => {
      const ask = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "machine.connect", params: { machine: name } });
      try {
        await (window()?.platform === "windows"
          ? exec("powershell", ["-NoProfile", "-Command", `'${ask.replace(/'/g, "''")}' | hc connect`], { timeout: 120000 })
          : exec("sh", ["-c", 'printf "%s\\n" "$1" | hc connect', "sh", ask], { timeout: 120000 }));
      } catch {}
      this.retrying.delete(name);
      this.refreshMachines(cx);
    });
  }

  // A machine's name here (only this core's name for it, as Settings > Machines
  // renames): right-click its title, Rename (the machine-menu mod, which sends
  // "rename" with the name in shared "machine.rename"), type, Enter. Esc or a
  // click elsewhere leaves it as it was.
  startRename(name, cx) {
    const input = InputState.new({ value: name });
    // The range counts bytes.
    input.set_selected_range({ start: 0, end: encodeURIComponent(name).replace(/%[0-9A-F]{2}/g, "_").length });
    const state = this.renaming = { name, input, since: Date.now() };
    input.on("submit", (_e, cx) => this.rename(state, cx));
    input.on("blur", (_e, cx) => {
      if (this.renaming !== state) return;
      // The menu closing hands the keyboard back to the terminal: take it again.
      if (Date.now() - state.since < 600) return input.focus();
      this.renaming = null;
      cx.notify();
    });
    input.focus();
    cx.timer.after(200, () => { if (this.renaming === state) input.focus(); });
    cx.notify();
  }

  rename(state, cx) {
    const to = state.input.value().trim();
    this.renaming = null;
    cx.notify();
    if (!to || to === state.name) return;
    cx.spawn(async cx => {
      let r;
      try { r = await hc(["machine", "rename", state.name, to, "--json"]); } catch (e) { r = { code: 1, stderr: String(e.message ?? e) }; }
      if (r.code !== 0) {
        let why;
        try { why = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
        notify({ title: `Couldn't rename ${state.name}`, body: why || r.stderr || "", level: "error" });
        return;
      }
      // Its fold and its place in the list go with it.
      for (const set of [this.folded, this.lost]) if (set.delete(state.name)) set.add(to);
      localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
      this.refreshMachines(cx);
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "space-menu", kind: "popup", width: 200, height: 260, props: { space: w.id } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  // What the agent rows of this render share: the agents by space (a sub-agent
  // with a pane sits in its parent's tree, not on a row of its own), every
  // terminal, and each row's name: a tab someone named or the agent's own title,
  // never an automatic tab number unless two rows of a space would read the same.
  agentState() {
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    const now = Date.now();
    const nested = new Set(list.flatMap((a) => this.tree(all, a.address).map((k) => k.t.address)));
    list = list.filter((a) => !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const leads = leadPanes(panes());
    const tabs = new Map(spaces().flatMap((sp) => sp.tabs).map((tab) => [tab.id, tab]));
    const labels = new Map(list.map((a) => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map((a) => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) if (detail.get(a.address) == null && seen[`${a.space}\u0000`] > 1) detail.set(a.address, label(a));
    const bySpace = new Map();
    for (const a of list) bySpace.set(a.space, [...(bySpace.get(a.space) ?? []), a]);
    return {
      bySpace, all, now,
      shown: focused()?.agent,
      name: (a) => detail.get(a.address) ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a)),
    };
  }

  status(t, a) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(fs(10.5)).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  // Whether spaces fold by themselves (on unless switched off by the header's button).
  auto() {
    return shared("spaces.autofold") !== false;
  }

  // Whether a space shows its agents. By themselves: the one you're in (unless
  // folded by hand) and the ones unfolded by hand. Otherwise: all but the folded.
  spaceOpen(w) {
    if (!this.auto()) return !this.foldedSpaces.has(w.id);
    return (w.active && !this.foldedSpaces.has(w.id)) || this.pinned.has(w.id);
  }

  // The chevron: fold an unfolded space, unfold a folded one, and remember it.
  toggleSpace(w) {
    const open = this.spaceOpen(w);
    if (!this.auto() || w.active) open ? this.foldedSpaces.add(w.id) : this.foldedSpaces.delete(w.id);
    if (this.auto()) open ? this.pinned.delete(w.id) : (w.active || this.pinned.add(w.id));
    localStorage.setItem("spaces.folded", JSON.stringify([...this.foldedSpaces]));
    localStorage.setItem("spaces.pinned", JSON.stringify([...this.pinned]));
  }

  // An agent's state with its sub-agents': the most urgent of them.
  urgency(a, ag) {
    return [a.status, ...this.tree(ag.all, a.address).map((k) => kidStatus(k.t, this.listed))]
      .reduce((m, st) => ((RANK[st] ?? 0) > (RANK[m] ?? 0) ? st : m), null);
  }

  // What a folded row says of its agents: a mark per state that has any, the
  // most urgent first, with how many once there is more than one.
  summary(list, t, ag) {
    const counts = {};
    for (const a of list) {
      const st = this.urgency(a, ag);
      if (st) counts[st] = (counts[st] ?? 0) + 1;
    }
    const mark = (st) =>
      st === "working" ? svg("mods/workspace-chrome/spinner.svg").size(10).flex_none().text_color(t.working).spin(900)
      : st === "idle" ? div().size(6).flex_none().rounded(3).border(1.5).border_color(t.idle ?? t.dim)
      : div().size(6).flex_none().rounded(3).bg(t[st] ?? t.dim);
    return ["blocked", "working", "done", "idle"].filter((st) => counts[st]).map((st) =>
      h_flex().flex_none().gap(3).items_center().child(mark(st))
        .when(counts[st] > 1, (el) => el.child(div().text_size(fs(10.5)).text_color(st === "blocked" ? t.blocked : t.dim).child(String(counts[st])))));
  }

  // A space's agents, each followed by its sub-agents' tree. Folded: none, or,
  // when spaces fold by themselves, only the ones that need you.
  agentRows(w, t, ag) {
    const open = this.spaceOpen(w);
    if (!open && !this.auto()) return [];
    return (ag.bySpace.get(w.id) ?? []).filter((a) => open || this.urgency(a, ag) === "blocked").flatMap((a) => {
      const subs = this.tree(ag.all, a.address);
      const open = !this.foldedAgents.has(a.address);
      const pic = icon(a.program, 15, t.foreground);
      const when = a.since ?? 0; // when its state last changed, as Herdr has it
      const idle = a.status === "idle" && !a.focused;
      const top = subs.map((k) => kidStatus(k.t, this.listed)).reduce((m, st) => ((RANK[st] ?? 0) > (RANK[m] ?? 0) ? st : m), null);
      // The fold chevron; folded, the count too, colored by the most urgent sub-agent.
      const fold = div()
        .id(`fold-${a.address}`)
        .h(18).px(3).gap(3).flex().items_center().rounded(4)
        .text_size(fs(11))
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((el) => el.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.foldedAgents.add(a.address) : this.foldedAgents.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
      // One line, or two when it doesn't fit the width its name was last drawn in
      // (cells of the UI font: 0.6 of its size each).
      const size = fs(11.5);
      const wide = this.nameWidth.get(a.address);
      const name = wide ? twoLines(ag.name(a), Math.floor(wide / (size * 0.6))) : [ag.name(a)];
      const row = h_flex()
        .id(`ag-${a.address}`)
        // The name is cut where its second line ends: the whole of it on hover.
        .tooltip(ag.name(a))
        .pl(26)
        .pr(8)
        .min_h(22)
        .when(name.length > 1, (el) => el.py(3))
        .flex_none()
        .rounded(7)
        .items_center()
        .gap(8)
        .when(a.focused, (el) => el.bg(t.raised))
        .cursor_pointer()
        .hover((el) => el.bg(t.hover))
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .when(Boolean(pic), (el) => el.child(pic))
        .child(v_flex().id(`ag-name-${a.address}`).flex_1().min_w(0).text_size(size).line_height(`${Math.round(size * 1.35)}px`).text_color(idle ? t.muted : t.foreground)
          .on_size_change((box, cx) => {
            const px = Math.round(box.width / settings().zoom);
            if (this.nameWidth.get(a.address) === px) return;
            this.nameWidth.set(a.address, px);
            cx.notify();
          })
          .children(name.map((line, i) => (i < name.length - 1 ? div().whitespace_nowrap().overflow_hidden() : div().truncate()).child(line))))
        .when(subs.length > 0, (el) => el.child(fold))
        .when(Boolean(when), (el) => el.child(div().flex_none().text_size(fs(11)).text_color(t.dim).child(duration(ag.now - when))))
        .child(this.status(t, a));
      if (!open) return [row];
      return [row, ...subs.map((k) => {
        const kid = k.t;
        const kidPic = icon(kid.program, 13, t.foreground);
        const on = kid.address === ag.shown;
        return h_flex()
          .id(`sub-${kid.address}`)
          .pl(52)
          .pr(8)
          .rounded(7)
          .h(22)
          .flex_none()
          .items_center()
          .text_size(fs(12))
          .when(on, (el) => el.bg(t.raised))
          .hover((el) => el.bg(t.hover))
          .on_click(() => (this.listed.has(kid.address) ? run("pane.focus", { terminal: kid.address }) : run("terminal.peek", { terminal: kid.address })))
          .children(k.lines.map((l) => div().self_start().mt(-4).w(9).h(15).mr(4).flex_none()
            .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.input))
            .when(l === "└" || l === "├", (el) => el.border_b(1.5).rounded_bl(6))))
          .when(Boolean(kidPic), (el) => el.child(div().mr(7).child(kidPic)))
          .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(kid.name || kid.template || kid.program?.name || kid.address))
          .child(this.status(t, { status: kidStatus(kid, this.listed) }));
      })];
    });
  }

  // The machines top to bottom as drawn here, for agent-jump: Alt+[ ], Alt+1..9
  // and Ctrl+1..9 go down this list, not Herdr's (which has machines only by name,
  // an unreachable one among them). Set only on a change: setting re-renders every mod.
  publishMachines(names) {
    if (JSON.stringify(shared("sidebar.machines") ?? null) !== JSON.stringify(names)) setShared("sidebar.machines", names);
  }

  // The other way to list (shared "spaces.view", switched in the sidebar's header):
  // by activity, the machines' spaces in one list, the one whose agent changed state last on top.
  byActivity() {
    return shared("spaces.view") === "activity";
  }

  // The order as drawn, for the keys: agent.next / agent.prev go down the agents'
  // (setAgentOrder), and by activity agent-jump reads it from shared "sidebar.order"
  // (by machine it works the order out itself, from "sidebar.machines").
  publishOrder(rows, ag) {
    const order = rows.flatMap((r) => ag.bySpace.get(r.w.id) ?? []).map((a) => a.address);
    setAgentOrder(order);
    const drawn = this.byActivity() ? { spaces: rows.map((r) => r.w.id), agents: order } : null;
    if (JSON.stringify(shared("sidebar.order") ?? null) !== JSON.stringify(drawn)) setShared("sidebar.order", drawn);
  }

  // The rows, under a header per machine once one isn't this computer. Each
  // space's row is followed by its agents' (not on the rail).
  grouped(t, collapsed) {
    let rows = this.ordered();
    const ag = this.agentState();
    const activity = this.byActivity();
    if (activity) {
      // Latest change first, in a space and among the spaces; those without agents stay last, as they were.
      const at = (a) => a?.since ?? 0;
      for (const [id, list] of ag.bySpace) ag.bySpace.set(id, list.map((a, n) => ({ a, n })).sort((x, y) => at(y.a) - at(x.a) || x.n - y.n).map((x) => x.a));
      const last = (r) => at(ag.bySpace.get(r.w.id)?.[0]);
      rows = rows.map((r, n) => ({ r: { ...r, tree: null }, n })).sort((x, y) => last(y.r) - last(x.r) || x.n - y.n).map((x) => x.r);
    }
    // A fold made by hand in the space you were in ends when you leave it.
    if (this.auto()) {
      const stale = [...this.foldedSpaces].filter((id) => !rows.some((r) => r.w.id === id && r.w.active));
      if (stale.length) {
        stale.forEach((id) => this.foldedSpaces.delete(id));
        localStorage.setItem("spaces.folded", JSON.stringify([...this.foldedSpaces]));
      }
    }
    const draw = (r) => (collapsed ? [this.compact(r, t)] : [this.row(r, t, ag.bySpace.get(r.w.id) ?? [], ag), ...this.agentRows(r.w, t, ag)]);
    // A machine's (or everyone's) rows, and where the active space's row is among them.
    const drawAll = (list) => {
      let first = -1;
      const cells = [];
      for (const r of list) {
        if (r.w.active) first = cells.length;
        cells.push(...draw(r));
      }
      return { cells, first };
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(fs(12)).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    // Without machine headers nothing in the list starts a space: the sidebar's header has a + then.
    this.headed = remote.length > 0 && !activity;
    if (!remote.length) {
      this.publishMachines([null]);
      this.publishOrder(rows, ag);
      if (loading(null) && !rows.length) return [loadingRow(null)];
      const { cells, first } = drawAll(rows);
      this.activeAt = first;
      return cells;
    }
    // The machines that can't be reached go last, in red, under a title of their own.
    // One stays there while it is dialed again ("connecting"), until it connects:
    // it would jump up the list and back at every try.
    const machineOf = m => this.machines.find(k => k.name === m) ?? this.reconnecting[m]?.machine;
    for (const m of remote) {
      const state = machineOf(m)?.state;
      if (state === "unreachable") this.lost.add(m);
      else if (state !== "connecting") this.lost.delete(m);
    }
    const down = m => this.lost.has(m);
    const machineNames = [null, ...remote.filter(m => !down(m)), ...remote.filter(down)];
    this.publishMachines(machineNames);
    // By activity, a machine's spaces join the one list on top; it keeps its header, with its
    // spaces under it, only while something there is to do or to see (not connected, rebuilt, no space yet).
    const joined = m => activity && (!m || machineOf(m)?.state === "connected") && !this.rebuilt(machineOf(m)) && !this.reconnecting[m]
      && rows.some(r => (r.w.machine ?? null) === m);
    const top = drawAll(rows.filter(r => joined(r.w.machine ?? null)));
    this.activeAt = top.first;
    before = top.cells.length;
    this.publishOrder([...rows.filter(r => joined(r.w.machine ?? null)), ...machineNames.filter(m => !joined(m)).flatMap(m => rows.filter(r => (r.w.machine ?? null) === m))], ag);
    const firstDown = remote.find(down);
    const divider = collapsed
      ? railCell(div().w(RAIL_CELL).h(1).mt(8).mb(2).bg(t.border))
      : h_flex().h(24).flex_none().mt(8).px(8).items_center().border_t(1).border_color(t.border).text_size(fs(11)).text_color(t.dim).child("Unreachable");
    return [...top.cells, ...machineNames.filter(m => !joined(m)).flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = machineOf(m);
      const connected = !m || machine?.state === "connected";
      const lost = Boolean(m) && down(m);
      const dialing = lost && (machine?.state === "connecting" || this.retrying.has(m));
      const tone = lost ? t.ansi1 : t.accent;
      const dot = connected ? t.ansi2 : lost ? t.ansi1 : t.dim;
      const lead = m === firstDown ? [divider] : [];
      before += lead.length;
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none().text_color(tone);
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(dot);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(22).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(fs(11)).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_mouse_down("right", () => { if (m && !collapsed) openOverlay({ mod: "machine-menu", kind: "popup", width: 200, height: 260, props: { machine: m } }); })
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(this.renaming?.name === m && m
          ? div().id(`machine-rename-${m}`).flex_1().min_w(0)
            .on_click((_e, cx) => cx.stop_propagation())
            .on_key_down((e, cx) => { if (e.key === "escape") { this.renaming = null; cx.stop_propagation(); cx.notify(); } })
            .child(Input.new(this.renaming.input).h(20).px(5).rounded(4).border_1().border_color(t.accent).bg(t.background).text_size(fs(12)).text_color(t.foreground))
          : div().id(`machine-name-${m ?? "local"}`).flex_1().truncate().text_size(fs(13)).font_bold().text_color(tone).when(Boolean(m), d => d.tooltip("Right-click for its menu")).child(m ?? "This computer"))
          .when(!connected && !lost && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(dialing && !rebuilt, el => el.child(div().flex_none().child("connecting…")))
          .when(lost && !dialing && !rebuilt, el => el.child(div().id(`machine-retry-${m}`).flex_none().text_color(t.muted)
            .hover(s => s.text_color(t.foreground)).tooltip("Try to reach it again now")
            .on_click((_e, cx) => { cx.stop_propagation(); this.retry(m, cx); })
            .child("Retry")))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(folded, el => el.children(this.summary(mine.flatMap((r) => ag.bySpace.get(r.w.id) ?? []), t, ag)))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(dot))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(fs(12)).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [...lead, head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(fs(11)).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(fs(11)).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(fs(11)).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const { cells, first } = drawAll(mine);
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? cells : [loading(m) ? loadingRow(m) : cell(empty)])];
      if (!folded && first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return [...lead, ...items];
    })];
  }

  // Only what's unusual, on a line of its own under the name: "herdr \u00b7 spike \u21912 \u21931".
  // The repo or branch goes when the name already says it (a worktree is named after
  // its branch), and master/main go: nearly every space is on one. Null when that
  // leaves nothing to say: the row stays one line.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const same = (a) => a.toLowerCase() === name.toLowerCase();
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    if (!where && !(g.ahead > 0) && !(g.behind > 0)) return null;
    const size = fs(11);
    return h_flex()
      .gap(5)
      .items_center()
      .text_size(size)
      .line_height(`${Math.round(size * 1.35)}px`)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  // `mine`: the space's agents; with any, a chevron at the end folds them, and
  // folded it sums them up.
  row({ w, i, g, tree }, t, mine = [], ag = null) {
    const on = w.active;
    const n = mine.length;
    const foldedHere = !this.spaceOpen(w);
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const git = g ? this.gitTail(g, tree, w.name, t) : null;
    // Its tile: the name's first letter, or the icon picked in its menu (space-menu).
    const icon = (shared("space.icons") ?? {})[w.id];
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .min_h(rowHeight({ tree }))
      .when(Boolean(git), (el) => el.py(3))
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(picked(t)))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        // By activity the order isn't the person's to drag.
        const over = source && (this.byActivity() ? source.id === w.id : (source.machine ?? null) === (w.machine ?? null)) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        // A press that began on the chevron folds the agents instead of showing the space.
        const fold = this.foldPress === w.id && from === w.id;
        this.pressed = null;
        this.over = null;
        this.foldPress = null;
        if (fold) {
          this.toggleSpace(w);
        } else if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree, el => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(icon ? svg(icon).size(12).text_color("#ffffff") : ([...w.name][0]?.toUpperCase() ?? "?"))))
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().line_height(`${Math.round(fs(12) * 1.35)}px`).text_color(t.foreground).child(w.name))
            .when(Boolean(git), el => el.child(git)))
          // No machine header says where it is then.
          .when(this.byActivity() && Boolean(w.machine), el => el.child(div().flex_none().max_w(80).truncate().text_size(fs(10.5)).text_color(t.dim).child(w.machine)))
          .when(n > 0, el => el.child(h_flex().id(`space-fold-${w.id}`).flex_none().h(18).px(3).gap(3).items_center().rounded(4)
            .text_size(fs(11)).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", () => { this.foldPress = w.id; })
            .when(foldedHere, el => el.gap(5).children(ag ? this.summary(mine, t, ag) : []))
            .child(svg(`mods/workspace-chrome/chevron-${foldedHere ? "right" : "down"}.svg`).size(11).flex_none()))),
      );
  }

  compact({ w, i }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(picked(t)))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    const list = this.grouped(t, collapsed);
    // Bring the active space into view when it, or its place in the list, changes; a row already in view stays put.
    const active = sp.find(p => p.active)?.id;
    if (active !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    const titleButton = (id) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground));
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(fs(12))
      // No title row: the fold switch and, without machine headers, the + are in the sidebar's header
      // (sidebar-header). On the rail without headers nothing else starts a space, so a + stays here.
      .when(collapsed && !this.headed, el => el.child(h_flex().h(31).flex_none().items_center().justify_center().text_color(t.dim)
        .child(titleButton("space-new").on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14)))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pt(collapsed ? 0 : 4).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        // A block above (another mod's) growing, or the window resizing, shrinks this list and can push the active space out.
        .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .children(list));
  }
}
