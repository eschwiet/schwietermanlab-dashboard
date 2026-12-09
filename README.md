# Schwieterman Lab HPCC dashboard

The dashboard charts allocated CPUs, running jobs, and queued jobs for the `schwietermanlab` partition over a rolling 72-hour window. It reads [UCR's public Grafana](https://data.hpcc.ucr.edu/public-dashboards/68d2e4f765fd4bcc825f3e7fb423eb3f), without HPCC credentials. The chart leaves gaps where Grafana returns no samples.

The dashed line marks a 640-core partition capacity, inferred from matching allocation and utilization samples (for example, 498 ÷ 0.778125 = 640). This capacity is separate from Slurm's account-wide quota. The 1-hour, 1-day, and 1-week averages divide the mean of observed five-minute core counts by 640 and report sample coverage. A window shows “Building history” until the archive reaches its start. These are scheduler allocations, which can differ from measured CPU activity.

## Deploy from a public GitHub repository

1. Create a public GitHub repository, such as `schwietermanlab-dashboard`. Put `worker.mjs`, `wrangler.jsonc`, the `public/` directory, `.gitignore`, and this README at its root. No credentials, Grafana data dumps, or HPCC terminal transcripts are needed.
2. In [Cloudflare Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages), select **Create application** and connect GitHub. Grant the integration access to this repository and choose it with `main` as the production branch.
3. Use the Worker name `schwietermanlab-dashboard` to match `wrangler.jsonc`. Leave the build command empty and use `npx wrangler deploy` as the deploy command. Select **Deploy**. The default `workers.dev` URL is sufficient, with no purchased domain or database.
4. Verify the deployed home page in a signed-out browser. Check that the three charts load, then open `/usage.json` on the same host and check that it returns `start`, `end`, and `series`. Link to the deployed URL from Google Sites if desired.

### Retained CPU history

The `CPU_HISTORY` KV binding in `wrangler.jsonc` uses Cloudflare's automatic provisioning on the first deploy. After the first deploy, verify the binding in the Worker dashboard. If you prefer to use an existing namespace, add its ID to the binding before deploying.

The hourly trigger in `wrangler.jsonc` writes up to 24 times a day and retains a little more than seven days of CPU samples. It seeds from the available 72-hour public window and backfills gaps within that window when it can. Expect roughly four additional days for a full week after the first successful seed. [Automatic resource provisioning](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning) · [KV free limits](https://developers.cloudflare.com/kv/platform/limits/)

The Worker fetches the public panels only when there is a viewer request and its edge cache needs refreshing. The browser checks on page load and approximately every five minutes while open. The Worker caches results per Cloudflare data center for five minutes of freshness. During an outage it can reuse data fetched within the last hour and marks it stale. The public JSON exposes only timestamps and aggregate values for the lab partition.

## Local preview

From this folder, run `node preview.mjs` and open [localhost:8765](http://127.0.0.1:8765/). The preview needs Node.js but no npm install. Keep the process running while using the preview. It uses the same Worker code and saves local CPU history to the ignored `.preview/` folder. The old Python server is a live-feed-only fallback.

The Workers Free plan is the suggested starting point. See [Cloudflare pricing and limits](https://developers.cloudflare.com/workers/platform/pricing/). If the Free limits are reached, the live route can fail until usage resets. For any future private HPCC integration, keep the private data and credentials out of this public repository and behind their own access policy.
