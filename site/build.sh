#!/bin/sh
# Wraps layer1.html (the page content, as published to the Claude artifact) into a
# standalone index.html that any static host can serve.
cd "$(dirname "$0")"
{
  printf '%s\n' '<!doctype html>' '<html lang="en">' '<head>' '<meta charset="utf-8">' \
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' \
    '<link rel="icon" href="/favicon.ico" sizes="any">' '<link rel="icon" type="image/png" sizes="32x32" href="/brand/l1-monogram-32.png">' '<link rel="apple-touch-icon" href="/brand/l1-monogram-180.png">' \
    '<meta name="description" content="Layer 1 is a Bittensor subnet: a mechanism for the network to own the GPU infrastructure it consumes.">'
  cat layer1.html
  printf '%s\n' '</html>'
} > index.html
echo "built index.html ($(wc -c < index.html) bytes)"
