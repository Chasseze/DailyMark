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
revision=a06e946bb6b655725eafa393f4a9745d460374c9
digest=3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597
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
