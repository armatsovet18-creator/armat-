#!/usr/bin/env bash
# Scaffold a new short from the user's materials.
# usage: toolkit/scripts/new-video.sh <slug> <file|dir|zip>...
#   Anything the user sent (voiceover, script .txt/.md/.docx, photos, sound effects, music, zip archives), any layout.
# Result: videos/<slug>/ = a HyperFrames project with
#   assets/{voiceover.*, music.*, img/, sfx/} + input/<script>.txt   (see toolkit/scripts/ingest.py)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; TK="$ROOT/toolkit"
slug="${1:?slug}"; shift
[ "$#" -ge 1 ] || { echo "usage: new-video.sh <slug> <materials...>"; exit 1; }
D="$ROOT/videos/$slug"; mkdir -p "$D"/{assets/img,assets/sfx,input,renders}
cp -r --update=none "$TK/template/assets/." "$D/assets/"
cp --update=none "$ROOT/test-video-9x16/hyperframes.json" "$D/" 2>/dev/null || true
[ -f "$D/package.json" ] || printf '{"name":"%s","private":true,"type":"module"}\n' "$slug" > "$D/package.json"
python3 "$TK/scripts/ingest.py" "$D" "$@"
ls "$D"/assets/voiceover.* >/dev/null 2>&1 || echo "!! no voiceover found — check the report above (input/ holds unclear audio)"
echo "next: toolkit/scripts/make_words.sh $D <lang>   then write $D/edit.json"
