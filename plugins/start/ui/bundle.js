(() => {
  const IDLE = ["WAITING_FOR_INPUT", "IDLE", "COMPLETED", "FAILED", "CANCELLED"];
  const isPlan = (step) => (step.events?.on_enter ?? []).some((e) => e.type === "enable_plan_mode");

  // What a card needs right now: question, decide, plan, stopped, working, or null (not started, done).
  function classify(task, steps, now = Date.now()) {
    const at = steps.findIndex((s) => s.id === task.workflow_step_id);
    const step = steps[at];
    if (!step || at === steps.length - 1 || ["COMPLETED", "CANCELLED"].includes(task.state)) return null;
    if (task.task_pending_action || task.primary_session_pending_action) return "question";
    const session = task.primary_session_state;
    if (task.status_summary?.has_running_session || (session && !IDLE.includes(session))) return "working";
    if (step.stage_type === "approval") return "decide";
    if (!session || !["work", "review"].includes(step.stage_type)) return null;
    if (isPlan(step) && session !== "FAILED") return "plan";
    // Between two steps nothing runs for a moment. That is not a stop.
    return now - Date.parse(task.updated_at) < 60000 ? "working" : "stopped";
  }

  // Where "approve" and "ask for changes" move a card.
  function targets(task, steps) {
    const at = steps.findIndex((s) => s.id === task.workflow_step_id);
    return { next: steps[at + 1], back: steps.slice(0, Math.max(at, 0)).findLast((s) => s.stage_type === "work" && !isPlan(s)) };
  }

  if (typeof module !== "undefined") {
    module.exports = { classify, targets };
    return;
  }

  async function api(path, body) {
    const res = await fetch(path, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || data.message || `kandev answered ${res.status}`);
    return data;
  }

  // Messages and plans exist only on kandev's WebSocket, not over HTTP.
  function socket(action, payload) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      const end = (fn, value) => { clearTimeout(timer); ws.close(); fn(value); };
      const timer = setTimeout(() => end(reject, new Error("kandev did not answer. Look in the chat before sending it again.")), 15000);
      ws.onopen = () => ws.send(JSON.stringify({ id: "1", type: "request", action, payload }));
      ws.onerror = () => end(reject, new Error("No connection to kandev"));
      ws.onmessage = (event) => {
        for (const line of String(event.data).split("\n").filter(Boolean)) {
          const m = JSON.parse(line);
          if (m.id !== "1") continue;
          if (m.type === "error") end(reject, new Error(m.payload?.message || "kandev refused this"));
          else end(resolve, m.payload);
        }
      };
    });
  }

  // crypto.randomUUID is missing on plain http.
  const uuid = () => "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
  const say = (task_id, session_id, content) => socket("message.add", { task_id, session_id, client_message_id: uuid(), content });

  window.registerKandevPlugin("joly0-start", {
    initialize(registry, host) {
      const { createElement: h, useState, useEffect, useCallback } = host.React;
      const enc = encodeURIComponent;
      const chat = (id) => `/t/${enc(id)}`;

      function useWorkspace() {
        const [id, setId] = useState(host.context.getActiveWorkspaceId());
        useEffect(() => host.context.subscribeActiveWorkspace(() => setId(host.context.getActiveWorkspaceId())), []);
        return id;
      }

      async function loadTasks(workspace) {
        const all = [];
        for (let page = 1; ; page++) {
          const { tasks, total } = await api(`/api/v1/workspaces/${enc(workspace)}/tasks?page=${page}&page_size=100`);
          all.push(...(tasks ?? []));
          if (!tasks?.length || all.length >= total) return all;
        }
      }

      async function loadSteps(workspace) {
        const { workflows } = await api(`/api/v1/workspaces/${enc(workspace)}/workflows`);
        const all = await Promise.all(workflows.map((w) => api(`/api/v1/workflows/${enc(w.id)}/workflow/steps`)));
        return Object.fromEntries(workflows.map((w, i) => [w.id, (all[i].steps ?? []).sort((a, b) => a.position - b.position)]));
      }

      // Bold, code and lists are all these summaries use.
      function inline(text) {
        return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, i) =>
          part.startsWith("**") && part.length > 4 ? h("strong", { key: i }, part.slice(2, -2))
          : part.startsWith("`") && part.length > 2 ? h("code", { key: i }, part.slice(1, -1)) : part);
      }
      const Text = ({ text }) => h("div", { className: "js-text" }, text.split("\n").map((line, i) => {
        const item = line.match(/^\s*(?:[-*]|\d+\.)\s+(.*)/);
        const head = line.match(/^#+\s+(.*)/);
        return h(item ? "li" : "p", { key: i }, head ? h("strong", null, head[1]) : inline(item ? item[1] : line));
      }));
      const Problem = ({ error }) => error ? h("p", { className: "js-error", role: "alert" }, error) : null;
      const Button = ({ main, ...props }) => h("button", { type: "button", className: main ? "js-btn js-main" : "js-btn", ...props });

      // Presses kandev's own preview button, which starts the dev script and opens the browser panel.
      async function tryIt(task) {
        const list = await api(`/api/v1/task-sessions/${enc(task.primary_session_id)}/processes`).catch(() => []);
        const running = (list ?? []).some((p) => p.kind === "dev" && ["starting", "running"].includes(p.status));
        host.navigate(chat(task.id));
        if (running) return;
        const until = Date.now() + 10000;
        const timer = setInterval(() => {
          const button = document.querySelector('[data-testid="dev-server-preview-toggle"]:not(:disabled)');
          if (button && location.pathname === chat(task.id)) button.click();
          if (button || Date.now() > until) clearInterval(timer);
        }, 300);
      }

      const TEXT = {
        decide: ["Finished and reviewed. Nothing is published yet.", "Look at it"],
        plan: ["The plan is ready. Building starts after your OK.", "Read the plan"],
        question: ["The agent has a question for you.", "Answer"],
        stopped: ["Stopped before it was finished. The chat says why.", "Open chat"],
      };

      function Start() {
        const workspace = useWorkspace();
        const [data, setData] = useState(null);
        const [error, setError] = useState("");
        const [text, setText] = useState("");
        const [project, setProject] = useState("");
        const [sending, setSending] = useState(false);

        useEffect(() => {
          if (!workspace) return;
          let live = true, fixed;
          setData(null);
          const load = async () => {
            if (document.hidden) return;
            try {
              const base = `/api/v1/workspaces/${enc(workspace)}`;
              fixed ??= await Promise.all([loadSteps(workspace), api(`${base}/repositories`), api(`${base}/coordinators`).catch(() => ({}))]);
              const tasks = await loadTasks(workspace);
              if (!live) return;
              setData({ tasks, steps: fixed[0], repos: fixed[1].repositories ?? [], coordinator: fixed[2].coordinators?.[0] });
              setError("");
            } catch (e) { if (live) setError(`Could not load your tasks: ${e.message}`); }
          };
          load();
          const timer = setInterval(load, 5000);
          document.addEventListener("visibilitychange", load);
          return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", load); };
        }, [workspace]);

        const boss = data?.coordinator;
        async function send() {
          if (!text.trim() || !boss || sending) return;
          setSending(true);
          setError("");
          try {
            const c = await api(`/api/v1/workspaces/${enc(workspace)}/coordinators/${enc(boss.id)}/conversation`, {});
            await say(c.task_id, c.session_id, project ? `Project: ${project}\n\n${text.trim()}` : text.trim());
            host.navigate(chat(c.task_id));
          } catch (e) { setError(`Not sent: ${e.message}`); setSending(false); }
        }

        const repo = (t) => data.repos.find((r) => r.id === t.repositories?.[0]?.repository_id)?.name;
        const cards = (data?.tasks ?? []).map((t) => {
          const steps = data.steps[t.workflow_id] ?? [];
          return { t, kind: classify(t, steps), step: steps.find((s) => s.id === t.workflow_step_id) };
        }).filter((c) => c.kind);
        const row = ({ t, kind, step }) => {
          const light = kind === "decide" && targets(t, data.steps[t.workflow_id]).next?.stage_type !== "work";
          const [info, label] = light ? ["Finished. Have a look and close it.", "Look at it"] : TEXT[kind] ?? [`${step.name}${t.primary_agent_name ? `, ${t.primary_agent_name}` : ""}`, "Watch"];
          const page = kind === "decide" || kind === "plan" ? `/start/task?id=${enc(t.id)}` : chat(t.id);
          return h("li", { key: t.id, className: "js-card js-row" },
            h("div", null, h("small", null, repo(t)), h("span", { className: "js-title" }, t.title), h("small", null, info)),
            h(Button, { main: kind !== "working", onClick: () => host.navigate(page), "aria-label": `${label}: ${t.title}` }, label));
        };
        const waiting = cards.filter((c) => c.kind !== "working"), working = cards.filter((c) => c.kind === "working");

        return h("main", { className: "js-page" },
          h("h1", null, "What should we work on?"),
          h("form", { className: "js-card js-ask", onSubmit: (e) => { e.preventDefault(); send(); } },
            h("textarea", {
              rows: 3, value: text, "aria-label": "Task or question", placeholder: "Describe a task or ask a question...",
              onChange: (e) => setText(e.target.value),
              onKeyDown: (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send(); },
            }),
            h("div", { className: "js-line" },
              h("select", { value: project, "aria-label": "Project", onChange: (e) => setProject(e.target.value) },
                h("option", { value: "" }, "Project: choose for me"),
                (data?.repos ?? []).map((r) => h("option", { key: r.id, value: r.name }, r.name))),
              h("small", null, boss ? `${boss.name} decides who does it` : data ? "Create a coordinator in the settings first" : ""),
              h(Button, { main: true, type: "submit", onClick: undefined, disabled: !text.trim() || !boss || sending }, sending ? "Sending..." : "Send"))),
          h(Problem, { error }),
          data && h("section", null, h("h2", null, "Waiting for you"),
            waiting.length ? h("ul", null, waiting.map(row)) : h("p", { className: "js-quiet" }, "Nothing. You are up to date.")),
          working.length > 0 && h("section", null, h("h2", null, "Working now"), h("ul", null, working.map(row))));
      }

      function Decision() {
        const workspace = useWorkspace();
        const id = new URLSearchParams(location.search).get("id");
        const [data, setData] = useState(null);
        const [error, setError] = useState("");
        const [text, setText] = useState("");
        const [busy, setBusy] = useState(false);
        const getTask = useCallback(async () => {
          // The list has the live status, the single task does not.
          const task = (await loadTasks(workspace)).find((t) => t.id === id);
          if (!task) throw new Error("This task is not in the current workspace or is archived.");
          return task;
        }, [workspace, id]);

        useEffect(() => {
          if (!workspace || !id) return;
          let live = true;
          (async () => {
            const [task, all, { sessions }, { repositories }] = await Promise.all([getTask(), loadSteps(workspace),
              api(`/api/v1/tasks/${enc(id)}/sessions`), api(`/api/v1/workspaces/${enc(workspace)}/repositories`)]);
            const steps = all[task.workflow_id], kind = classify(task, steps);
            const said = await Promise.all((sessions ?? []).map(async (s) => {
              const { messages } = await api(`/api/v1/task-sessions/${enc(s.id)}/messages?limit=100&sort=desc`);
              return { primary: s.is_primary, profile: s.agent_profile_id, at: s.started_at, text: messages.find((m) => m.author_type === "agent" && m.type === "message" && m.content)?.content };
            }));
            const plan = kind === "plan" ? await socket("task.plan.get", { task_id: id }).catch(() => null) : null;
            if (live) setData({ task, steps, kind, said, plan: plan?.content, repo: repositories?.find((r) => r.id === task.repositories?.[0]?.repository_id) });
          })().catch((e) => live && setError(e.message));
          return () => { live = false; };
        }, [workspace, id, getTask]);

        if (!data) return h("main", { className: "js-page" }, error ? h(Problem, { error }) : h("p", { className: "js-quiet" }, "Loading..."));
        const { task, steps, kind, said, plan, repo } = data;
        const at = steps.findIndex((s) => s.id === task.workflow_step_id);
        const { next, back } = targets(task, steps);
        const publishes = kind === "decide" && next?.stage_type === "work";
        const git = task.status_summary?.git;
        const result = plan || said.find((s) => s.primary)?.text;
        const built = said.filter((s) => !s.primary && s.text && s.profile === back?.agent_profile_id).sort((a, b) => b.at.localeCompare(a.at))[0];

        async function act(run) {
          setBusy(true);
          setError("");
          try {
            // The page may be old: never approve something that has moved on.
            const now = await getTask();
            if (now.workflow_step_id !== task.workflow_step_id || classify(now, steps) !== kind) throw new Error("This task has changed since you opened the page. Reload it first.");
            await run();
            host.navigate("/start");
          } catch (e) { setError(`Nothing was done: ${e.message}`); setBusy(false); }
        }
        const move = (step, instructions) => api(`/api/v1/tasks/${enc(id)}/move`, {
          workflow_id: task.workflow_id, workflow_step_id: step.id, ...(instructions && { entry_options: { instructions } }) });
        const change = () => act(() => kind === "decide" && back
          ? move(back, `This task is already built on this branch. The user looked at the result and wants this changed, keep the rest:\n${text.trim()}`)
          : say(id, task.primary_session_id, text.trim()));

        return h("main", { className: "js-page js-left" },
          h("p", { className: "js-quiet" }, repo?.name),
          h("h1", null, task.title),
          h("ol", { className: "js-steps" }, steps.filter((s, i) => i > 0 || at === 0).map((s) => {
            const i = steps.indexOf(s);
            return h("li", { key: s.id, "aria-current": i === at ? "step" : undefined }, i < at ? `✓ ${s.name}` : s.name);
          })),
          h("section", { className: "js-card" },
            h("h2", null, "You asked"), h(Text, { text: task.description || task.title }),
            h("h2", null, kind === "plan" ? "The plan" : "The result"),
            h(Text, { text: result || "The agent left no summary. Open the chat to see its work." }),
            git && (git.additions || git.deletions) ? h("p", { className: "js-quiet" }, `${git.additions ?? 0} lines added, ${git.deletions ?? 0} removed`) : null,
            built && h("details", null, h("summary", null, "What the builder wrote"), h(Text, { text: built.text }))),
          !["decide", "plan"].includes(kind)
            ? h("section", { className: "js-card js-call" }, h("h3", null, "Nothing to decide right now"),
                h("div", { className: "js-line" }, h(Button, { main: true, onClick: () => host.navigate(chat(id)) }, "Open chat")))
            : h("section", { className: "js-card js-call" },
                h("h3", null, kind === "plan" ? "Should it be built like this?" : "Is this what you wanted?"),
                h("p", null, kind === "plan" ? "No files were changed yet. If you approve, building starts."
                  : publishes ? "Nothing is published yet. If you approve, the change goes into the main branch and is pushed."
                  : "If you are happy, the task is closed."),
                h("div", { className: "js-line" },
                  next && h(Button, { main: true, disabled: busy, onClick: () => act(() => move(next)) },
                    kind === "plan" ? "Approve: start building" : publishes ? "Approve: commit and push" : "Close the task"),
                  publishes && repo?.dev_script && h(Button, { onClick: () => tryIt(task) }, "Try it"),
                  h(Button, { onClick: () => host.navigate(chat(id)) }, publishes ? "Changes and chat" : "Open chat")),
                h("textarea", { rows: 2, value: text, "aria-label": "What should be different", placeholder: "Not right yet? Write what should be different...", onChange: (e) => setText(e.target.value) }),
                h("div", { className: "js-line" }, h(Button, { disabled: busy || !text.trim(), onClick: change }, "Ask for changes"))),
          h(Problem, { error }));
      }

      registry.registerRoute("/start", Start, { topbar: { title: "Start" } });
      registry.registerRoute("/start/task", Decision, { topbar: { title: "Your decision", backHref: "/start", backLabel: "Start" } });
      registry.registerNavItem({ id: "start", label: "Start", path: "/start", icon: "rocket" });

      // kandev cannot open a plugin page first. Only a fresh visit goes to Start,
      // so the board stays reachable at "/" and survives a reload.
      if (location.pathname === "/" && !location.search && performance.getEntriesByType("navigation")[0]?.type === "navigate") host.navigate("/start", { replace: true });
    },
  });
})();
