# Optional diagnostics

Both the site operator and the artist must opt in. The regular `npm run build` and
`npm run deploy` produce a static app without the reporting endpoint or control.
The diagnostics build posts only to its own origin at `/api/diagnostics`.

## What is collected

**Off** is the initial setting. The choice lives in browser storage, separately from the artwork.
Turning it off clears the recent action list and stops future reports. Existing aggregates expire
through daily cleanup. The browser sends no cookies or referrer with a report.

**Errors only** covers uncaught exceptions, unhandled promise rejections, failed autosave encoding,
writing and startup recovery, blank-layer detection and failed canvas storage probes. The payload
contains the bundle identifier, exception class, up to four line and column pairs from that bundle,
browser and OS families and major versions, document dimensions, layer count, tool, brush and up to
five recent action categories. Device detection is approximate, particularly on iPads using desktop
browsing. There are no user IDs, artwork, names, clipboard data, arbitrary strings or raw stacks.
Cloudflare receives standard network information when handling requests. The Worker does not copy
IP addresses or request headers into D1.

**Errors and slow redraws** adds coarse timing ranges for ordinary screen composites taking at least
100 ms. These measure JavaScript time through the drawing call. GPU completion and browser tab kills
cannot be diagnosed reliably here.

Reports are best effort. A page sends each category, exception class and top frame once, up to ten
reports per load. There is no offline queue. The Worker checks origin, size, content type and field
values. A shared limit of 60 submissions per minute per Cloudflare location bounds bursts. The
endpoint is public, so treat counts as signals that may include fabricated submissions.

## Host the optional build

1. Sign in with `npx wrangler login` and create a database with
   `npx wrangler d1 create slop-paint-diagnostics`.
2. Copy `wrangler.diagnostics.example.jsonc` to `wrangler.diagnostics.local.jsonc`. Set the
   Worker name, D1 database name and ID for your account. Keep the local file out of Git.
3. Initialize the table with
   `npx wrangler d1 execute DB --config wrangler.diagnostics.local.jsonc --remote --file worker/schema.sql`.
4. Run `npm run deploy:diagnostics` for every release on that site. This builds in diagnostics
   mode and deploys assets, the ingestion Worker and the daily cleanup trigger. Worker and D1 usage
   count toward your Cloudflare quotas. Switching back to a static deployment also requires
   removing any remaining scheduled trigger and handling retained data in D1.

## Private dashboard

Run `npm run diagnostics` from the project directory with Wrangler access to your database.
The dashboard opens in your browser. Leave Terminal running and click **Refresh** to fetch
current reports without losing your search or status filter. Press **Ctrl+C** to stop the server.
It listens only on 127.0.0.1. Keep the temporary link private.

Use `npm run diagnostics -- --no-open` to print the link without opening a browser, or
`npm run diagnostics -- --snapshot` to save a standalone copy to `test-results/diagnostics.html`
and exit. Local snapshots are outside the server cleanup process. Keep them private and delete
them when finished.

The latest 500 groups prioritize open issues. Counts reflect reports received, not unique artists.
The dashboard shows the latest example per group. Use `npm run diagnostics -- resolve 12` or
`npm run diagnostics -- reopen 12` with the current dashboard ID. Another occurrence reopens a
resolved group. Group IDs can change as old rows expire. No dashboard or database read API is
served by the Worker.

D1 keeps a count and the latest sample per UTC day, build, category, exception class and top frame.
The daily job at 03:10 UTC removes buckets dated 30 or more days ago. To interpret a frame, open
the matching built `assets/index-<build>.js` in developer tools at the recorded line and column.
Keep release bundles privately if you need to investigate older reports.

## Local verification

Run `npm run build:diagnostics`. Initialize the schema as above with `--local` in place of
`--remote`, then run
`npx wrangler dev --config wrangler.diagnostics.local.jsonc --local --ip 127.0.0.1 --port 8799 --test-scheduled`.
In another terminal run `node tools/diagnostics-smoke.mjs` and `npm run diagnostics -- --local`.
The smoke test submits synthetic errors to the local emulator only.
