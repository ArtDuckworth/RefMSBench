# Product UI browser tests

Install the pinned tools and Chromium:

```sh
npm ci --prefix tools/command-centre
(cd tools/command-centre && npx playwright install chromium)
```

## Mocked gateway

Check a production UI image for role handling, failed requests, accessibility and mobile reflow. Repeat for each product UI.

```sh
make build UI=driver-ui
node tools/product-ui-tests/run.mjs driver-ui
```

## Live gateway

Use a disposable v2 stack with client offers and wall-clock time. Reset replaces domain data. The suite completes and rates rides, verifies payment and checks new-passenger setup.

```sh
RUN_ID=ui-proof OFFER_MODE=client make up PROFILE=uis TOPOLOGY=v2
RUN_ID=ui-proof OFFER_MODE=client make reset PROFILE=uis TOPOLOGY=v2
make health PROFILE=uis TOPOLOGY=v2
UI_PROOF_OUT=/tmp/refmsbench-ui-proof node tools/product-ui-tests/live.mjs
make down TOPOLOGY=v2
```

`UI_PROOF_OUT` stores screenshots and `proof.json`. Every captured state gets an axe and 320-pixel overflow check.

| Setting | Purpose |
|---|---|
| `USER_UI_URL`, `DRIVER_UI_URL`, `ADMIN_UI_URL` | Override app addresses |
| `CC_BROWSER_CHANNEL=chrome` or `UI_TEST_BROWSER_EXECUTABLE` | Select a browser |
| `UI_TEST_BROWSER_ARGS`, `UI_TEST_MODULE_ROOT` | Browser arguments (JSON array) and pinned modules |
| `UI_DOCKER_NETWORK=1` | Forward local app and gateway ports inside the Compose network |
