// Goes to the Nth agent, counted the way the sidebar lists them:
// keys.json binds ctrl-1..9 to "agent-jump.1".."agent-jump.9". And to the next
// agent waiting for you (alt-a, "agent-jump.next"): those that need you, then
// those that finished, each in that same order; the Dock icon's badge counts them.
// Spaces go the sidebar's way too: alt-[ alt-] to "agent-jump.space-prev"/"space-next"
// (around), alt-1..9 to "agent-jump.space-1".."space-9". Herdr's own space.next and
// space.select:N follow its order instead, where an unreachable machine sits
// among the others by name.
//
// A key can only name a command, and a mod hears its commands only while it
// is shown, so this lives as a kept, frameless window that draws nothing
// (open it once per layout: `herdr-app do mod.open --name agent-jump`; it
// comes back on every start).
//
// The order copies this layout's sidebar (spaces-agents), top to bottom: the
// machines as it publishes them in shared "sidebar.machines" (this computer, the
// others by name, the unreachable ones last), by name before it has; within a
// machine the spaces as spaces() has them; within a space the agents as agents()
// has them. A sub-agent with a pane sits under its parent there, not on a row of
// its own, so it has no number. Folded spaces and machines still count: the
// sidebar keeps its folds to itself. Listing by activity, the sidebar publishes
// its spaces and agents as drawn in shared "sidebar.order": that order is used then.
// alt-\ ("agent-jump.view") switches the sidebar between the two, as its clock button does.

import { View, div } from "gpui-kit";
import { agents, terminals, spaces, run, nextCommand, checking, notify, setBadge, shared, setShared } from "herdr";

// As listed in `drawn`; what it doesn't have stays after, in its own order.
function drawnOrder(list, drawn, key) {
  const at = (x) => { const i = drawn.indexOf(key(x)); return i < 0 ? drawn.length : i; };
  return list.map((x, n) => ({ x, n })).sort((a, b) => at(a.x) - at(b.x) || a.n - b.n).map((e) => e.x);
}

function orderedSpaces() {
  const sp = spaces();
  const drawn = shared("sidebar.order")?.spaces;
  if (Array.isArray(drawn)) return drawnOrder(sp, drawn, (s) => s.id);
  const names = [...new Set(sp.map((s) => s.machine ?? null))];
  const published = shared("sidebar.machines");
  const listed = (Array.isArray(published) ? published : []).filter((m) => names.includes(m));
  const rest = names.filter((m) => !listed.includes(m));
  const machines = [...listed, ...rest.filter((m) => m === null), ...rest.filter(Boolean).sort()];
  return machines.flatMap((m) => sp.filter((s) => (s.machine ?? null) === m));
}

function ordered() {
  const byAddress = new Map(terminals().map((t) => [t.address, t]));
  const list = agents();
  const listed = new Set(list.map((a) => a.address));
  // Under a listed agent through live terminals only, as the sidebar's tree is built.
  const nested = (a) => {
    for (let t = byAddress.get(a.address), n = 0; t?.state === "live" && t.parent && n < 50; t = byAddress.get(t.parent), n++) {
      if (listed.has(t.parent)) return true;
    }
    return false;
  };
  const rows = list.filter((a) => !nested(a));
  const bySpace = orderedSpaces().flatMap((s) => rows.filter((a) => a.space === s.id));
  const drawn = shared("sidebar.order")?.agents;
  return Array.isArray(drawn) ? drawnOrder(bySpace, drawn, (a) => a.address) : bySpace;
}

// The agents waiting for you: those that need you before those that finished.
function waiting() {
  const list = ordered();
  return [...list.filter((a) => a.status === "blocked"), ...list.filter((a) => a.status === "done")];
}

export default class AgentJump extends View {
  init(_props, cx) {
    if (checking()) return;
    // On a timer, not in render: nothing is drawn while the window is behind
    // another app's, which is when the badge is looked at.
    const count = () => {
      const badge = String(waiting().length || "");
      if (badge !== this.badge) setBadge((this.badge = badge));
    };
    count();
    cx.timer.every(2000, count);
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "next") {
          // From the one you're on to the one after it, around.
          const list = waiting();
          const agent = list[(list.findIndex((a) => a.focused) + 1) % list.length];
          if (agent) run("agent.focus", { terminal: agent.address });
          else notify({ title: "No agent is waiting" });
          continue;
        }
        if (command === "view") {
          setShared("spaces.view", shared("spaces.view") === "activity" ? "machines" : "activity");
          continue;
        }
        if (command === "space-next" || command === "space-prev") {
          // From the shown space to the one below (or above) it, around.
          const list = orderedSpaces();
          const at = list.findIndex((s) => s.active);
          const step = command === "space-next" ? 1 : -1;
          const space = at < 0 ? list[step > 0 ? 0 : list.length - 1] : list[(at + step + list.length) % list.length];
          if (space) run("space.select", { id: space.id });
          continue;
        }
        if (command.startsWith("space-")) {
          const space = orderedSpaces()[Number(command.slice("space-".length)) - 1];
          if (space) run("space.select", { id: space.id });
          continue;
        }
        const agent = ordered()[Number(command) - 1];
        if (agent) run("agent.focus", { terminal: agent.address });
      }
    });
  }

  render() {
    return div();
  }
}
