#!/bin/sh
# Builds public/: landing page from ../../site, ledger pages from pages/ledger.tpl.html.
set -e
cd "$(dirname "$0")"
sh ../../site/build.sh >/dev/null
mkdir -p public/hero public/brand && cp ../../site/index.html public/index.html
cp ../../site/static/robots.txt ../../site/static/sitemap.xml ../../site/static/404.html ../../site/static/_headers public/
# The agent version of the site: site/agents.md followed by the essay, in one file.
cp ../../site/llms.txt public/ && rm -f public/llms-full.txt public/essay.md
[ -f ../../visuals/brand/og.png ] && cp ../../visuals/brand/og.png public/brand/og.png
mkdir -p public/hero public/brand && cp ../../visuals/hero/*.webp public/hero/
cp ../../visuals/brand/l1-monogram-*.png ../../visuals/brand/layer1-wordmark-half.png ../../visuals/brand/layer1-icon-*.png ../../visuals/brand/layer1-lockup-half.png public/brand/ && cp ../../visuals/brand/favicon-mark.ico public/favicon.ico
rm -f public/ledger.html
rm -f public/contracts.html public/expenses.html public/buybacks.html public/emission.html
cp pages/ledger.tpl.html public/ledger.html
printf '%s\n' '/contracts /ledger 301' '/expenses /ledger 301' '/buybacks /ledger 301' '/emission /ledger 301' '/llms-full.txt /llms.txt 301' '/essay.md /llms.txt 301' > public/_redirects
ls public
