#!/usr/bin/env bash
# Linux Docker runner. No published ports, app volumes, credentials on argv or persistent test data.
set -euo pipefail
suffix="$(openssl rand -hex 6)"
pg="twiggy-pg-$suffix"
web="twiggy-web-$suffix"
image="twiggy-smoke:$suffix"
cleanup() {
  docker rm -fv "$web" "$pg" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker build -t "$image" .
POSTGRES_PASSWORD="$(openssl rand -hex 32)"
export POSTGRES_PASSWORD
export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1:5432/postgres"
docker run -d --name "$pg" -e POSTGRES_PASSWORD postgres:18-bookworm >/dev/null
for i in {1..45}; do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres
# Sharing the disposable DB network namespace permits loopback-only development DB transport.
# The separate TLS gate exercises strict verification; this is not a hosted ingress test.
docker run --rm -i "$image" node --input-type=module <<'NODE'
import { existsSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
assert.deepEqual(readdirSync('data'), []);
for (const path of ['.env', '.local', '.git']) assert.equal(existsSync(path), false);
NODE
docker run --rm --network "container:$pg" -e DATABASE_URL "$image" npm run db:bootstrap
docker run -d --name "$web" --network "container:$pg" -e DATABASE_URL -e PORT=3000 \
  -e PUBLIC_ORIGIN=https://127.0.0.1 -e TRUSTED_PROXY=127.0.0.1 "$image" >/dev/null
docker exec -i "$web" node --input-type=module <<'NODE'
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
function probe(path, body) {
  return new Promise((resolve,reject)=>{
    const q=request({host:'127.0.0.1',port:3000,path,method:body?'POST':'GET',
      headers:{host:'127.0.0.1','x-forwarded-proto':'https','content-type':'application/json'}},res=>{
        res.resume();
        resolve(res.statusCode);
      });
    q.setTimeout(5000, () => q.destroy(new Error('Smoke probe timed out')));
    q.on('error',reject);
    q.end(body);
  });
}
for(let i=0;i<30;i++){
  if(await probe('/readyz').catch(()=>0)===200) break;
  await delay(1000);
}
assert.equal(await probe('/healthz'),200);
assert.equal(await probe('/readyz'),200);
assert.equal(await probe('/mcp','{}'),401);
assert.equal(await probe('/api/eval/token',JSON.stringify({diet:'veg',city:'Delhi',allergens:[]})),200);
NODE
docker run --rm --network "container:$pg" -e DATABASE_URL "$image" node dist/db/cli.js cleanup
