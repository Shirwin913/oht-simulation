#!/usr/bin/env bash
# build.sh — 產生線上用的合併檔 js/app.bundle.js，並更新 index.html 裡的版本號（?v=）
#   要合併哪些檔、順序，都照 index.html 裡 BUNDLE-FILES-START／END 之間的清單
#   Windows：在 Git Bash 執行 ./build.sh；設定過 .githooks 的話，commit 時會自動跑（見 README「載入速度」）
set -euo pipefail
cd "$(dirname "$0")"

files=$(sed -n '/BUNDLE-FILES-START/,/BUNDLE-FILES-END/p' index.html | tr -d '\r' | grep -o "'[^']*\.js'" | tr -d "'")
[ -n "$files" ] || { echo "build.sh：index.html 裡找不到檔案清單" >&2; exit 1; }

out=js/app.bundle.js
{
  printf '// app.bundle.js — build.sh 自動產生，請不要直接改這個檔（改 js/ 裡的原始檔，再跑 build.sh）\r\n'
  for f in $files; do
    [ -f "js/$f" ] || { echo "build.sh：找不到 js/$f" >&2; exit 1; }
    printf '\r\n// ===== %s =====\r\n' "$f"
    cat "js/$f"
    printf '\r\n;\r\n'
  done
} > "$out.tmp"
mv "$out.tmp" "$out"

hash() { sha256sum "$1" | cut -c1-12; }
sed -i "s#js/app\.bundle\.js?v=[0-9a-z]*#js/app.bundle.js?v=$(hash "$out")#" index.html
sed -i "s#js/vehicle_model\.js?v=[0-9a-z]*#js/vehicle_model.js?v=$(hash js/vehicle_model.js)#" index.html
sed -i "s#css/style\.css?v=[0-9a-z]*#css/style.css?v=$(hash css/style.css)#" index.html

echo "build.sh：$(echo "$files" | wc -l) 個檔 → $out（$(wc -c < "$out") bytes）"
