#!/usr/bin/env bash
# Scaffold a new short from the user's materials.
# usage: toolkit/scripts/new-video.sh <slug> <materials_dir>
#   materials_dir: anything the user sent (voiceover, script .txt/.md/.docx, photos, sfx, music), any layout.
# Result: videos/<slug>/ = a HyperFrames project with assets/{voiceover.*,img/,sfx/,music.*} + input/script.txt
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; TK="$ROOT/toolkit"
slug="${1:?slug}"; src="${2:?materials dir}"
D="$ROOT/videos/$slug"; mkdir -p "$D"/{assets/img,assets/sfx,input,renders}
cp -rn "$TK/template/assets/." "$D/assets/"
cp -n "$ROOT/test-video-9x16/hyperframes.json" "$D/" 2>/dev/null || true
[ -f "$D/package.json" ] || printf '{"name":"%s","private":true,"type":"module"}\n' "$slug" > "$D/package.json"
shopt -s nullglob nocaseglob
while IFS= read -r -d '' f; do
  b=$(basename "$f"); lb=$(echo "$b" | tr 'A-Z' 'a-z')
  case "$lb" in
    *.png|*.jpg|*.jpeg|*.webp|*.avif|*.svg) cp -n "$f" "$D/assets/img/" ;;
    *.txt|*.md|*.docx|*.rtf|*.srt) cp -n "$f" "$D/input/" ;;
    *.wav|*.mp3|*.m4a|*.aac|*.ogg|*.flac)
      dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$f" | cut -d. -f1)
      # TTS services name their files after themselves (ElevenLabs_…, …_Narrative_…) — that is a voiceover
      if echo "$lb" | grep -Eq 'voice|vo[_ .-]|озвуч|narrat|speech|голос|elevenlabs|eleven_|tts|sprecher|stimme|murf|playht|speechify'; then cp -n "$f" "$D/assets/voiceover.${lb##*.}"
      elif echo "$lb" | grep -Eq 'music|bgm|beat|track|музык|musik'; then cp -n "$f" "$D/assets/music.${lb##*.}"
      elif [ "${dur:-0}" -lt 4 ]; then cp -n "$f" "$D/assets/sfx/"
      else cp -n "$f" "$D/input/"; echo "?? long audio, classify by ear/purpose: $b"; fi ;;
    *.mp4|*.mov|*.webm) cp -n "$f" "$D/input/"; echo "?? video file (footage/reference?): $b" ;;
  esac
done < <(find "$src" -type f -print0)
# no named voiceover: a single unclassified long audio file is the voiceover
if ! ls "$D"/assets/voiceover.* >/dev/null 2>&1; then
  long=("$D"/input/*.wav "$D"/input/*.mp3 "$D"/input/*.m4a "$D"/input/*.aac "$D"/input/*.ogg "$D"/input/*.flac)
  if [ "${#long[@]}" = 1 ]; then x="${long[0]}"; mv "$x" "$D/assets/voiceover.${x##*.}"; echo "voiceover = $(basename "$x") (only long audio)"; fi
fi
# script text: .docx -> txt
for x in "$D"/input/*.docx; do python3 - "$x" <<'PY'
import sys,zipfile,re
z=zipfile.ZipFile(sys.argv[1]); t=z.read('word/document.xml').decode('utf8')
t=re.sub(r'</w:p>','\n',t); t=re.sub(r'<[^>]+>','',t)
open(sys.argv[1].rsplit('.',1)[0]+'.txt','w').write(t)
PY
done
echo "== $D"; find "$D/assets/img" "$D/assets/sfx" "$D/input" -maxdepth 1 -type f | sed "s#$D/##"; ls "$D"/assets/voiceover.* "$D"/assets/music.* 2>/dev/null | sed "s#$D/##"
echo "next: toolkit/scripts/make_words.sh $D   then write $D/edit.json"
