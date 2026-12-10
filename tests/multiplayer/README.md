# Swift Home multiplayer smoke test

From the repository root, start the static server in one terminal.

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

Install the harness dependencies outside the checkout, then run it in a second terminal.

```sh
npm install --prefix /tmp/swift-test playwright@1.58.2 three@0.128.0 ws@8
/tmp/swift-test/node_modules/.bin/playwright install chromium
NODE_PATH=/tmp/swift-test/node_modules node tests/multiplayer/run.cjs
```

The harness starts a loopback WebSocket relay and uses separate Chromium contexts
for the two pilots. It serves the pinned Three.js assets locally, suppresses the
font request, and routes the multiplayer config and SDK only for the online
scenarios. The offline scenario uses the checked-out config, which must be empty.
The screenshot is written beside the harness. Console errors and uncaught page
errors fail the run.
