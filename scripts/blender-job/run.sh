#!/usr/bin/env bash
# One Blender job inside a Vercel Sandbox: install the Droid CLI if needed, then
# run `droid exec` on job/prompt.md. The app polls job/status.py for progress.
set -uo pipefail
# The app starts this in the sandbox's default working directory, where it wrote the job files.
ROOT="${JOB_ROOT:-$PWD}"
cd "$ROOT"
mkdir -p out job
export PATH="$HOME/.local/bin:$PATH"
export FACTORY_DROID_AUTO_UPDATE_ENABLED=false

note() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*" >> job/progress.log; }
finish() {
  echo "$1" > job/exit-code
  note "Finished with exit code $1."
  exit "$1"
}

if ! command -v blender >/dev/null 2>&1; then
  note "Blender is not installed in this sandbox. Boot from a snapshot that has it."
  finish 3
fi
note "$(blender --version 2>/dev/null | head -n 1)"

if ! command -v droid >/dev/null 2>&1; then
  note "Installing the Droid CLI."
  if ! curl -fsSL https://app.factory.ai/cli | sh >> job/setup.log 2>&1; then
    note "Droid CLI install failed. See job/setup.log."
    finish 4
  fi
fi
note "Droid CLI $(droid --version 2>/dev/null | head -n 1)"

args=(exec --auto high -o stream-json --cwd "$ROOT" -f job/prompt.md)
if [ -n "${BLENDER_DROID_MODEL:-}" ]; then
  args+=(-m "$BLENDER_DROID_MODEL")
fi
note "Droid started."
droid "${args[@]}" > job/droid.jsonl 2> job/droid.err
finish $?
