# GEN-DESN-06: Keep Provider Plans Out of the Codebase

## Intent

A provider changes its plans, prices, and plan limits whenever it likes. A copy in the codebase then goes wrong without failing a test, and slows or refuses an account that may do more. An integration assumes every capability the provider supports is available:

- **Name no plan.** No provider product plan, tier, price, or plan limit appears in identifiers, constants, defaults, error messages, tests, fixtures, configuration, comments, or documentation.
- **Never act on a guessed plan.** Never refuse, slow, or reroute a request because of the plan an account might have. When the provider refuses a request, surface its own answer (`GEN-SAFE-02`) and handle its rate-limit response under `GEN-SAFE-04`.
- **Narrow only through configuration.** Offer optional settings that list the capabilities in use and cap the request rate, each stated directly and never as a plan. An omitted setting means every capability and no added cap. Environment variables never control how an integration behaves; they may still carry its credentials and server address.

## Fix

```typescript
// ❌ BAD: an environment variable names the plan, and the plan sets the rate and capabilities
const PLAN_REQUESTS_PER_MINUTE = { free: 60, pro: 600 };
const plan = process.env.GEOCODER_PLAN === "pro" ? "pro" : "free";
const geocoder = createGeocoder({
  requestsPerMinute: PLAN_REQUESTS_PER_MINUTE[plan],
  capabilities: plan === "pro" ? ["lookup", "batch"] : ["lookup"],
});

// ✅ GOOD: everything is available until configuration narrows it
interface GeocoderConfig {
  /** capabilities in use; every supported capability when omitted */
  capabilities?: readonly GeocoderCapability[];
  /** most requests sent in any minute; no added cap when omitted */
  requestsPerMinute?: number;
}

const geocoder = createGeocoder(config.geocoder);
```

## Edge Cases

- A limit the provider applies to every caller whatever the account, such as a maximum page size or the pace of a shared public endpoint, is a fact about its API and belongs in the integration.
- Plans our own product sells are our domain, even when a billing provider stores them.
- Assuming a capability is available is no reason to implement it; `essential:references/working-attitude.md` keeps the work to its goal.

## Related

GEN-SAFE-02, GEN-SAFE-04, DOC-CONT-07
