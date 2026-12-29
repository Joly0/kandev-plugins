const test = require("node:test"), assert = require("node:assert");
const { classify, targets, label } = require("../plugins/start/ui/bundle.js");
const steps = [
  { id: "b", stage_type: "custom" },
  { id: "p", stage_type: "work", events: { on_enter: [{ type: "enable_plan_mode" }] } },
  { id: "w", stage_type: "work", events: {} },
  { id: "r", stage_type: "review" },
  { id: "ok", stage_type: "approval" },
  { id: "push", stage_type: "work" },
  { id: "d", stage_type: "custom" },
];
const at = (step, session = "WAITING_FOR_INPUT", more = {}) => ({ workflow_step_id: step, primary_session_state: session, state: "REVIEW", updated_at: "2026-01-01T00:00:00Z", ...more });

test("a card is sorted by what it needs", () => {
  assert.equal(classify(at("ok"), steps), "decide");
  assert.equal(classify(at("p"), steps), "plan");
  assert.equal(classify(at("p", "FAILED"), steps), "stopped");
  assert.equal(classify(at("push"), steps), "stopped");
  assert.equal(classify(at("w", "RUNNING"), steps), "working");
  assert.equal(classify(at("r", "WAITING_FOR_INPUT", { status_summary: { has_running_session: true } }), steps), "working");
  assert.equal(classify(at("w"), steps, Date.parse("2026-01-01T00:00:20Z")), "working");
  assert.equal(classify(at("w", "RUNNING", { task_pending_action: "clarification" }), steps), "question");
  for (const quiet of [at("b", null), at("d"), at("gone")]) assert.equal(classify(quiet, steps), null);
});

test("approve goes one step on, changes go back to building and not to the plan", () => {
  const t = targets(at("ok"), steps);
  assert.equal(t.next.id, "push");
  assert.equal(t.back.id, "w");
  assert.equal(targets(at("p"), steps).next.id, "w");
});

test("the sidebar says in words where a card is", () => {
  assert.equal(label(at("ok"), steps)[0], "Needs you");
  assert.equal(label(at("w", "RUNNING"), steps.map((s) => ({ ...s, name: s.id })))[0], "w");
  assert.equal(label(at("d"), steps)[0], "Done");
  assert.equal(label(at("b", null), steps)[0], "Not started");
  assert.equal(label(at("gone"), [])[0], "Not started");
});

test("the plugin starts in a browser and registers its pages", () => {
  const code = require("node:fs").readFileSync(require.resolve("../plugins/start/ui/bundle.js"), "utf8");
  const pages = [];
  const registry = { registerRoute: (p) => pages.push(p), registerNavItem() {}, registerComponent() {} };
  const window = { registerKandevPlugin: (id, plugin) => plugin.initialize(registry, { React: {} }) };
  new Function("window", "module", "performance", code)(window, undefined, { getEntriesByType: () => [], now: () => 0 });
  assert.deepEqual(pages, ["/start", "/start/task", "/start/coordinator", "/start/more"]);
});
