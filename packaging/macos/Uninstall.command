#!/bin/bash
set -eu
base="$(cd -P -- "$(dirname "$0")" && pwd)"
exec /bin/bash "$base/Install.command" uninstall
