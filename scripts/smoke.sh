#!/usr/bin/env bash
# 端到端冒烟：起调度台 → 模拟工具挂死 → 确认台账标记 hung → 下发 abort → 人应答回流 nudge
set -euo pipefail
cd "$(dirname "$0")/.."

DATA=$(mktemp -d)
PORT=${PORT:-7799}
SUPERVISOR_DATA="$DATA" SUPERVISOR_PORT="$PORT" SUPERVISOR_HUNG_MS=2000 SUPERVISOR_TICK_MS=500 \
  node src/index.js serve >"$DATA/serve.log" 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null || true' EXIT
sleep 1

curl -sf -X POST "http://127.0.0.1:$PORT/api/report" -H "content-type: application/json" \
  -d '{"name":"muse-spark-1.3","event":"tool_start","toolName":"bash","cwd":"/mnt/shared/agentline","agent":"pi"}' >/dev/null
sleep 3

echo "=== status ==="
SUPERVISOR_DATA="$DATA" node src/index.js status
echo "=== task ==="
SUPERVISOR_DATA="$DATA" node src/index.js task muse-spark-1.3 | grep -E '"(state|kind|question|attempts)"'
echo "=== abort ==="
curl -sf -X POST "http://127.0.0.1:$PORT/api/tasks/muse-spark-1.3/abort"; echo
curl -sf "http://127.0.0.1:$PORT/api/commands?name=muse-spark-1.3"; echo
echo "=== 人应答回流 ==="
curl -sf -X POST "http://127.0.0.1:$PORT/api/tasks/muse-spark-1.3/answer" \
  -H "content-type: application/json" -d '{"body":"先别删，等我看完"}'; echo
curl -sf "http://127.0.0.1:$PORT/api/commands?name=muse-spark-1.3"; echo
echo "=== log ==="
cat "$DATA/serve.log"
