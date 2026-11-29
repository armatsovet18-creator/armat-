#!/usr/bin/env bash
# Word timings for a video dir: Whisper (via HyperFrames) + script correction, or the offline fallback aligner.
# usage: toolkit/scripts/make_words.sh <video_dir> [lang]     lang: en (default) | ru | de | ...
set -uo pipefail
D="$(cd "${1:?video dir}" && pwd)"; lang="${2:-en}"
TK="$(cd "$(dirname "$0")/.." && pwd)"; HF="node $(cd "$TK/.." && pwd)/.claude/skills/hyperframes/scripts/plugin-cli.mjs"
vo=$(ls "$D"/assets/voiceover.* | head -1); script=$(ls "$D"/input/*.txt 2>/dev/null | head -1)
[ -n "$vo" ] || { echo "no assets/voiceover.*"; exit 1; }
if [ "$lang" = en ]; then model=small.en; args="--model small.en"; else model=small; args="--model small --language $lang"; fi
# whisper.cpp model: fetch through the proxy if the CLI's own download cannot resolve the host
M="$HOME/.cache/hyperframes/whisper/models/ggml-$model.bin"
if [ ! -s "$M" ]; then mkdir -p "$(dirname "$M")"; curl -sSfL -o "$M.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$model.bin" && mv "$M.part" "$M" || rm -f "$M.part"; fi
cd "$D"
if $HF transcribe "$vo" $args --json > input/transcribe.json 2>input/transcribe.err && grep -q '"ok": *true' input/transcribe.json; then
  tj=$(python3 -c "import json;print(json.load(open('input/transcribe.json')).get('transcript') or json.load(open('input/transcribe.json')).get('path') or 'assets/transcript.json')" 2>/dev/null)
  [ -f "$tj" ] || tj=assets/transcript.json
  if [ -n "$script" ]; then python3 "$TK/scripts/words.py" fix --script "$script" --whisper "$tj" -o words.json
  else python3 -c "import json;j=json.load(open('$tj'));w=j if isinstance(j,list) else j.get('words',[]);json.dump([{'text':x['text'],'start':x['start'],'end':x['end']} for x in w],open('words.json','w'),ensure_ascii=False)"; echo "whisper words (no script to correct)"; fi
  echo "source: whisper"
else
  echo "whisper unavailable ($(tail -c 200 input/transcribe.json 2>/dev/null)); using offline alignment"
  [ -n "$script" ] || { echo "no script text in input/ — offline alignment needs it"; exit 1; }
  # best offline path: espeak-ng synthesis + DTW + pinning punctuation to pauses (±0.02-0.1 s)
  if ! command -v espeak-ng >/dev/null 2>&1 && [ "$(id -u)" = 0 ]; then
    (apt-get install -y espeak-ng >/dev/null 2>&1 || (apt-get update >/dev/null 2>&1 && apt-get install -y espeak-ng >/dev/null 2>&1)) || true
  fi
  voice="$lang"; [ "$lang" = en ] && voice=en-us
  if command -v espeak-ng >/dev/null 2>&1 && python3 "$TK/scripts/words.py" dtw --lang "$voice" --script "$script" --audio "$vo" -o words.json; then
    echo "source: espeak-ng + DTW alignment (lang $voice) — check captions in the snapshot"
  else
    python3 "$TK/scripts/words.py" align --script "$script" --audio "$vo" -o words.json
    echo "source: energy aligner (±0.15 s typical, no espeak-ng) — check captions in the snapshot"
  fi
fi
