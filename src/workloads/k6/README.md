# k6 workloads

`s01.js`–`s08.js` implement the [published scenarios, schedules and seeds](../../benchmark/workloads/). S08 runs separate lifecycle-mix and location streams during warm-up and scoring. Workers share ride IDs through Redis queues scoped to `RUN_ID`.

S03–S07 use a separate reporting cohort. During reset, the operator installs each reporter in identity and driver storage with a shared driver ID. These reporters start outside the spatial index. Setup logs them in, and their first position makes them visible to geographic searches. The default four reporters and any explicit `COHORT_DRIVERS` count use the same convention. S08 registers its own pair and updates the driver's availability through the gateway in setup.

The location reporting clock uses synthetic milliseconds after the scenario start. Iteration i uses 1 + i during warm-up and 1001 + i during measurement. At the last S08 boundary this gives 23,501 ms, within the 60-second freshness window. An HTTP 202 acknowledges receipt. Redis can ignore a late sample. The service exposes both dispositions in counters and spans.

Each stream stops scheduling new iterations at its declared boundary. Current iterations have 15 seconds to finish, or 60 seconds for matching workflows. These allowances leave the measured window and the separate drain unchanged. S04 and S05 report settled, assigned and unassigned requests separately. Both keep warm-up pickups in cells 360–390 and measured pickups in cells 0–300, including possible final arrivals. These scenarios retain assignments, so reusing the same pickups at the phase boundary would concentrate demand on drivers already reserved. S04 requires assignment for every request. S05 also permits a settled request with no assignment under the configured offer policy.

| S08 queue | Overflow behavior |
|---|---|
| Accepted or started rides | Retain unfinished rides and invalidate the run. |
| Completed rides | Keep the newest 256 rating candidates. Ratings consume the oldest retained candidate. |

`make test-workloads` checks both location schedules, grace periods, scored authorization failures, run duration, queue policy across five seeds and the k6 Redis adapter.
