# AUT-BOUN-02: Keep Boundaries Machine-Checkable

Put each block tag alone on an unindented line outside fenced code, named in lowercase kebab-case or as `IMPORTANT`. Close tags in nesting order, and close a section tag before the next `#` or `##` heading; `###` subsections may sit inside it. Tags supplement headings and never replace them in files, because links and navigation resolve heading anchors. Keep the language hint on every fenced block inside a boundary.

Run `bun run <governance-root>/scripts/check_section_tags.ts <paths>` on changed skills, directions, and agent bodies; it checks tag placement, balance, and heading crossings, [`AUT-BOUN-01`](aut-boun-01.md) coverage, and that `<IMPORTANT>` and `<report>` nest inside a section tag, and exits non-zero with each offending line. Tag names and fence language hints remain review checks.
