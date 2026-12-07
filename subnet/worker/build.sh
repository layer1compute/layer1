#!/bin/sh
# Builds public/: landing page from ../../site, ledger pages from pages/ledger.tpl.html.
set -e
cd "$(dirname "$0")"
sh ../../site/build.sh >/dev/null
mkdir -p public && cp ../../site/index.html public/index.html
mkdir -p public/hero public/brand && cp ../../visuals/hero/*.webp public/hero/
cp ../../visuals/brand/l1-monogram-*.png ../../visuals/brand/layer1-wordmark-half.png public/brand/ && cp ../../visuals/brand/favicon.ico public/favicon.ico
rm -f public/ledger.html
rm -f public/contracts.html public/expenses.html public/buybacks.html public/emission.html
cp pages/ledger.tpl.html public/ledger.html
printf '%s\n' '/contracts /ledger 301' '/expenses /ledger 301' '/buybacks /ledger 301' '/emission /ledger 301' > public/_redirects
ls public
