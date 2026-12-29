"""Fails if text in a theme is hard to read (WCAG contrast below 4.5)."""
import json, pathlib, sys

PAIRS = ["background", "card", "sidebar", "primary", "accent", "muted", "secondary", "popover", "sidebar-accent", "sidebar-primary"]
EXTRA = [("muted-foreground", "card"), ("muted-foreground", "sidebar"), ("muted-foreground", "background")]


def lum(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    c = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


def ratio(a, b):
    a, b = sorted((lum(a), lum(b)), reverse=True)
    return (a + 0.05) / (b + 0.05)


assert round(ratio("#000000", "#ffffff")) == 21
bad = []
for f in pathlib.Path(__file__).parent.parent.glob("themes/*/themes/*.json"):
    ui = json.loads(f.read_text())["ui"]
    for fg, bg in [("foreground" if b == "background" else b + "-foreground", b) for b in PAIRS] + EXTRA:
        if ratio(ui[fg], ui[bg]) < 4.5:
            bad.append(f"{f}: {fg} on {bg} is {ratio(ui[fg], ui[bg]):.1f}")
sys.exit("\n".join(bad) or None)
