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

  // One or two words for a row in the sidebar, and the colour they get.
  function label(task, steps) {
    const kind = classify(task, steps), step = steps.find((s) => s.id === task.workflow_step_id);
    if (kind === "working") return [step.name, "info"];
    if (kind) return ["Needs you", "warning"];
    return task.state === "COMPLETED" || (step && step === steps.at(-1)) ? ["Done", "success"] : ["Not started", "muted-foreground"];
  }

  // The column a card has on a project's board, whatever its workflow is.
  const COLUMNS = ["Not started", "Working", "In review", "Needs you", "Done"];
  function column(task, steps) {
    const word = label(task, steps)[0];
    if (COLUMNS.includes(word)) return word;
    return steps.find((s) => s.id === task.workflow_step_id).stage_type === "review" ? "In review" : "Working";
  }

  // A project's own coordinator has the project's name. The first other one is for everything.
  // shortcut: renaming it in kandev cuts the link, until kandev can tie a coordinator to a repository.
  const bossOf = (bosses, repo) => bosses.find((b) => b.name === repo.name);
  const mainBoss = (bosses, repos) => bosses.find((b) => !repos.some((r) => r.name === b.name));

  if (typeof module !== "undefined") {
    module.exports = { classify, targets, label, column, bossOf, mainBoss };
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
      const HIDE_PANELS = '[data-testid="task-right-panels-toggle"][aria-expanded="true"]';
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

      // One poll feeds the start page and every sidebar row.
      let feed = { data: null, error: "" }, fixed = null, timer;
      const readers = new Set();
      async function refresh() {
        const { workspace } = feed;
        if (document.hidden || !workspace) return;
        const base = `/api/v1/workspaces/${enc(workspace)}`;
        let next;
        try {
          if (!fixed || Date.now() - fixed.at > 60000) {
            const [steps, repos, bosses] = await Promise.all([loadSteps(workspace), api(`${base}/repositories`), api(`${base}/coordinators`).catch(() => ({}))]);
            fixed = { at: Date.now(), workspace, steps, repos: repos.repositories ?? [], bosses: bosses.coordinators ?? [], coordinator: mainBoss(bosses.coordinators ?? [], repos.repositories ?? []) };
          }
          next = { workspace, data: { ...fixed, tasks: await loadTasks(workspace) }, error: "" };
        } catch (e) { next = { ...feed, error: `Could not load your tasks: ${e.message}` }; }
        if (feed.workspace !== workspace) return;
        feed = next;
        readers.forEach((draw) => draw({}));
      }
      function useFeed(workspace) {
        const [, draw] = useState({});
        useEffect(() => {
          readers.add(draw);
          if (workspace && feed.workspace !== workspace) {
            feed = { workspace, data: null, error: "" };
            fixed = null;
            refresh();
          }
          if (readers.size === 1) {
            timer = setInterval(refresh, 5000);
            document.addEventListener("visibilitychange", refresh);
          }
          return () => {
            readers.delete(draw);
            if (readers.size) return;
            clearInterval(timer);
            document.removeEventListener("visibilitychange", refresh);
          };
        }, [workspace]);
        return feed.workspace === workspace ? feed : { data: null, error: "" };
      }

      function RowStatus({ slotProps }) {
        const { data } = useFeed(slotProps.workspaceId);
        const task = slotProps.surface === "sidebar" && data?.tasks.find((t) => t.id === slotProps.taskId);
        if (!task) return null;
        const [word, colour] = label(task, data.steps[task.workflow_id] ?? []);
        return h("span", { className: "js-status", style: { color: `var(--${colour})` } }, word);
      }

      // Opens the coordinator's conversation, which kandev creates on first use.
      function Coordinator() {
        const workspace = useWorkspace();
        const { data, error } = useFeed(workspace);
        const [problem, setProblem] = useState("");
        const boss = data?.coordinator?.id;
        useEffect(() => {
          if (boss) enter(workspace, boss).catch((e) => setProblem(e.message));
        }, [workspace, boss]);
        const missing = data && !boss ? "This workspace has no coordinator yet. You can create one in the settings." : "";
        return h("main", { className: "js-page" }, h("p", { className: "js-quiet" }, problem || error || missing || "Opening the chat..."));
      }
      // Everything a slim sidebar leaves out. The two buttons press kandev's own, which open a panel and have no address.
      function More() {
        const ws = enc(useWorkspace() ?? "");
        const [problem, setProblem] = useState("");
        const links = [
          ["Inbox", "Questions and problems from all tasks", "/needs-you-inbox"],
          ["Coordinators", "Settings, goals and proposals of your coordinators", `/workspaces/${ws}/coordinator`],
          ["Automations", "Tasks that start on a schedule or an event", "/automations"],
          ["Canvases", "Pages and drawings made by agents", `/settings/workspaces/${ws}/canvases`],
          ["GitHub", "Pull requests and issues", "/github"],
          ["Usage", "Numbers about your tasks and agents", "/stats"],
          ["Choose what the sidebar shows", "kandev's own setting", "/settings/preferences/layouts?tab=sidebar"],
        ].map(([name, info, path]) => [name, info, () => host.navigate(path)]);
        // The phone has no sidebar, there kandev's own menu offers these two.
        const press = (id) => () => {
          const button = document.querySelector(`[data-testid="${id}"]`);
          if (button) button.click();
          else setProblem("Open the sidebar first, then try again.");
        };
        if (matchMedia("(min-width: 768px)").matches) links.push(
          ["Quick chat", "Ask something without a task", press("sidebar-quick-chat-shortcut")],
          ["Quick terminal", "A command line inside kandev", press("sidebar-quick-terminal-shortcut")]);
        return h("main", { className: "js-page js-left" }, h("ul", null, links.map(([name, info, run]) =>
          h("li", { key: name }, h("button", { type: "button", className: "js-card js-link", onClick: run }, h("span", { className: "js-title" }, name), h("small", null, info))))), h(Problem, { error: problem }));
      }

      const openChat = async (workspace, id) => {
        const c = await api(`/api/v1/workspaces/${enc(workspace)}/coordinators/${enc(id)}/conversation`, {});
        fixed = null; // the conversation may be new, the switch above the chat needs to know it
        refresh();
        return c;
      };

      // Presses one of kandev's own buttons as soon as the task page shows it.
      function pressOn(taskId, selector) {
        const until = Date.now() + 10000;
        const timer = setInterval(() => {
          const button = document.querySelector(selector);
          if (button && location.pathname === chat(taskId)) button.click();
          if (button || Date.now() > until) clearInterval(timer);
        }, 300);
      }

      // A coordinator has no files of its own, so the chat gets the full width.
      async function enter(workspace, id) {
        const c = await openChat(workspace, id);
        host.navigate(chat(c.task_id), { replace: true });
        pressOn(c.task_id, HIDE_PANELS);
      }

      const projectPage = (repo, view) => `/projects/one?id=${enc(repo.id)}${view ? `&view=${view}` : ""}`;
      const tasksOf = (data, repo) => data.tasks.filter((t) => t.repositories?.[0]?.repository_id === repo.id);
      function summary(data, tasks) {
        const count = (...names) => tasks.filter((t) => names.includes(column(t, data.steps[t.workflow_id] ?? []))).length;
        const needs = count("Needs you"), works = count("Working", "In review");
        return { needs, works, text: [needs && `${needs} ${needs === 1 ? "needs" : "need"} you`, works && `${works} working`].filter(Boolean).join(", ") || "Quiet" };
      }

      const Switch = ({ view, onChat, onBoard }) => h("div", { className: "js-switch", role: "group", "aria-label": "View" },
        h("button", { type: "button", "aria-pressed": view === "chat", onClick: onChat }, "Chat"),
        h("button", { type: "button", "aria-pressed": view === "board", onClick: onBoard }, "Board"));

      // Sits in the top bar of kandev's own chat page, for coordinator chats only.
      function ChatBar({ slotProps }) {
        const { data } = useFeed(slotProps.workspaceId);
        const boss = data?.bosses.find((b) => b.conversation_task_id && b.conversation_task_id === slotProps.taskId);
        if (!boss) return null;
        const repo = data.repos.find((r) => r.name === boss.name);
        return h("div", { className: "js-bar" },
          h("span", { className: "js-quiet" }, summary(data, repo ? tasksOf(data, repo) : data.tasks).text),
          h(Switch, { view: "chat", onBoard: () => host.navigate(repo ? projectPage(repo, "board") : "/?home=overview") }));
      }

      function Projects() {
        const workspace = useWorkspace();
        const { data, error } = useFeed(workspace);
        const rows = (data?.repos ?? []).map((repo) => ({ repo, ...summary(data, tasksOf(data, repo)) }))
          .sort((a, b) => b.needs - a.needs || b.works - a.works || a.repo.name.localeCompare(b.repo.name));
        return h("main", { className: "js-page js-left" }, h(Problem, { error }),
          !data && !error && h("p", { className: "js-quiet" }, "Loading..."),
          h("ul", null, rows.map(({ repo, needs, works, text }) => h("li", { key: repo.id },
            h("button", { type: "button", className: "js-card js-link js-row", onClick: () => host.navigate(projectPage(repo)) },
              h("span", { className: "js-title" }, repo.name),
              h("span", { className: "js-status", style: { color: `var(--${needs ? "warning" : works ? "info" : "muted-foreground"})` } }, text))))));
      }

      function Project() {
        const workspace = useWorkspace();
        const { data, error: loadError } = useFeed(workspace);
        const [error, setError] = useState("");
        const [busy, setBusy] = useState(false);
        const query = new URLSearchParams(location.search);
        const board = query.get("view") === "board";
        const repo = data?.repos.find((r) => r.id === query.get("id"));
        const boss = repo && bossOf(data.bosses, repo);
        useEffect(() => {
          if (!board && boss) enter(workspace, boss.id).catch((e) => setError(e.message));
        }, [workspace, board, boss?.id]);

        async function create() {
          setBusy(true);
          setError("");
          try {
            const like = data.coordinator;
            // Ask kandev again: another tab may have created it.
            const { coordinators } = await api(`/api/v1/workspaces/${enc(workspace)}/coordinators`);
            const own = bossOf(coordinators ?? [], repo) ?? await api(`/api/v1/workspaces/${enc(workspace)}/coordinators`, {
              name: repo.name, agent_profile_id: like.agent_profile_id, executor_profile_id: like.executor_profile_id,
              task_agent_profile_id: like.task_agent_profile_id, task_executor_profile_id: like.task_executor_profile_id,
              context: `${like.context}\n\nThis chat is only about the project "${repo.name}". Create tasks only in that repository and ignore the tasks of other projects. This comes before anything above.` });
            await enter(workspace, own.id);
          } catch (e) { setError(`The chat was not opened: ${e.message}`); setBusy(false); }
        }

        if (!repo) return h("main", { className: "js-page" }, h("p", { className: "js-quiet" }, loadError || (data ? "This project is not in the current workspace." : "Loading...")));
        const tasks = tasksOf(data, repo);
        const head = h("div", { className: "js-head" }, h("h1", null, repo.name), h("span", { className: "js-quiet" }, summary(data, tasks).text),
          h(Switch, { view: board ? "board" : "chat", onChat: () => host.navigate(projectPage(repo)), onBoard: () => host.navigate(projectPage(repo, "board")) }));
        if (!board) return h("main", { className: "js-page js-left" }, head, h(Problem, { error: error || loadError }),
          boss ? !error && h("p", { className: "js-quiet" }, "Opening the chat...")
          : !data.coordinator ? h("p", { className: "js-quiet" }, "Create a coordinator in the settings first. Projects copy its settings.")
          : h("section", { className: "js-card" }, h("h3", null, "This project has no chat yet"),
              h("p", null, `It gets its own coordinator, with the same settings as ${data.coordinator.name}. It plans with you and proposes tasks for this project only.`),
              h("div", { className: "js-line" }, h(Button, { main: true, disabled: busy, onClick: create }, busy ? "Starting..." : "Start the chat"))));
        const cards = tasks.map((t) => ({ t, steps: data.steps[t.workflow_id] ?? [] })).map(({ t, steps }) => ({ t, kind: classify(t, steps), at: column(t, steps), step: steps.find((s) => s.id === t.workflow_step_id) }));
        return h("main", { className: "js-page js-left js-wide" }, head, h(Problem, { error: loadError }),
          h("div", { className: "js-board" }, COLUMNS.map((name) => {
            const own = cards.filter((c) => c.at === name);
            return h("section", { key: name, "aria-label": name, className: name === "Needs you" && own.length ? "js-column js-now" : "js-column" },
              h("h2", null, `${name} ${own.length || ""}`),
              h("ul", null, own.map(({ t, kind, step }) => h("li", { key: t.id },
                h("button", { type: "button", className: "js-card js-link", onClick: () => host.navigate(taskPage(t, kind)) },
                  h("span", { className: "js-title" }, t.title), h("small", null, TEXT[kind]?.[1] ?? step?.name))))));
          })));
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
        pressOn(task.id, '[data-testid="dev-server-preview-toggle"]:not(:disabled)');
      }

      const TEXT = {
        decide: ["Finished and reviewed. Nothing is published yet.", "Look at it"],
        plan: ["The plan is ready. Building starts after your OK.", "Read the plan"],
        question: ["The agent has a question for you.", "Answer"],
        stopped: ["Stopped before it was finished. The chat says why.", "Open chat"],
      };

      const taskPage = (t, kind) => kind === "decide" || kind === "plan" ? `/start/task?id=${enc(t.id)}` : chat(t.id);

      function Start() {
        const workspace = useWorkspace();
        const { data, error: loadError } = useFeed(workspace);
        const [error, setError] = useState("");
        const [text, setText] = useState("");
        const [project, setProject] = useState("");
        const [sending, setSending] = useState(false);

        // A project with its own chat gets the message there.
        const boss = data && (data.bosses.find((b) => b.name === project) ?? data.coordinator);
        async function send() {
          if (!text.trim() || !boss || sending) return;
          setSending(true);
          setError("");
          try {
            const c = await openChat(workspace, boss.id);
            await say(c.task_id, c.session_id, project ? `Project: ${project}\n\n${text.trim()}` : text.trim());
            host.navigate(chat(c.task_id));
          } catch (e) { setError(`Not sent: ${e.message}`); setSending(false); }
        }

        const repo = (t) => data.repos.find((r) => r.id === t.repositories?.[0]?.repository_id)?.name;
        const cards = (data?.tasks ?? []).map((t) => {
          const steps = data.steps[t.workflow_id] ?? [];
          return { t, kind: classify(t, steps), step: steps.find((s) => s.id === t.workflow_step_id) };
        }).filter((c) => c.kind);
        const row = ({ t, kind, step }, i) => {
          const light = kind === "decide" && targets(t, data.steps[t.workflow_id]).next?.stage_type !== "work";
          const [info, label] = light ? ["Finished. Have a look and close it.", "Look at it"] : TEXT[kind] ?? [`${step.name}${t.primary_agent_name ? `, ${t.primary_agent_name}` : ""}`, "Watch"];
          return h("li", { key: t.id, className: "js-card js-row" },
            h("div", null, h("small", null, repo(t)), h("span", { className: "js-title" }, t.title), h("small", null, info)),
            h(Button, { main: kind !== "working" && i === 0, onClick: () => host.navigate(taskPage(t, kind)), "aria-label": `${label}: ${t.title}` }, label));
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
              data && h("span", { className: "js-pill" }, boss ? `${boss.name} decides who does it` : "Create a coordinator in the settings first"),
              h("button", { type: "submit", className: "js-send", "aria-label": "Send", title: "Send (Ctrl+Enter)", disabled: !text.trim() || !boss || sending }, "↑"))),
          h(Problem, { error: error || loadError }),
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
      registry.registerRoute("/start/coordinator", Coordinator, { topbar: { title: "Coordinator chat" } });
      registry.registerNavItem({ id: "start", label: "Start", path: "/start", icon: "rocket" });
      registry.registerNavItem({ id: "board", label: "Board", path: "/?home=overview", icon: "checklist" });
      registry.registerRoute("/projects", Projects, { topbar: { title: "Projects" } });
      registry.registerRoute("/projects/one", Project, { topbar: { title: "Project", backHref: "/projects", backLabel: "Projects" } });
      registry.registerNavItem({ id: "projects", label: "Projects", path: "/projects", icon: "book" });
      registry.registerComponent("chat-top-bar", ChatBar);
      registry.registerNavItem({ id: "coordinator", label: "Coordinator chat", path: "/start/coordinator", icon: "message" });
      registry.registerRoute("/more", More, { topbar: { title: "More" } });
      registry.registerNavItem({ id: "more", label: "More", path: "/more", icon: "puzzle" });
      registry.registerComponent("task-row-metadata", RowStatus);

      // kandev cannot open a plugin page first, and until this file is loaded it does not
      // know these pages: it shows its last used task view instead. So go where the visit
      // was meant to go. Only a fresh visit to "/" becomes Start, a reload keeps the board.
      const visit = performance.getEntriesByType("navigation")[0];
      if (!visit || performance.now() > 20000) return; // installed or updated while kandev is open
      const asked = new URL(visit.name);
      const wanted = asked.pathname === "/" && !asked.search && visit.type === "navigate" ? "/start" : asked.pathname + asked.search;
      if (!/^\/(start|projects|more)(\/|\?|$)/.test(wanted)) return;
      const correct = () => { if (["/", "/tasks"].includes(location.pathname)) host.navigate(wanted, { replace: true }); };
      correct();
      // kandev's jump to the task view can come after this. Stop as soon as the user does something.
      const watch = setInterval(correct, 100);
      const stop = () => clearInterval(watch);
      setTimeout(stop, 4000);
      for (const event of ["pointerdown", "keydown"]) addEventListener(event, stop, { once: true, capture: true });
    },
  });
})();
