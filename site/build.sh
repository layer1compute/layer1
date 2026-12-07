#!/bin/sh
# Wraps layer1.html (the page content, as published to the Claude artifact) into a
# standalone index.html that any static host can serve.
cd "$(dirname "$0")"
{
  printf '%s\n' '<!doctype html>' \
    '<html lang="en">' \
    '<head>' \
    '<meta charset="utf-8">' \
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' \
    '<link rel="icon" href="/favicon.ico" sizes="any">' \
    '<link rel="icon" type="image/png" sizes="32x32" href="/brand/l1-monogram-32.png">' \
    '<link rel="apple-touch-icon" href="/brand/l1-monogram-180.png">' \
    '<title>Layer 1 · Turn GPU spend into equity on Bittensor</title>' \
    '<meta name="description" content="A Bittensor subnet that offtakes long-term GPU capacity from participants who own and operate it, so the network'\''s compute spend builds equity in datacenters.">' \
    '<link rel="canonical" href="https://layer1compute.com/">' \
    '<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">' \
    '<meta name="theme-color" content="#0f0f12" media="(prefers-color-scheme: dark)">' \
    '<meta property="og:type" content="website">' \
    '<meta property="og:site_name" content="Layer 1">' \
    '<meta property="og:title" content="Layer 1 · Turn GPU spend into equity on Bittensor">' \
    '<meta property="og:description" content="A Bittensor subnet that offtakes long-term GPU capacity from participants who own and operate it, so the network'\''s compute spend builds equity in datacenters.">' \
    '<meta property="og:url" content="https://layer1compute.com/">' \
    '<meta property="og:image" content="https://layer1compute.com/brand/og.png">' \
    '<meta property="og:image:width" content="1200">' \
    '<meta property="og:image:height" content="630">' \
    '<meta property="og:image:alt" content="Layer 1: Turn GPU spend into equity.">' \
    '<meta name="twitter:card" content="summary_large_image">' \
    '<meta name="twitter:title" content="Layer 1 · Turn GPU spend into equity on Bittensor">' \
    '<meta name="twitter:description" content="A Bittensor subnet that offtakes long-term GPU capacity from participants who own and operate it, so the network'\''s compute spend builds equity in datacenters.">' \
    '<meta name="twitter:image" content="https://layer1compute.com/brand/og.png">' \
    '<link rel="alternate" type="text/plain" title="LLM summary" href="/llms.txt">' \
    '<script type="application/ld+json">[{"@context": "https://schema.org", "@type": "Organization", "name": "Layer 1", "url": "https://layer1compute.com/", "logo": "https://layer1compute.com/brand/l1-monogram-512.png", "sameAs": ["https://github.com/layer1compute/layer1"], "description": "The physical layer of Bittensor: a subnet for owning and operating GPU infrastructure."}, {"@context": "https://schema.org", "@type": "WebSite", "name": "Layer 1", "url": "https://layer1compute.com/", "description": "A Bittensor subnet that offtakes long-term GPU capacity from participants who own and operate it, so the network'\''s compute spend builds equity in datacenters."}]</script>'
  cat layer1.html
  printf '%s\n' '</html>'
} > index.html
# The agent version: llms.txt (overview), essay.md (generated from the page) and both in one file.
python3 essay-to-markdown.py layer1.html > essay.md
cp agents.md llms.txt
{ cat agents.md; printf '\n---\n\n'; cat essay.md; } > llms-full.txt
echo "built index.html ($(wc -c < index.html) bytes)"
