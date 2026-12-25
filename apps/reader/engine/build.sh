#!/usr/bin/env bash
# Builds reader.wasm, reader.js and the assets from Darkline's own reading engine, with only the wrapper in source/.
# Needs git, python3, rustup, wasm-bindgen 0.2.130 and binaryen's wasm-opt 134. Run it only to move to a newer Darkline.
set -euo pipefail

DARKLINE=3ae4ff7ee2cbb5ddaadd4283a3cd4f260ec99799
here=$(cd "$(dirname "$0")" && pwd)
work=${WORK:-$(mktemp -d)}

if [ ! -d "$work/darkline" ]; then
  git init -q "$work/darkline"
  git -C "$work/darkline" fetch -q --depth 1 https://github.com/anomalyco/darkline "$DARKLINE"
  git -C "$work/darkline" checkout -q FETCH_HEAD
fi
cd "$work/darkline"
git checkout -q -- Cargo.toml
mkdir -p crates/kipi-reader/src
cp "$here/source/Cargo.toml" crates/kipi-reader/
cp "$here/source/lib.rs" crates/kipi-reader/src/
python3 - <<'PY'
import pathlib
root = pathlib.Path("Cargo.toml")
text = root.read_text().replace('members = [', 'members = ["crates/kipi-reader", ', 1)
text += '\n[profile.kipi]\ninherits = "release"\nopt-level = "s"\ncodegen-units = 1\nlto = "fat"\npanic = "abort"\n'
root.write_text(text)
PY

# 80 MB at most, whatever a file unpacks to: past it the engine stops, and only that file goes unread. A Worker has 128.
RUSTFLAGS='-C target-feature=+simd128 --cfg getrandom_backend="wasm_js" -C link-arg=--max-memory=83886080' \
  cargo build -q -p kipi-reader --profile kipi --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir "$work/out" --out-name reader \
  target/wasm32-unknown-unknown/kipi/kipi_reader.wasm
wasm-opt -Oz --strip-debug --strip-producers --enable-simd --enable-bulk-memory --enable-bulk-memory-opt \
  --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals --enable-reference-types \
  --enable-multivalue --enable-exception-handling "$work/out/reader_bg.wasm" -o "$here/reader.wasm"

# Never compiled from bytes or fetched here, so the loader that would do either goes. `fresh` starts the engine over:
# each file is read in memory of its own.
python3 - "$work/out" "$here" <<'PY'
import pathlib, struct, sys
out, here = map(pathlib.Path, sys.argv[1:])
glue = (out / "reader.js").read_text()
start, end = glue.index("async function __wbg_load"), glue.index("function initSync(")
glue = glue[:start] + glue[end:]
glue = glue[: glue.index("async function __wbg_init(")]
glue += "export function fresh(module) {\n    wasm = undefined;\n    initSync({ module });\n}\n"
(here / "reader.js").write_text(glue)
names = "Sans SansBold SansItalic SansBoldItalic Fixed FixedBold FixedItalic FixedBoldItalic Serif SerifBold SerifItalic SerifBoldItalic Dingbats Symbol"
fonts = [pathlib.Path(f"vendor/hayro-font/assets/Foxit{name}.pfb").read_bytes() for name in names.split()]
assets = here.parent / "assets"
(assets / "fonts.bin").write_bytes(b"DLF1" + b"".join(struct.pack("<I", len(f)) for f in fonts) + b"".join(fonts))
(assets / "cmaps.bin").write_bytes(pathlib.Path("vendor/hayro-cmap/assets/cmaps.brotli").read_bytes())
PY
cp LICENSE-MIT "$here/LICENSE-darkline"
cp vendor/hayro-font/assets/LICENSE_FOXIT "$here/../assets/LICENSE_FOXIT"
cp vendor/hayro-cmap/assets/LICENSE.txt "$here/../assets/LICENSE_CMAPS"
