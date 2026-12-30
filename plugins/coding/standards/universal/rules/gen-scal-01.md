# GEN-SCAL-01: Measure Each Optimization

## Intent

Profile first. Optimize only a measured bottleneck.

## Performance rounds

1. Before implementing each candidate, measure the current implementation on a representative workload. After implementation, repeat the measurement with the same metric, inputs, and conditions. Record both values and the relative improvement. Each candidate counts as one round, regardless of how many times you run the benchmark.
2. Require at least 1% improvement to justify added maintenance cost. If the measurements fail to show that gain, remove any complexity the candidate added before proceeding.
3. To bound time spent on diminishing returns, stop after three consecutive rounds without that gain. Report the results and ask the user for direction or recommend closing the work. Wait for their decision before trying another candidate.

With a 100 ms p95 baseline, 99 ms meets the threshold and resets the count. A cache that achieves 99.5 ms saves only 0.5%, so remove it and count a miss.

## Avoid Premature Caching

```typescript
// ❌ BAD: optimizing without evidence
const cache = new WeakMap(); // "just in case" it's slow

// ✅ GOOD: measure first, optimize second
// 1. Profile: identified buildReport() takes 200ms at p95
// 2. Added memoization with measured 3x improvement
const reportCache = new Map<string, Report>();
function buildReport(id: string): Report {
  if (reportCache.has(id)) return reportCache.get(id)!;
  const report = computeReport(id);
  reportCache.set(id, report);
  return report;
}
```

## Edge Cases

- When existing code matches prior violation patterns such as ❌ adding caching "just in case", refactor before adding new behavior.
- Choosing appropriate data structures (Map over array scan) is not premature optimization -- it's good design (see `GEN-SCAL-02`).

## Related

GEN-SCAL-02, GEN-SCAL-03, GEN-CONS-01
