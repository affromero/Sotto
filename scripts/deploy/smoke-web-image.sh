#!/usr/bin/env bash
set -euo pipefail

image="${1:?Usage: smoke-web-image.sh IMAGE}"
bash "$(dirname "${BASH_SOURCE[0]}")/checks/runtime-user.sh" "$image" "${2:-1001}"
bash "$(dirname "${BASH_SOURCE[0]}")/checks/native-runtime.sh" "$image" musl
docker run --rm -i --network none --entrypoint node "$image" \
  < "$(dirname "${BASH_SOURCE[0]}")/checks/pdf-input.cjs"
suffix="sotto-web-smoke-$$"
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then docker logs "${suffix}-web" >&2 || true; fi
  docker rm -f "${suffix}-web" "${suffix}-redis" "${suffix}-postgres" >/dev/null 2>&1 || true
  docker network rm "$suffix" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create --internal "$suffix" >/dev/null
docker run -d --name "${suffix}-redis" --network "$suffix" --network-alias redis redis:7-alpine >/dev/null
docker run -d --name "${suffix}-postgres" --network "$suffix" --network-alias postgres \
  -e POSTGRES_PASSWORD=smoke -e POSTGRES_DB=sotto pgvector/pgvector:pg17 >/dev/null
ready=false
for attempt in $(seq 1 60); do
  if docker exec "${suffix}-postgres" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
if [ "$ready" != true ]; then echo "Smoke PostgreSQL did not become ready" >&2; exit 1; fi
# Load the image's committed schema into the disposable database before auth runs.
docker run --rm --network none --entrypoint node "$image" -e '
  const fs = require("node:fs");
  for (const migration of fs.readdirSync("prisma/migrations").sort()) {
    const path = "prisma/migrations/" + migration + "/migration.sql";
    if (fs.existsSync(path)) process.stdout.write(fs.readFileSync(path, "utf8") + "\n");
  }
' | docker exec -i "${suffix}-postgres" psql -U postgres -d sotto -v ON_ERROR_STOP=1 >/dev/null
# No image is built for this address, so an answer fixed at build time fails below.
address=https://smoke.example.com
docker run -d --name "${suffix}-web" --network "$suffix" \
  -e DATABASE_URL=postgresql://postgres:smoke@postgres:5432/sotto \
  -e REDIS_URL=redis://redis:6379 \
  -e NEXTAUTH_SECRET=smoke-secret-used-only-in-isolated-tests \
  -e AUTH_TRUST_HOST=true \
  -e NEXT_PUBLIC_APP_URL="$address" \
  -e BYOK_ENCRYPTION_KEY=00000000000000000000000000000000 \
  "$image" >/dev/null
expected=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
for attempt in $(seq 1 60); do
  if docker exec "${suffix}-web" node -e '
    fetch("http://127.0.0.1:3000/api/v1/health").then(async response => {
      const body = await response.json();
      if (!response.ok || body.status !== "healthy" || body.version !== process.argv[1]) process.exit(1);
      console.log("Standalone web, Prisma database query and Redis health passed: " + body.version);
    }).catch(() => process.exit(1));
  ' "$expected"; then
    docker exec "${suffix}-web" node --input-type=module -e '
      import assert from "node:assert/strict";
      const url = "http://127.0.0.1:3000/.well-known/apple-app-site-association";
      for (const method of ["GET", "HEAD"]) {
        const response = await fetch(url, { method, redirect: "error" });
        assert.equal(response.status, 200, `${method} Apple association status`);
        assert.match(response.headers.get("content-type") || "", /^application\/json(?:;|$)/i);
        if (method === "HEAD") {
          assert.equal(await response.text(), "", "Apple association HEAD body");
          continue;
        }
        assert.deepEqual(await response.json(), {
          applinks: { details: [{
            appIDs: ["2HVQQ4W769.fm.sotto.app"],
            components: [{ "/": "/play/join" }],
          }] },
        });
      }
      console.log("Unauthenticated Apple invitation association GET and HEAD passed");
    '
    docker exec "${suffix}-web" node --input-type=module -e '
      import assert from "node:assert/strict";
      const address = process.argv[1];
      const read = async (path) => {
        const response = await fetch("http://127.0.0.1:3000" + path, { redirect: "error" });
        assert.equal(response.status, 200, path);
        return response.text();
      };
      for (const page of ["/about", "/terms", "/privacy", "/support"]) {
        const [head] = (await read(page)).split("</head>");
        assert.ok(head.includes(`<link rel="canonical" href="${address}${page}"/>`), `${page} canonical`);
      }
      assert.ok((await read("/robots.txt")).includes(`Sitemap: ${address}/sitemap.xml`), "robots.txt");
      assert.ok((await read("/sitemap.xml")).includes(`<loc>${address}/about</loc>`), "sitemap.xml");
      console.log("Public pages, robots.txt and sitemap.xml use the running address");
    ' "$address"
    exit 0
  fi
  sleep 2
done
echo "Web image did not pass its database, Redis and release health checks" >&2
exit 1
