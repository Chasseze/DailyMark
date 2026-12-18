#!/usr/bin/env bash
# Run the editor on the disposable Linux runner, bound to loopback only.
set -euo pipefail
cd "${RUNNER_TEMP:?}"
curlbin=(curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 --max-time 240)
echo "Fetching the pinned llama.cpp CPU runtime"
"${curlbin[@]}" https://github.com/ggml-org/llama.cpp/releases/download/b6999/llama-b6999-bin-ubuntu-x64.zip -o runtime.zip
echo "85315fdad3ba41ce32283e05030ae3b1f9537ffe25a891ff46fc14e4ccff3020  runtime.zip" | sha256sum --check
unzip -qo runtime.zip -d runtime
server=$(find runtime -name llama-server -type f -print -quit)
test -x "$server"
repo=unsloth/Qwen3-4B-Instruct-2507-GGUF
file=Qwen3-4B-Instruct-2507-Q4_K_M.gguf
echo "Fetching the Qwen3 model"
"${curlbin[@]}" "https://huggingface.co/api/models/$repo?blobs=true" -o metadata.json
revision=$(jq -er '.sha' metadata.json)
digest=$(jq -er --arg file "$file" '.siblings[] | select(.rfilename==$file) | .lfs.sha256' metadata.json)
[[ $revision =~ ^[0-9a-f]{40}$ && $digest =~ ^[0-9a-f]{64}$ ]]
echo "::notice::Model $revision $digest"
"${curlbin[@]}" "https://huggingface.co/$repo/resolve/$revision/$file" -o model.gguf
echo "$digest  model.gguf" | sha256sum --check
export LD_LIBRARY_PATH="$(dirname "$server")"
"$server" -m model.gguf --host 127.0.0.1 --port 8912 -c 12288 -np 1 -t 4 >editor.log 2>&1 &
for i in {1..60}; do
  if curl -fs http://127.0.0.1:8912/health >/dev/null; then exit 0; fi
  sleep 1
done
tail -15 editor.log
exit 1
