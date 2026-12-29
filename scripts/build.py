"""Packs every theme and plugin into site/ and writes the index.json kandev reads.

usage: build.py KANDEV_SOURCE BASE_URL
KANDEV_SOURCE is a checkout of kdlbs/kandev (its plugin-pack tool makes the packages).
"""
import datetime, hashlib, json, os, pathlib, shutil, subprocess, sys, tempfile
import yaml

root = pathlib.Path(__file__).resolve().parent.parent
backend, base = pathlib.Path(sys.argv[1]).resolve() / "apps/backend", sys.argv[2].rstrip("/")
site = root / "site"
site.mkdir(exist_ok=True)
entries = []
for mf in sorted(root.glob("themes/*/manifest.yaml")) + sorted(root.glob("plugins/*/manifest.yaml")):
    src, m = mf.parent, yaml.safe_load(mf.read_text())
    kind = "theme" if src.parent.name == "themes" else "plugin"
    out = site / f"{m['id']}-{m['version']}.tar.gz"
    with tempfile.TemporaryDirectory() as t:
        stage = pathlib.Path(t) / "p"
        shutil.copytree(src, stage, ignore=shutil.ignore_patterns("server"))
        shutil.copy(root / "LICENSE", stage)
        for target, exe in m.get("runtime", {}).get("executables", {}).items():
            goos, arch = target.split("-")
            subprocess.run(["go", "build", "-trimpath", "-ldflags=-s -w", "-o", stage / exe, "."], cwd=src / "server", check=True,
                           env={**os.environ, "CGO_ENABLED": "0", "GOOS": goos, "GOARCH": arch})
        subprocess.run(["go", "run", "./cmd/plugin-pack", "-dir", stage, "-out", out], cwd=backend, check=True)
    subprocess.run(["go", "run", "./cmd/plugin-package-verify", "--archive", out, "--expected-id", m["id"],
                    "--expected-version", m["version"], "--expected-kind", kind], cwd=backend, check=True)
    entries.append({"id": m["id"], "kind": kind, "name": m["display_name"], "description": m["description"], "author": m["author"],
                    "categories": m["categories"], "icon_url": "", "repo_url": m["repo_url"], "version": m["version"],
                    "min_kandev_version": m.get("min_kandev_version", ""), "license": "MIT", "package_url": f"{base}/{out.name}",
                    "package_sha256": hashlib.sha256(out.read_bytes()).hexdigest(), "stars": None,
                    "updated_at": subprocess.run(["git", "log", "-1", "--format=%cI", "--", src], cwd=root, capture_output=True, text=True).stdout.strip()})
(site / "index.json").write_text(json.dumps({
    "schema_version": 1, "generated_at": datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds"),
    "source": {"name": "Joly0", "url": f"{base}/index.json"}, "plugins": entries}, indent=2))
print("built", [f"{e['id']} {e['version']}" for e in entries])
