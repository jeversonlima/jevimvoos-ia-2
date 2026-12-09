# Duffel staging validation

The isolated Worker is deployed as `jevimvoos-ia-2-staging` from the
`feature/duffel-baggage-test-integration` branch only.

The staging workflow runs the unit tests, validates the Worker syntax, deploys
only to the staging Worker, and then calls `POST /api/duffel/test-search`
using the test credential stored as the Cloudflare Worker secret
`DUFFEL_API_TOKEN`. The smoke test uses Duffel's documented test itinerary
from Bratislava (BTS) to Abuja (ABV), one-way, and verifies a successful
test-environment response.

The Duffel token is never copied into GitHub source or printed in the
workflow output. Production branch `main` and Worker
`jevimvoos-ia-2` are not part of this workflow.
