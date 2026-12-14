#!/usr/bin/env bash
# Final-file QA for a rendered short. Prints PASS/WARN/FAIL lines and writes a 1 fps contact sheet.
# usage: qa.sh <video.mp4> [voiceover.wav]
set -uo pipefail
v="${1:?video}"; vo="${2:-}"
out="$(dirname "$v")/qa"; mkdir -p "$out"
fail=0
say() { printf '%-5s %s\n' "$1" "$2"; if [ "$1" = FAIL ]; then fail=1; fi; return 0; }

info=$(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,r_frame_rate,pix_fmt -of default=nw=1 "$v")
w=$(echo "$info" | sed -n 's/^width=//p'); h=$(echo "$info" | sed -n 's/^height=//p')
fps=$(echo "$info" | sed -n 's/^r_frame_rate=//p'); codec=$(echo "$info" | sed -n 's/^codec_name=//p'); pix=$(echo "$info" | sed -n 's/^pix_fmt=//p')
[ "$w" = 1080 ] && [ "$h" = 1920 ] && say PASS "resolution 1080x1920" || say FAIL "resolution ${w}x${h} (want 1080x1920)"
[ "$fps" = "30/1" ] && say PASS "30 fps" || say FAIL "frame rate $fps (want 30/1)"
[ "$codec" = h264 ] && say PASS "H.264 ($pix)" || say FAIL "codec $codec (want h264)"
acodec=$(ffprobe -v error -select_streams a:0 -show_entries stream=codec_name -of csv=p=0 "$v")
[ -n "$acodec" ] && say PASS "audio track: $acodec" || say FAIL "no audio track"

dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$v")
if [ -n "$vo" ]; then
  vdur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$vo")
  python3 -c "import sys; d=abs($dur-$vdur); sys.exit(0 if d<0.15 else 1)" \
    && say PASS "duration ${dur}s matches voiceover ${vdur}s" || say FAIL "duration ${dur}s vs voiceover ${vdur}s"
fi

blk=$(ffmpeg -v info -i "$v" -vf "blackdetect=d=0.05:pix_th=0.10" -an -f null - 2>&1 | grep -c black_start)
[ "$blk" = 0 ] && say PASS "no black frames" || say FAIL "$blk black stretch(es): $(ffmpeg -v info -i "$v" -vf blackdetect=d=0.05:pix_th=0.10 -an -f null - 2>&1 | grep -o 'black_start:[0-9.]*' | tr '\n' ' ')"

frz=$(ffmpeg -v info -i "$v" -vf "freezedetect=n=0.0008:d=1.6" -an -f null - 2>&1 | grep -o 'freeze_start: [0-9.]*' | tr '\n' ' ')
[ -z "$frz" ] && say PASS "no frozen stretch > 1.6 s" || say WARN "static stretches > 1.6 s at: $frz"

lo=$(ffmpeg -v info -i "$v" -af ebur128=peak=true -f null - 2>&1 | tail -14)
I=$(echo "$lo" | sed -n 's/^ *I: *\(-\?[0-9.]*\) LUFS/\1/p' | tail -1)
TP=$(echo "$lo" | sed -n 's/^ *Peak: *\(-\?[0-9.]*\) dBFS/\1/p' | tail -1)
python3 -c "import sys; sys.exit(0 if -17.5<=$I<=-12.5 else 1)" && say PASS "loudness ${I} LUFS (target -16..-14)" || say WARN "loudness ${I} LUFS (target -16..-14; run normalize)"
python3 -c "import sys; sys.exit(0 if $TP<=-0.9 else 1)" && say PASS "true peak ${TP} dBTP" || say FAIL "true peak ${TP} dBTP (> -1)"

# music bed under the voice (analyze_audio.py bed, K-weighted): the chronicle reference never goes silent and
# in the voice's pauses its bed sits ~10 dB under the speech; dead digital silence between phrases sounds cheap
bed=$(python3 "$(dirname "$0")/analyze_audio.py" bed "$v" 2>/dev/null)
if [ -n "$bed" ]; then
  pf=$(echo "$bed" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['pause_floor'])")
  sil=$(echo "$bed" | python3 -c "import json,sys; d=json.load(sys.stdin); print(round(d['silent']*100,1))")
  python3 -c "import sys; sys.exit(0 if $sil<=2 else 1)" && say PASS "no dead air (${sil}% silent windows)" || say WARN "${sil}% of the film is digital silence: add a music bed"
  say INFO "music bed in pauses: ${pf} dB under speech (chronicle reference -9.8; Garage Doodle ~-18)"
fi

ffmpeg -v error -y -i "$v" -vf "fps=1,scale=216:384,drawtext=text='%{pts\:hms}':x=4:y=4:fontsize=16:fontcolor=yellow:box=1:boxcolor=black,tile=10x$(python3 -c "import math;print(math.ceil($dur/10))")" -frames:v 1 "$out/contact.png" && say INFO "contact sheet: $out/contact.png"
exit $fail
