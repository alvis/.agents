# Decomposition

<purpose>
This experimental tactic prevents offloading, where the hard part of a target is renamed as a lemma and handed on unchanged, and a proof whose assembly from its lemmas is never written.
Its least settled parts are the ladder as the default structure for every multi-step target and the comparison of sketches in steps 1 and 2; the rung gate in step 4 is the most settled.
</purpose>

## When to use

<trigger>
Use it when the target needs more than one non-trivial step, when a proof attempt keeps growing without a visible plan, or when a hand-off to `maths:derivation` would otherwise read "prove the theorem". A target that one known theorem or one routine argument settles goes to [literature](literature.md) or straight to `maths:derivation` instead.
</trigger>

## Procedure

<procedure>
1. **Sketch two or three routes end to end,** from the hypotheses to the target, with each gap written as a statement. Routes differ in their key idea, such as moment equations, a Lyapunov function or an explicit solution, not in notation.
2. **Name each sketch's weakest open step:** the gap least likely to be true, or the one needing the most. Keep the sketch whose weakest step is most plausible and cheapest to refute, and run [refutation](../../../directions/refutation.md) on that step before committing. Judge sketches by their open steps, never by how complete or fluent they read.
3. **Write the kept sketch as a ladder of ledger claims.** Each gap becomes a claim with its exact statement, `domain`, `assumes` and pinned `depends_on`, labelled `undetermined`, with an `open` line saying what would decide it.
4. **Gate every rung.** Accept a rung only when all three tests pass:
   - **Easier, by a named reduction.** Name what makes the rung easier than its parent: a statement about a process becomes a pointwise inequality, an infinite family becomes a finite check, an existence claim becomes the check of an explicit candidate, or the rung is exactly the hypotheses of a located theorem. A rung with no nameable reduction is rejected, and so is a rung of the same kind as its parent but stronger.
   - **Not a renaming.** If the rung and its parent each give the other in one or two steps, they carry the same difficulty under different names, and the rung is rejected. A rung that is one part or a special case of its parent passes this test and must still pass the reduction test.
   - **No new hypotheses.** A rung assumes only what its parent assumes. A hypothesis the rung needs and the parent lacks is either proved as another rung or added as an `assumption` claim, which changes the target and must be reported to the user.

   A rung that still needs more than one non-trivial step is decomposed again under the same gate.
5. **Make the target the assembly claim.** List every rung in the target's `depends_on`, which raises its revision, and write in its `open` how the rungs imply the target under its hypotheses. The target's own proof is that assembly argument, handed to `maths:derivation` like any rung, so it cannot become `true` on its rungs' labels alone.
6. **Hand off** each rung whose dependencies are settled to `maths:derivation`, choosing the order with [frontier](frontier.md).
</procedure>

## Failure modes

<failure-modes>
- **Offloading:** the hard part renamed as a lemma. The renaming test catches it when the rung and its parent each give the other in one or two steps.
- **A rung harder than its parent,** such as a fourth-moment bound requested in order to bound a second moment. The reduction test catches it, because no reduction can be named.
- **A rung with a hypothesis the parent lacks,** such as stationarity or boundedness of the process, slipped in to make the rung provable. Compare the rung's `assumes` with its parent's.
- **An unwritten assembly:** every rung proved and the target closed by "combining the lemmas". The target's `open` line shows the gap until the assembly is derived.
- **Sketches compared by fluency,** so a polished route with a false step beats a rough route with a sound one.
- **Rungs too fine,** one per line of algebra. A rung is a unit of hand-off; routine algebra stays inside the rung that needs it.
</failure-modes>

## Worked example

<example>
**Target.** For dX = −X³ dt + dW from a deterministic X₀ = x₀, the process does not explode and E X_t² ≤ e^{−2t} x₀² + (3/4)(1 − e^{−2t}) ≤ max(x₀², 3/4) for every t ≥ 0. The generator is L f = −x³ f′ + f″/2.

**Two sketches.**

- *Sketch A, moment equations.* Itô's formula for X² gives m₂′ = 1 − 2m₄, where m_k = E X_t^k, and Jensen's inequality m₄ ≥ m₂² closes it: m₂′ ≤ 1 − 2m₂², so m₂ stays at most max(x₀², 1/√2). Weakest open step: writing the moment equation at all needs E X_t⁴ finite and the stochastic integral to have mean zero, which is a fourth-moment bound, a stronger version of the target.
- *Sketch B, Lyapunov function.* With V = x², L V = 1 − 2x⁴ ≤ 3/2 − 2V; apply Itô's formula to e^{2t} X_t² up to the first time τ_R that |X| reaches R, then let R grow. Weakest open step: the localisation, which is routine because every integrand is bounded before τ_R.

Sketch B is kept: its weakest step is routine, while sketch A's hides a harder target.

**The gate on candidate rungs.**

| Candidate rung | Reduction | Renaming? | Verdict |
| --- | --- | --- | --- |
| X does not explode, and e^{2t} E X_t² ≤ x₀² + (3/4)(e^{2t} − 1) for every t ≥ 0 | None: it is the target's bound multiplied by e^{2t} | Yes: each gives the other by multiplying or dividing by e^{2t} | Rejected as a renaming |
| E X_t⁴ is finite and locally bounded in t | None: a higher moment of the same process is harder | — | Rejected as harder than its parent |
| L V ≤ 3/2 − 2V for every real x | A process statement becomes a pointwise polynomial inequality, since 3/2 − 2x² − (1 − 2x⁴) = 2(x² − 1/2)² ≥ 0 | No: the target says nothing about L at a point | Accepted |
| E[e^{2(t∧τ_R)} X²_{t∧τ_R}] ≤ x₀² + (3/4)(e^{2t} − 1) for every R > \|x₀\| | An unbounded process becomes a stopped one, whose Itô integral has mean zero because its integrand is bounded; the drift of e^{2t}X² is e^{2t}(1 + 2X² − 2X⁴) ≤ (3/2)e^{2t} by the rung above | No: a bound on the unstopped second moment does not give this weighted stopped bound in two steps | Accepted |

**Assembly, the target's own proof.** On the event τ_R ≤ t the stopped quantity is at least R², so P(τ_R ≤ t) ≤ (x₀² + (3/4)(e^{2t} − 1))/R², which tends to 0 as R grows: X does not explode. Fatou's lemma as R → ∞ then gives e^{2t} E X_t² ≤ x₀² + (3/4)(e^{2t} − 1), which is the bound; the right side is a convex combination of x₀² and 3/4, hence at most their maximum.

**Special cases**, by [limits](../../../directions/limits.md): t = 0 gives x₀², and t → ∞ gives 3/4, which lies above the stationary second moment √2 Γ(3/4)/Γ(1/4) ≈ 0.478 of the density proportional to e^{−x⁴/2}, as an upper bound must.

**Salvage.** Running sketch B with V = x⁴, where L V = 6x² − 4x⁶, bounds the fourth moment; sketch A's first step is then no longer offloaded, and it gives the sharper uniform bound max(x₀², 1/√2 ≈ 0.707). That is a separate claim, not an edit of the target. [The worked plan](../examples/plan.md) carries this ladder as a ledger and a plan.
</example>

## Verify

<verify>
- Every rung's reduction is written in the plan or in its `open` line, and no rung and its parent each give the other in one or two steps.
- Every rung's `assumes` lists only claims its parent assumes, or a new `assumption` reported to the user.
- The target's `depends_on` pins every rung, its `open` holds the assembly argument until `maths:derivation` returns it, and its label stays `undetermined` until its own proof-grade record exists.
- The ledger validator passes.
</verify>
