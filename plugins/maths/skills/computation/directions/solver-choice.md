# Solver class by structure

<purpose>
This experimental tactic prevents an ODE or PDE time-stepper whose stability or invariants do not match the problem from producing blow-up, spurious oscillation or drift.
</purpose>

## When to use

<trigger>
Use it when choosing or reviewing a scheme for an ODE or a time-dependent PDE, and when an existing run shows a step size that collapses, a solution that oscillates near non-smooth data, or a conserved quantity that drifts. Integrals without a time variable belong to [quadrature](quadrature.md).
</trigger>

## Procedure

<procedure>
1. Classify the problem before choosing. Estimate stiffness from the Jacobian's eigenvalues λ: the problem is stiff on the horizon of interest when the step that accuracy needs puts hλ far outside an explicit method's stability region. Note whether the flow is Hamiltonian or dissipative, whether the data are smooth, and what the boundary conditions are.
2. For a stiff problem use an implicit A-stable method. Prefer an L-stable one, such as backward Euler, BDF2 or Radau, when transients or rough data must be damped, because an A-stable but not L-stable method passes the stiffest modes through with amplification near −1.
3. For a long Hamiltonian run use a symplectic method, such as Störmer–Verlet or the implicit midpoint rule, which keeps the energy error bounded instead of drifting.
4. For an explicit PDE scheme, insert a Fourier mode e^{ikx}, derive the amplification factor G(k) and require |G(k)| ≤ 1 for every resolved k (von Neumann). For an explicit hyperbolic scheme also check the CFL condition, such as |a|Δt/Δx ≤ 1 for first-order upwind.
5. With non-smooth initial data and Crank–Nicolson, take a few implicit Euler steps first, for example two half-steps, then continue with Crank–Nicolson. The implicit steps damp the high modes that Crank–Nicolson would carry.
6. Then run [refinement](refinement.md) on the chosen scheme and, for a geometric integrator, record the drift of each invariant over the full horizon.
</procedure>

## Failure modes

<failure-modes>
- **Explicit method on a stiff problem.** A fixed step blows up; an adaptive one shrinks its step until the run stalls, which looks like slowness rather than instability.
- **Crank–Nicolson near a kink or jump.** It is A-stable but not L-stable, so high modes alternate in sign and decay slowly; the solution looks fine while its derivatives oscillate.
- **A dissipative integrator on a Hamiltonian system.** The energy drifts linearly in time, invisible over short test runs.
- **Stability analysis that ignores the real problem.** Von Neumann analysis covers constant coefficients on a periodic domain; variable coefficients, boundaries and nonlinear terms need their own check, such as a run at the largest step the analysis allows.
</failure-modes>

## Worked example

<example>
**Explicit heat scheme.** For u_t = u_xx on [0, 1] with zero boundary values, the explicit scheme with r = Δt/Δx² has amplification factor 1 − 4r sin²(kΔx/2), which stays in [−1, 1] exactly when r ≤ 1/2. With 50 cells, initial data sin(πx) plus perturbations of size 10⁻¹², and 2000 steps:

- at r = 0.4 the maximum of |u| is 0.04244, matching the exact amplitude e^{−π²t} = 0.0425 at t = 0.32;
- at r = 0.6 it is 7.9 × 10²⁷⁷. The worst mode has |G| = 1.398, and 1.398²⁰⁰⁰ × 10⁻¹² ≈ 6 × 10²⁷⁸: the perturbation, not the data, filled the run.

**Crank–Nicolson on a kink.** For the same equation on 100 cells with u₀ = max(x − 0.5, 0), u(0) = 0, u(1) = 0.5 and r = 25, compare the discrete second derivative at t = 0.01 with the exact one, the heat kernel, which is positive with peak 1/√(4πt) = 2.821. Crank–Nicolson alone gives values from −17.5 to 59.9, negative at four nodes. Two implicit Euler half-steps followed by Crank–Nicolson give values from 0.003 to 2.833, none negative.

**Energy drift.** For the pendulum H = p²/2 − cos q from q = 1, p = 0 with step 0.25, classical fourth-order Runge–Kutta has energy error −1.1 × 10⁻³, −1.1 × 10⁻² and −1.0 × 10⁻¹ at t = 250, 2500 and 25,000, growing linearly. Störmer–Verlet, a second-order method, keeps the largest energy error at 6.6 × 10⁻³ over the whole run.
</example>

## Verify

<verify>
The claim gains a `numerical` record, `method_family: deterministic-numerics`, whose `method` names the scheme and its start-up, whose `config` lists the step, mesh, horizon and stability number such as r, and whose `observed` gives the refinement result. For a geometric integrator the evidence file also holds the invariant's drift over the full horizon.
</verify>
