#!/usr/bin/env bash
# Fallback SFX starter kit, built from filtered noise with ffmpeg (no tones, no chimes).
# Used ONLY when the user supplies no sound effects. The user's own SFX always win.
# usage: make_sfx_kit.sh <out_dir>
set -euo pipefail
out="${1:?out dir}"; mkdir -p "$out"
ff() { ffmpeg -v error -y "$@"; }
m() { python3 -c "print('%.3f' % ($1))"; }

# whoosh: band-passed noise swelling and falling, with a frequency sweep feel (3 takes)
for i in 1 2 3; do
  d=$(m "0.32 + 0.06*$i")
  f=$((1800 + 500*i))
  ff -f lavfi -i "anoisesrc=d=$d:c=pink:seed=$((11*i)):a=0.9" \
     -af "bandpass=f=$f:width_type=o:w=2.2,afade=t=in:st=0:d=$(m "$d*0.55"):curve=exp,afade=t=out:st=$(m "$d*0.55"):d=$(m "$d*0.45"):curve=log,volume=6dB,alimiter=limit=0.89" \
     -ar 44100 -ac 2 "$out/whoosh_$i.wav"
done
# swish: short, brighter, quieter (text shine / small elements)
for i in 1 2; do
  ff -f lavfi -i "anoisesrc=d=0.22:c=white:seed=$((23*i)):a=0.6" \
     -af "highpass=f=3500,afade=t=in:st=0:d=0.09,afade=t=out:st=0.09:d=0.13,alimiter=limit=0.7" \
     -ar 44100 -ac 2 "$out/swish_$i.wav"
done
# pop: very short low-mid thump with fast decay (object lands)
for i in 1 2 3; do
  ff -f lavfi -i "anoisesrc=d=0.09:c=brown:seed=$((31*i)):a=1" \
     -af "lowpass=f=$((900+250*i)),afade=t=out:st=0.005:d=0.08:curve=exp,volume=10dB,alimiter=limit=0.89" \
     -ar 44100 -ac 2 "$out/pop_$i.wav"
done
# click: tiny bright transient (diagram step, highlight)
for i in 1 2; do
  ff -f lavfi -i "anoisesrc=d=0.03:c=white:seed=$((41*i)):a=0.8" \
     -af "highpass=f=2500,afade=t=out:st=0.002:d=0.026:curve=exp,alimiter=limit=0.7" \
     -ar 44100 -ac 2 "$out/click_$i.wav"
done
# impact: whoosh build into a low hit (big number stamp) – payoff only
ff -f lavfi -i "anoisesrc=d=0.6:c=brown:seed=77:a=1" \
   -af "lowpass=f=260,afade=t=in:st=0:d=0.02,afade=t=out:st=0.05:d=0.55:curve=exp,volume=14dB,alimiter=limit=0.89" \
   -ar 44100 -ac 2 "$out/impact_1.wav"
ff -f lavfi -i "anoisesrc=d=0.5:c=pink:seed=78:a=1" \
   -af "lowpass=f=420,afade=t=in:st=0:d=0.01,afade=t=out:st=0.04:d=0.45:curve=exp,volume=12dB,alimiter=limit=0.89" \
   -ar 44100 -ac 2 "$out/impact_2.wav"
ls "$out"
