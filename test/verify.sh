#!/bin/zsh
# Proof (Ghostscript through the coated profile) and structure (macOS engine) checks: JS output vs originals,
# with the Python reference as a baseline. Writes PNGs to test/out/v/.
R=${RENDER_PAGES:?path to a PDF-to-PNG renderer using the macOS engine}
PROF="$PWD/src/profiles/coated.icc"; mkdir -p test/out/v; n=0
while IFS= read -r f; do n=$((n+1)); k=$(printf %02d $n)
  r=$(case "$f" in *A0*|*Swiss*) echo 12;; *) echo 30;; esac)
  gs -q -dSAFER -dBATCH -dNOPAUSE -sDEVICE=png16m -r$r -o "test/out/v/${k}o%02d.png" "$f"
  for t in conv ref; do gs -q -dSAFER --permit-file-read="$PWD/src/profiles/" -dBATCH -dNOPAUSE -sDEVICE=png16m -r$r -sDefaultCMYKProfile="$PROF" -o "test/out/v/${k}${t}%02d.png" "test/out/$t/$k.pdf"; done
  $R "$f" "test/out/v/${k}mo" 600; $R "test/out/conv/$k.pdf" "test/out/v/${k}mc" 600
done < test/corpus.local.txt
