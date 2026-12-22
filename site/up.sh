#!/bin/bash
# start the local test servers (emulator + static site)
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../emulator" && { setsid nohup jre/bin/java -Xmx1g -jar db.jar --host 127.0.0.1 --port 9123 > db.log 2>&1 & echo $! > db.pid; }
cd "$here" && { setsid nohup node tests/serve.cjs > ../logs/serve.log 2>&1 & echo $! > ../logs/serve.pid; }
# without the rules everything is allowed, so insist on them
for i in $(seq 20); do
  sleep 1
  curl -s -X PUT -H "Authorization: Bearer owner" --data-binary @database.rules.json "http://127.0.0.1:9123/.settings/rules.json?ns=demo" | grep -q ok && echo "ready, rules loaded" && exit
done
echo "RULES NOT LOADED"; exit 1
