# Architecture

| Authority | Owns |
| --- | --- |
| [Harness projections](harness-projections.md) | Native payloads, installation, harness projections, compatibility consumers, and the OpenCode V2 runtime adapter |
| [Plugin content layout](content-layout.md) | Shipped artifact taxonomy, placement, naming, and mechanical path checks |
| [Repository invariants](repository-invariants.md) | Cross-harness independence, knowledge aging, evidence validity, derived views, and supersession |

`ARCHITECTURE.md` at the repository root documents the older scanner subsystem; it is not authoritative for harness projection behavior.

## Decisions

| Document | Status |
| --- | --- |
| [ADR-3: Keep work state in the home directory, keyed by the repository remote](decisions/state/adr-3-home-state-root.md) | Accepted |
| [ADR-4: Reach MDCX work state only through four MCP tools](decisions/state/adr-4-state-tools.md) | Accepted |
| [ADR-5: Resolve installed plugins from their declared marketplace through harness install records](decisions/harness/adr-5-install-record-plugin-resolution.md) | Accepted |
