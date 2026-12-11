# Initial state

`fixtures-v1` and `fixtures-v2` share one seed. PostgreSQL and MySQL seed files are grouped by datastore owner. MongoDB recreates the notification collections. Redis uses the Kyiv grid and the scenario’s `DOMAIN_START_AT`.

| Seed | IDs |
|---|---|
| Passenger, payment method, fare estimate | `psg_1001`, `pm_1001`, `fare_1001` |
| Available drivers | `drv_0001`–`drv_0400`, `drv_1001` |
| Admin | `adm_local1` |

For S03–S07 the reset procedure also creates matched identity and driver records for the location stream (`drv_reporter0001` onward, four by default). Each uses the local demo driver credential. These records are independent of the 401 initial positions. The first location report inserts the new point. The reset helper generates only synthetic identifiers from the cohort size. See `src/scripts/deploy/fixtures.py` and `src/scripts/common/fixtures.sh`.

Scenarios reset automatically. To replace data in a running stack, use `make reset TOPOLOGY=v1` or `make reset TOPOLOGY=v2`. For Kubernetes use `make reset ENV=k8s`. The cluster supplies the topology.

After editing seed files, refresh their checksums from the repository root.

```sh
python3 -m src.scripts.deploy.fixtures checksums
```
