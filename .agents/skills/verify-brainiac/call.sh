#!/usr/bin/env bash
# Calls one Brainiac MCP tool on a local server as a fixture account's agent, the way a connected Claude would, and
# prints the tool's answer (its JSON text, or "ERROR: <text>" with exit 1 when the tool refused).
#
#   .agents/skills/verify-brainiac/call.sh <tool> '<json arguments>' [dev:token flags]
#   .agents/skills/verify-brainiac/call.sh search '{"text":"IELTS"}' --as verify-1
#   .agents/skills/verify-brainiac/call.sh update '{"id":"...","rev":3,"set":{"title_short":"x"}}' --as verify-1 --level write --hold 0
#
# Flags after the arguments go to `vp run dev:token` (--as, --level, --sensitive, --hold). Without --as it is the
# default fixture account, shared with anyone else using this server. BRAINIAC_PORT picks the server (default 1341);
# STAGE picks `standalone` (default) or `local` (`vp run dev`). The first call for an account seeds its record.
set -euo pipefail
cd "$(dirname "$0")/../../.."

tool=${1:?usage: call.sh <tool> '<json arguments>' [--as tag] [--level ...]}
args=${2:-'{}'}
shift $(($# < 2 ? $# : 2))
stage=${STAGE:-standalone}
if [[ $stage == local ]]; then port=${BRAINIAC_PORT:-1337}; else port=${BRAINIAC_PORT:-1341}; fi

token=$(node scripts/dev-auth.ts token --stage "$stage" "$@" 2>/dev/null |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).access_token))')

body=$(node -e 'process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:process.argv[1],arguments:JSON.parse(process.argv[2])}}))' "$tool" "$args")

curl -sS "http://localhost:$port/mcp" \
  -H "authorization: Bearer $token" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d "$body" |
  node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const lines = s.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5));
      const msg = JSON.parse(lines.length ? lines.at(-1) : s);
      if (msg.error) { console.error("ERROR: " + JSON.stringify(msg.error)); process.exit(1); }
      const text = msg.result?.content?.[0]?.text ?? JSON.stringify(msg.result);
      if (msg.result?.isError) { console.error("ERROR: " + text); process.exit(1); }
      try { console.log(JSON.stringify(JSON.parse(text), null, 2)); } catch { console.log(text); }
    });'
