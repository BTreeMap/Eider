#!/bin/sh
# Regenerates public/ icons from icon/mark.svg. Needs rsvg-convert and ImageMagick.
set -eu
cd "$(dirname "$0")/.."
mark=$(cat icon/mark.svg)
out=public

svg() { # $1 background, $2 scale around the mark's centre
    printf '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">%s<g transform="translate(16.15 17.4) scale(%s) translate(-16.15 -17.4)">%s</g></svg>\n' "$1" "$2" "$mark"
}
tile='<rect width="32" height="32" rx="7" fill="#000"/>'
bleed='<rect width="32" height="32" fill="#000"/>'

svg "$tile" 1 > "$out/favicon.svg"
svg "$tile" 1 | rsvg-convert -w 192 -h 192 -o "$out/icon-192.png"
svg "$tile" 1 | rsvg-convert -w 512 -h 512 -o "$out/icon-512.png"
svg "$bleed" 0.78 | rsvg-convert -w 512 -h 512 -o "$out/icon-maskable-512.png"
svg "$bleed" 0.9 | rsvg-convert -w 180 -h 180 -o "$out/apple-touch-icon.png"
svg "$tile" 1 | rsvg-convert -w 32 -h 32 -o "$out/favicon-32.png"
svg "$tile" 1 | rsvg-convert -w 16 -h 16 -o "$out/favicon-16.png"
convert "$out/favicon-16.png" "$out/favicon-32.png" "$out/favicon.ico"
rm "$out/favicon-16.png" "$out/favicon-32.png"
