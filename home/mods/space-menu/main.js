// The menu a space's row opens in the sidebar (spaces-agents, right-click):
// props { space }. Herdr's own space items (as its menu mod has them), and
// "Change icon": a space's tile shows its name's first letter, or one of the
// icons picked here (shared "space.icons": space id -> icon path; the first
// choice, the letter, takes it out again).
// ↑/↓ move (←/→ too among the icons), Enter runs, Esc closes.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, spaces, panes, exec, shared, setShared } from "herdr";

// The icons to pick from, all shipped with Herdr or this setup's mods: glyphs
// (by the folder they live in), then tools' marks.
const GLYPHS = {
  "mods/workspace-chrome": ["terminal", "server", "monitor", "folder", "file-text", "layers", "settings", "archive", "clock", "search", "pin", "git-branch", "git-compare"],
  "frame/settings": ["bell", "keyboard", "palette", "shield"],
  "frame/welcome": ["bot", "messages"],
  "mods/status-bar": ["cpu", "disk", "memory", "net"],
};
const BRANDS = [
  "docker", "kubectl", "helm", "terraform", "ansible", "nginx", "gcloud", "gh", "git", "mysql", "psql", "mongosh",
  "redis-cli", "sqlite3", "python", "node", "php", "go", "java", "ruby", "swift", "kotlin", "cargo", "dotnet",
];
// null: the default, the name's first letter.
const ICONS = [null, ...Object.entries(GLYPHS).flatMap(([dir, names]) => names.map((n) => `${dir}/${n}.svg`)), ...BRANDS.map((n) => `icons/${n}.svg`)];
const COLS = 8;

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

const worktree = (space, action) => () =>
  openOverlay({ mod: "worktree", kind: "dialog", ...(action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: { space, action } });

// [label, icon, what it does ("icons": the icons to pick from), the command its key hint is for].
function items(id, git) {
  return [
    ["Rename", "square-pen", () => run("space.rename", { id }), "space.rename"],
    ...(git ? [["New worktree", "git-branch", worktree(id, "new")], ["Open worktree", "git-branch", worktree(id, "open")]] : []),
    ...(git === "linked" ? [["Remove worktree", "git-branch", worktree(id, "remove")]] : []),
    ["Change icon", "square", "icons"],
    ["Close", "x", () => run("space.close", { id }), "space.close"],
  ];
}

export default class SpaceMenu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.picking = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const space = spaces().find((s) => s.id === props()?.space);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
  }

  choose(i, cx) {
    const it = items(props().space, this.git)[i];
    if (!it) return;
    if (it[2] === "icons") {
      this.picking = true;
      this.at = Math.max(0, ICONS.indexOf((shared("space.icons") ?? {})[props().space] ?? null));
      return cx.notify();
    }
    closeOverlay(props().overlay);
    it[2]();
  }

  pick(i) {
    const id = props().space;
    closeOverlay(props().overlay);
    // Only the spaces there are: a closed one's icon goes with it.
    const live = new Set(spaces().map((s) => s.id));
    const all = Object.fromEntries(Object.entries(shared("space.icons") ?? {}).filter(([k]) => live.has(k) && k !== id));
    if (ICONS[i]) all[id] = ICONS[i];
    setShared("space.icons", all);
  }

  render() {
    const t = theme();
    // No props while `herdr-app check` loads it.
    const id = props()?.space;
    const list = items(id, this.git);
    const n = this.picking ? ICONS.length : list.length;
    const root = v_flex()
      .id("space-menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        const step = { down: this.picking ? COLS : 1, up: this.picking ? -COLS : -1, right: this.picking ? 1 : 0, left: this.picking ? -1 : 0 }[e.key];
        if (step) this.at = this.picking ? Math.max(0, Math.min(n - 1, this.at + step)) : (this.at + step + n) % n;
        else if (e.key === "enter") this.picking ? this.pick(this.at) : this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      });
    if (this.picking) {
      const now = (shared("space.icons") ?? {})[id] ?? null;
      const name = spaces().find((s) => s.id === id)?.name ?? "";
      const tile = (icon, i) =>
        h_flex()
          .id(`si-${i}`)
          .size(22)
          .flex_none()
          .rounded(5)
          .items_center()
          .justify_center()
          .border_1()
          .border_color(i === this.at ? t.accent : t.popover)
          .when(icon === now, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.pick(i))
          .child(icon ? svg(icon).size(14).text_color(t.foreground) : div().text_size(11.5).font_bold().text_color(t.foreground).child([...name][0]?.toUpperCase() ?? "?"));
      const rows = [];
      for (let i = 0; i < ICONS.length; i += COLS) rows.push(h_flex().gap(2).children(ICONS.slice(i, i + COLS).map((icon, j) => tile(icon, i + j))));
      return root.gap(2).child(div().px(3).pt(2).pb(3).text_size(11).text_color(t.dim).child("Icon")).children(rows);
    }
    // The key bound to a command, for the hint on the right.
    const shortcut = (name) => (name && keys().find((b) => b.section === "global" && b.action === name)?.keys) || "";
    return root.children(
      list.map((it, i) =>
        v_flex()
          .when(it[0] === "Close", (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
          .child(
            h_flex()
              .id(`sm-${i}`)
              .h(31)
              .px(8)
              .gap(9)
              .rounded(7)
              .items_center()
              .justify_between()
              .text_color(t.foreground)
              .when(i === this.at, (el) => el.bg(t.selected))
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.choose(i, cx))
              .child(svg(`mods/workspace-chrome/${it[1]}.svg`).size(14).flex_none().text_color(t.muted))
              .child(div().flex_1().child(it[0]))
              .child(div().text_size(11).text_color(t.dim).child(shortcut(it[3]))),
          ),
      ),
    );
  }
}
