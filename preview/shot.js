// Screenshots of a running kandev with the local theme and layout applied.
// The styles are only added to this browser's page: kandev itself is not changed.
// usage: node shot.js light|dark before|after out.png [path]
// env: KANDEV_URL, KANDEV_LOGIN (file with the lines "email: ..." and "password: ...")
const { chromium } = require("playwright"), fs = require("fs"), path = require("path");
const [, , mode, state, out, page = "/"] = process.argv, base = process.env.KANDEV_URL, root = path.join(__dirname, "..");
(async () => {
  const text = fs.readFileSync(process.env.KANDEV_LOGIN, "utf8");
  const login = { email: text.match(/\S+@\S+/)[0], password: text.match(/pass\w*\s*[:=]\s*(\S+)/i)[1] };
  const browser = await chromium.launch();
  const [width, height] = (process.env.SIZE || "1690x1080").split("x").map(Number);
  const p = await (await browser.newContext({ viewport: { width, height } })).newPage();
  await p.goto(base + "/", { waitUntil: "domcontentloaded" });
  const ok = await p.evaluate(async (a) => (await fetch("/api/v1/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(a) })).ok, login);
  if (!ok) throw new Error("login failed");
  await p.evaluate((m) => localStorage.setItem("theme", m), mode);
  await p.goto(base + page, { waitUntil: "domcontentloaded" });
  await p.waitForTimeout(5000);
  // Drop the installed version of the layout plugin, so only the local files count.
  await p.evaluate(() => document.querySelectorAll("link[data-plugin-id=joly0-board-layout]").forEach((l) => l.remove()));
  let css = "[role=dialog],[data-slot$=overlay]{display:none!important}";
  if (state === "after") {
    const ui = JSON.parse(fs.readFileSync(`${root}/themes/berry/themes/${mode}.json`)).ui;
    css += `html,html body{${Object.entries(ui).map(([k, v]) => `--${k}:${v}!important`).join(";")}}`;
    css += fs.readFileSync(`${root}/plugins/board-layout/ui/board.css`, "utf8");
  }
  await p.addStyleTag({ content: css });
  await p.waitForTimeout(400);
  await p.screenshot({ path: out });
  await browser.close();
})().catch((e) => { console.error(String(e).slice(0, 400)); process.exit(1); });
