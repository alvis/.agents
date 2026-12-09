# A manufactured solution catching a sign slip

A worked case for step 8 of the [refinement study](../directions/refinement.md): measuring a solver's order when the equation has no known solution, and showing that the measurement can fail, as the [shared controls tactic](../../../directions/controls.md) requires of any check.

## The problem

The solver integrates u_t = u_xx − u³ on [0, 1] with zero boundary values, a nonlinear equation with no closed-form solution for general data. It uses the explicit scheme with second differences in x, at fixed r = Δt/Δx² = 0.4, so that halving Δx quarters Δt; the scheme's error is then of order Δt + Δx², which is order Δx², and the expected observed order in Δx is 2.

## Manufacturing the solution

1. Choose a smooth u* that meets the boundary conditions: u*(x, t) = e^{−t} sin(πx) + x(1 − x)/2, which is 0 at x = 0 and x = 1.
2. Compute the source that makes u* exact: s = u*_t − u*_xx + (u*)³, with u*_t = −e^{−t} sin(πx) and u*_xx = −π² e^{−t} sin(πx) − 1.
3. Add s to the right-hand side, start from u*(x, 0), and run the unchanged solver to T = 0.1.
4. Measure the largest error against u*(x, T) on 10, 20, 40, 80 and 160 cells.

The source is computed from u* by its own code, never through the solver's discretisation, so a defect in the solver's treatment of u_xx or −u³ stays visible.

## Results

| Cells | Correct solver: error | Solver with +u³: error |
| --- | --- | --- |
| 10 | 4.30 × 10⁻³ | 1.50 × 10⁻¹ |
| 20 | 1.06 × 10⁻³ | 1.44 × 10⁻¹ |
| 40 | 2.65 × 10⁻⁴ | 1.42 × 10⁻¹ |
| 80 | 6.63 × 10⁻⁵ | 1.42 × 10⁻¹ |
| 160 | 1.66 × 10⁻⁵ | 1.42 × 10⁻¹ |

The correct solver's local orders are 2.01, 2.00, 2.00 and 2.00, and the fitted order is 2.00. The finest three do not move away from 2 and the finest is within 0.25 of it, so the refinement study's deterministic rule accepts order 2.

The second column comes from a planted slip: the solver's reaction term reads +u³ while the manufactured source was built for −u³. Its local orders are 0.07, 0.02, 0.00 and 0.00. The error converges, but to 0.142, the distance between u* and the solution of the equation the solver actually integrates. A study that only watched successive solutions settle down would have reported convergence; the manufactured solution reports the wrong equation.

## Recording it

The order claim on the solver is an `algorithm` claim with a `numerical` record, `method_family: deterministic-numerics`, whose `config` lists the cells, r and T, whose `tolerance` is the deterministic acceptance rule of step 6 of the [refinement study](../directions/refinement.md), and whose `observed` gives the local orders. The planted-slip run is recorded beside it as the control that shows the check can fail.
