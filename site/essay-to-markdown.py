#!/usr/bin/env python3
"""Converts the essay in layer1.html to Markdown, so the agent version of the site
(essay.md, llms-full.txt) is generated from the page and cannot drift from it.
Usage: python3 essay-to-markdown.py layer1.html > essay.md"""
import html, re, sys

src = open(sys.argv[1], encoding="utf-8").read()
start = src.index('<div class="band title">')
end = src.index("<footer") if "<footer" in src[start:] else len(src)
s = re.sub(r"<(script|style)[\s\S]*?</\1>", "", src[start:end])


def inline(t):
    t = re.sub(r"<br\s*/?>", " ", t)
    t = re.sub(r"<sup>(.*?)</sup>", r" [\1]", t)
    t = re.sub(r"<small>(.*?)</small>", r" (\1)", t, flags=re.S)
    t = re.sub(r"<(b|strong)>(.*?)</\1>", r"**\2**", t, flags=re.S)
    t = re.sub(r"<(i|em)>(.*?)</\1>", r"*\2*", t, flags=re.S)
    t = re.sub(r'<a [^>]*href="([^"]+)"[^>]*>(.*?)</a>', r"[\2](\1)", t, flags=re.S)
    t = re.sub(r"<[^>]+>", "", t)
    return re.sub(r"\s+", " ", html.unescape(t)).strip()


def table(m):
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", m.group(0), flags=re.S)
    out, width = [], 0
    for r in rows:
        cells = [inline(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", r, flags=re.S)]
        width = max(width, len(cells))
        out.append((cells, "<th" in r))
    lines = []
    if not out[0][1]:  # no header row in the page: Markdown tables need one
        lines += ["| " + " | ".join(["Item", "Amount"][:width] + [""] * max(0, width - 2)) + " |", "|" + " --- |" * width]
    for cells, head in out:
        cells = [c.replace("|", "\\|") for c in cells] + [""] * (width - len(cells))
        lines.append("| " + " | ".join(cells) + " |")
        if head:
            lines.append("|" + " --- |" * width)
    return "\n\n" + "\n".join(lines) + "\n\n"


def listing(m):
    items = re.findall(r"<li[^>]*>(.*?)</li>", m.group(2), flags=re.S)
    mark = (lambda n: f"{n}.") if m.group(1) == "ol" else (lambda n: "-")
    return "\n\n" + "\n".join(f"{mark(n)} {inline(i)}" for n, i in enumerate(items, 1)) + "\n\n"


s = re.sub(r"<table[\s\S]*?</table>", table, s)
s = re.sub(r"<(ol|ul)[^>]*>([\s\S]*?)</\1>", listing, s)
s = re.sub(r"<h1[^>]*>(.*?)</h1>", lambda m: "\n\n# " + inline(m.group(1)) + "\n\n", s, flags=re.S)
s = re.sub(r"<h2[^>]*>\s*<span>(\d+)</span>(.*?)</h2>", lambda m: f"\n\n## {m.group(1)}. {inline(m.group(2))}\n\n", s, flags=re.S)
s = re.sub(r"<h2[^>]*>(.*?)</h2>", lambda m: "\n\n## " + inline(m.group(1)) + "\n\n", s, flags=re.S)
s = re.sub(r'<p class="deck">(.*?)</p>', lambda m: "\n\n*" + inline(m.group(1)) + "*\n\n", s, flags=re.S)
s = re.sub(r'<p class="note">(.*?)</p>', lambda m: "\n\nNote" + inline(m.group(1)).replace("[1]", " 1:", 1) + "\n\n", s, flags=re.S)
s = re.sub(r"<(p|figcaption)[^>]*>(.*?)</\1>", lambda m: "\n\n" + inline(m.group(2)) + "\n\n", s, flags=re.S)
# A bold label that opens a block (Abstract, the headings of paired lists) gets its own line.
s = re.sub(r"<div[^>]*>\s*<b>(.*?)</b>", lambda m: "\n\n**" + inline(m.group(1)) + "**\n\n", s, flags=re.S)
s = re.sub(r"<[^>]+>", "", s)
s = html.unescape(s)
s = "\n".join(line.strip() if not line.startswith("|") else line for line in s.split("\n"))
print(re.sub(r"\n{3,}", "\n\n", s).strip())
