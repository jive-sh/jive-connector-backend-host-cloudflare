# jive-connector-backend-host-cloudflare

Local candidate for the skill-sync-service pilot under the existing backend-host
kind. The token policy code requests exactly Workers Scripts Write and D1 Write
on the pinned account. It reads the stored policy and expiry back before
returning the job token and revokes a token that fails verification.

Cloudflare's [account token API](https://developers.cloudflare.com/api/resources/accounts/subresources/tokens/methods/create/)
accepts an absolute `expires_on` deadline. Its reference does not specify a
minimum lifetime. The shortest usable deadline and the effective policy must
be confirmed with a live readback after Connectors sign-in. The permission
groups apply at account scope. The repository's single deployment grant binds
the specific Worker and D1 pair in Jive.

Cloudflare supports [Individual Workers Editor](https://developers.cloudflare.com/workers/authorization/workers/).
The public [account-token permission-group API](https://developers.cloudflare.com/api/resources/accounts/subresources/tokens/permission_groups/)
does not document the per-Worker resource selector needed to construct and verify
that policy programmatically. Cloudflare describes individual D1 permissions as
[future work](https://blog.cloudflare.com/workers-granular-authorization/).
Prefer the individual Worker role once its account-token policy can be minted and
verified through the connector.

The deployment completion code revokes the token before reading
[account Audit Logs v2](https://developers.cloudflare.com/api/resources/accounts/subresources/logs/subresources/audit/methods/list/).
It flags writes by this token outside the pair or without a usable resource ID.
An empty audit window is unconfirmed because events may arrive later. Live use
requires a signed completion callback and a check that this OAuth connection can
read both products' mutation events with token and resource attribution.

## Signed deployment lifecycle

The organization's existing signed CI gate registers dedicated
`/ci/cloudflare/issue` and `/ci/cloudflare/complete` routes. The generic
credential route cannot mint this credential. Issue stores only a receipt hash,
verified GitHub run/attempt/check-run identity, the resource pair, and Cloudflare
token metadata. Completion uses a fresh JWT from that same job and submits the
receipt alone. Revocation is recorded before querying audit events so later
callbacks can retry the read without revoking again. The receipt mutation
schedules cleanup at the token deadline for a lost callback or terminated
runner. The short provider expiry still applies if cleanup cannot reach Cloudflare.

The service runner requests another GitHub JWT in its completion handler after
success, failure, or a handled termination signal. A force-killed runner cannot
call completion. Before live rollout, verify Cloudflare's audit latency, repeat
revocation semantics, and the shortest accepted lease that covers the deploy.

The first npm release uses the npm connection in Jive Connectors to reserve
the package and register its exact GitHub Actions trusted publisher before the
pipeline publishes. This is a separate target from the existing trust batch.
The Cloudflare connection in the organization supplies the service deploy's
credential afterward.
