#!/usr/bin/env sh
# 薄包装：真正的逻辑在 install.mjs（Windows / Linux 共用一套实现）
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$DIR/install.mjs" install "$@"
