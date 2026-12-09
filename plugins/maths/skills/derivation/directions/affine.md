# Affine structure

<purpose>
This experimental tactic gets exact moments and transforms from linear and affine structure while stopping the affine method from being forced onto a model that lacks it or used past its explosion time.
</purpose>

## When to use

<trigger>
The drift and the diffusion matrix are affine in the state, as for Ornstein–Uhlenbeck, square-root and affine jump-diffusion models and linear SDEs; or you need the joint law of an Ornstein–Uhlenbeck process and its time integral; or you want E exp(uX_T) in exponential-affine form. A drift or squared diffusion with a term of higher order in the state is not affine, which step 1 detects before any ansatz.
</trigger>

## Procedure

<procedure>
1. **Test the structure.** Apply the generator to e^{ux}. The model is affine exactly when L e^{ux}/e^{ux} is affine in x for every u. If a higher power of x remains, stop: no exponential-affine solution exists, and [moments](moments.md) or another representation applies.
2. **Linear SDEs.** For dX = (a + bX)dt + (c + dX)dW, use the integrating factor Φ_t = exp((b − d²/2)t + dW_t). Then X_t = Φ_t(x₀ + ∫₀ᵗ Φ_s⁻¹(a − cd)ds + ∫₀ᵗ Φ_s⁻¹c dW_s). The −cd term comes from the covariation of Φ⁻¹ with the noise in X, and omitting it shifts the mean.
3. **An Ornstein–Uhlenbeck process and its integral.** Treat (X, I), with dX = −κX dt + σ dW and dI = X dt, as one Gaussian Markov state with drift matrix A = [[−κ, 0], [1, 0]] and noise covariance Q = diag(σ², 0). Its mean solves m' = Am, and its covariance from a fixed start solves the Lyapunov equation P' = AP + PAᵀ + Q with P(0) = 0. Never treat I as independent of X.
4. **Exponential-affine transforms.** Write E[exp(uX_T) | X_t = x] = exp(φ(T − t) + ψ(T − t)x), substitute it into the backward equation, and match coefficients. With drift b₀ + b₁x and squared diffusion a₀ + a₁x, this gives ψ' = b₁ψ + ½a₁ψ² with ψ(0) = u, and φ' = b₀ψ + ½a₀ψ² with φ(0) = 0. φ' is linear in ψ only when a₀ = 0, as for the square-root process; for the Ornstein–Uhlenbeck process of step 3, φ' = ½σ²ψ². Check admissibility: the diffusion coefficient stays non-negative on the state space and the drift points inward at its boundary, so the process stays in the state space.
5. **The explosion time.** For real u, solve the Riccati equation and find T*(u), the first time ψ becomes infinite. From T*(u) on, E exp(uX_t) = ∞, and whatever the formula returns there means nothing. Record T*(u), or the set of u where the transform is finite, in the claim's `domain`.
6. **Hand off** the transform to `maths:computation` with its explosion time, its branch points for complex u, and its claimed accuracy as the discrepancy to resolve. Computation evaluates it on a continuous branch and compares it with exact simulation; choosing the complex branch is computation's concern.
</procedure>

## Failure modes

<failure-modes>
- The affine ansatz forced onto a non-affine model, where no ψ closes the equations.
- The −cd correction omitted for a linear SDE with multiplicative noise.
- The ½a₀ψ² term dropped from φ', which for an Ornstein–Uhlenbeck process leaves exp(u × mean): it still passes the value and first-derivative checks at u = 0, and only the residual of the backward equation exposes it.
- The integral of an Ornstein–Uhlenbeck process treated as independent of the process, which loses Cov(X, I).
- A moment-generating function evaluated past T*(u), where the formula returns a finite or complex number while the expectation is infinite.
- Admissibility never checked, so the "solution" describes a process that leaves its state space.
</failure-modes>

## Worked example

<example>
**An Ornstein–Uhlenbeck process and its integral.** For κ = 0.7, σ = 0.3, t = 2.5 and a fixed start:

- Var X = σ²(1 − e^{−2κt})/(2κ) = 0.0623445;
- Cov(X, I) = σ²(1 − e^{−κt})²/(2κ²) = 0.0626923;
- Var I = (σ²/κ²)(t − 2(1 − e^{−κt})/κ + (1 − e^{−2κt})/(2κ)) = 0.1528292.

The closed forms, a numerical solution of the Lyapunov equation and a matrix-exponential evaluation agree to 10 digits. As κ → 0, Var I tends to σ²t³/3 = 0.46875, the value for integrated Brownian motion.

**The −cd correction.** Take dX = (1 − X)dt + (0.5 + 0.4X)dW from x₀ = 0. The mean solves m' = 1 − m, so E X₁ = 1 − e⁻¹ = 0.6321. The integrating-factor formula without −cd has mean 0.6321 + cd(1 − e⁻¹) = 0.7585. Evaluating both formulas on the same 200,000 simulated paths gives 0.6311 ± 0.0010 with the correction and 0.7574 ± 0.0011 without, and an Euler scheme on those paths gives 0.6313 ± 0.0010.

**An explosion time.** For the square-root process dX = κ(θ − X)dt + σ√X dW:

1. Matching coefficients gives ψ' = −κψ + σ²ψ²/2 with ψ(0) = u, and φ' = κθψ.
2. For u > 2κ/σ², ψ explodes at T*(u) = −(1/κ)log(1 − 2κ/(σ²u)).
3. With κ = σ = 1, θ = 0.5, x = 0.3 and u = 4, T*(4) = ln 2 = 0.6931. The affine formula and the non-central chi-square transition law agree at t = 0.3 (13.1486) and t = 0.6 (8714.25).
4. At t = 1 the logarithm inside φ has a negative argument, and E e^{4X₁} = ∞.

The transform checks hold: the transform is 1 at u = 0, and its u-derivative there is θ + (x − θ)e^{−κt}, the mean.

**A model that is not affine.** For dX = −X³dt + dW, L e^{ux}/e^{ux} = u²/2 − ux³. No φ' + ψ'x matches the x³ term, so step 1 stops the ansatz.
</example>

## Verify

<verify>
- A `symbolic` record holds the transform checks of [generator and transform consistency](../../../directions/consistency.md): value 1 at u = 0, first derivative equal to the mean, and a zero residual of the Riccati solution in the backward equation.
- A `special_cases` record lists a degenerate limit, such as κ → 0, and a value of t just below T*(u).
- The claim's `domain` states T*(u) or the set of u where the transform is finite.
</verify>
