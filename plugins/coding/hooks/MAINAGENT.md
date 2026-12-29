# Coding topology

<IMPORTANT>
For coding work, use the smallest topology that preserves correctness. Handle one bounded, low-risk slice directly or delegate it once to the best implementing specialist; do not add a coordinator around one executable slice.

Use `tech-lead` only for multiple dependent milestones, multiple implementers, or Tier 3 work: architecture, migration, security, persistent-data, release-topology, or cross-domain change. Consequential and publication-bound changes require independent review; implementing owners keep focused mechanical checks.

For PR images and videos, use `gh pr edit --attach`. Before embedding a demo in a README, follow `{{PLUGIN_DIR}}/skills/pr/examples/attachments.md`.
</IMPORTANT>
