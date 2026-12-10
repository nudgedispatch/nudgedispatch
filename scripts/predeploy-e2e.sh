#!/usr/bin/env bash
# Required before any booking deploy: phone (390px) and desktop (1024px) client journeys (plus the tgs canvas-fill
# checks in canvas-fills.mjs, and the owner-app 412px journeys in parity-a-journeys.mjs, and the 360px and 412px ride-lifecycle journeys in parity-b-journeys.mjs, and the 360px and 412px rate-sheet and booking-tag journeys in parity-c-journeys.mjs, and the 360px and 412px invoice journeys in parity-d-journeys.mjs, and the 360px and 412px alerts and calendar-link journeys in parity-e-journeys.mjs, and the concierge app journeys at 360, 390, 412 and 1024px in concierge-journeys.mjs, and the 360px and 412px ride-map journeys in ride-map-journeys.mjs, and the 360px and 412px concierge base-address settings journey in concierge-base-address.mjs, and the 360px, 412px and 1024px concierge admin page journey in concierge-admin.mjs, and the 360px, 412px and 1280px client ride-confirmation page and owner Client messages journeys in ride-confirm-journeys.mjs) on a local Worker with a throwaway database. Starts from a quote/website link with the airport prefilled,
# switches the airport connection both ways, and goes through review. Never submits a booking.
# On success writes .predeploy/PREDEPLOY_E2E with the commit it ran on.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
mkdir -p .predeploy
export SCREENSHOT_DIR="${SCREENSHOT_DIR:-$ROOT/.predeploy/screens}"
export E2E_STAMP="$ROOT/.predeploy/PREDEPLOY_E2E"
rm -f "$E2E_STAMP"
if [[ -n "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]]; then
  echo "predeploy-e2e: note: uncommitted changes; the stamp will not match a deploy" >&2
fi
node scripts/e2e/assisted-journeys.mjs
node scripts/e2e/booking-journeys.mjs
node scripts/e2e/canvas-fills.mjs
node scripts/e2e/distance-pricing-toggle.mjs
node scripts/e2e/parity-a-journeys.mjs
node scripts/e2e/parity-b-journeys.mjs
node scripts/e2e/parity-c-journeys.mjs
node scripts/e2e/parity-d-journeys.mjs
node scripts/e2e/parity-e-journeys.mjs
node scripts/e2e/concierge-journeys.mjs
node scripts/e2e/ride-map-journeys.mjs
node scripts/e2e/concierge-base-address.mjs
node scripts/e2e/concierge-admin.mjs
node scripts/e2e/more-tabs-journeys.mjs
node scripts/e2e/ride-confirm-journeys.mjs
node scripts/e2e/sway-guard.mjs
echo "predeploy-e2e: passed; stamp $E2E_STAMP"
