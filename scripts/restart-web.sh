#!/usr/bin/env bash
# dsh-docker 生效重启 + 验证脚本。
#
# 为什么需要它：dsh-docker 是 bundle 插件，层栈在 web boot 时读取，
# 必须重启 web 生效。且 DSH 的 agent bash 沙箱（bwrap --ro-bind / /
# --die-with-parent）里无法安全重启——重启必须在本机普通 shell 执行。
#
# 用法：bash /home/oyx/.dsh/remote-workspaces/120.26.244.250-root-22/proj-2a719436/dsh-docker/scripts/restart-web.sh
set -u

WS="/home/oyx/.dsh/remote-workspaces/120.26.244.250-root-22/proj-2a719436"
VERIFY="$WS/dsh-docker/verify-after-restart.txt"
LOG="/tmp/dsh-web.log"
NODE_BIN="/home/oyx/tools/node-v23.1.0-linux-x64/bin"
DSH_BIN="$NODE_BIN/dsh"
OLD_PID=$(pgrep -f "node .*bin/dsh web" | head -1 || true)

echo "== dsh-docker restart ==" | tee "$VERIFY"
date >> "$VERIFY"

if [ -n "$OLD_PID" ]; then
  echo "killing old web pid $OLD_PID" | tee -a "$VERIFY"
  kill "$OLD_PID"
  for i in $(seq 1 20); do
    kill -0 "$OLD_PID" 2>/dev/null || break
    sleep 0.5
  done
  kill -9 "$OLD_PID" 2>/dev/null || true
else
  echo "no running dsh web found" | tee -a "$VERIFY"
fi

sleep 1
export HOME="/home/oyx"
export PATH="$NODE_BIN:$PATH"
cd "$HOME"
nohup node "$DSH_BIN" web > "$LOG" 2>&1 &
NEW_PID=$!
echo "relaunched web pid $NEW_PID (log: $LOG)" | tee -a "$VERIFY"

# 等待端口就绪
UP=""
for i in $(seq 1 60); do
  if curl -sf -o /dev/null http://127.0.0.1:3080/ 2>/dev/null; then
    UP="yes"
    break
  fi
  sleep 1
done
if [ -z "$UP" ]; then
  echo "FAIL: web did not come up within 60s — see $LOG" | tee -a "$VERIFY"
  exit 1
fi
echo "web is up" | tee -a "$VERIFY"

echo "--- boot log errors ---" | tee -a "$VERIFY"
grep -iE "plugin tree failed to load|dsh-docker.*(error|fail)" "$LOG" | tail -5 >> "$VERIFY" || echo "(none)" >> "$VERIFY"

echo "--- client bundle ---" | tee -a "$VERIFY"
curl -s -o /dev/null -w "GET /plugins/dsh-docker/client.js → %{http_code} %{content_type}\n" http://127.0.0.1:3080/plugins/dsh-docker/client.js | tee -a "$VERIFY"
curl -s http://127.0.0.1:3080/plugins/dsh-docker/client.js | head -c 120 >> "$VERIFY"; echo >> "$VERIFY"

echo "--- boot entries contain dsh-docker? ---" | tee -a "$VERIFY"
curl -s http://127.0.0.1:3080/ | grep -o '"id":"dsh-docker"[^}]*}' | head -1 >> "$VERIFY" || echo "(no dsh-docker boot entry)" >> "$VERIFY"

echo "--- API: machines ---" | tee -a "$VERIFY"
curl -s "http://127.0.0.1:3080/dsh-docker/api/machines" | head -c 400 >> "$VERIFY"; echo >> "$VERIFY"

echo "--- API: containers (auto) ---" | tee -a "$VERIFY"
curl -s "http://127.0.0.1:3080/dsh-docker/api/containers?all=1" | head -c 600 >> "$VERIFY"; echo >> "$VERIFY"

echo "--- API: containers (local) ---" | tee -a "$VERIFY"
curl -s "http://127.0.0.1:3080/dsh-docker/api/containers?all=1&machine=local" | head -c 400 >> "$VERIFY"; echo >> "$VERIFY"

echo "DONE — verify details in $VERIFY" | tee -a "$VERIFY"
