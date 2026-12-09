import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const policy = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../hooks/context.json"), "utf8"),
) as {
  request_patterns: string[];
  tool_patterns: string[];
  agent_patterns: string[];
};
const patterns = policy.request_patterns;

// domain-context.ts compiles every request pattern with the "i" flag
const matches = (prompt: string): boolean =>
  patterns.some((pattern) => new RegExp(pattern, "i").test(prompt));

// 6 KB is about twice the current lexicon, leaving room to add terms; a design that repeats
// an exclusion list across patterns overruns it at once
const POLICY_BUDGET_BYTES = 6_144;

// 160 KB is far above any prompt, so a backtracking pattern shows up as a clear overrun
const ADVERSARIAL_SIZE = 160_000;
// the slowest pattern scans this text in about 6 ms alone, and a loaded parallel run
// has stretched one scan to about 90 ms; catastrophic backtracking runs for minutes
const LIMIT_MS = 250;
// the fastest of a few scans drops one-off pauses from garbage collection or scheduling
const SCANS = 3;
const adversarial: Record<string, string> = {
  verbs: "write ".repeat(ADVERSARIAL_SIZE / 6),
  writeFunctionLines: "write code\n".repeat(ADVERSARIAL_SIZE / 11),
  proveNoPunctuation: "prove ".repeat(ADVERSARIAL_SIZE / 6),
  checkNoPunctuation: "check ".repeat(ADVERSARIAL_SIZE / 6),
  derive: "derive ".repeat(ADVERSARIAL_SIZE / 7),
  dx: "dx = ".repeat(ADVERSARIAL_SIZE / 5),
  estimator: "estimator ".repeat(ADVERSARIAL_SIZE / 10),
  prose: "the quick brown fox writes code and builds things without stopping ".repeat(
    ADVERSARIAL_SIZE / 68,
  ),
};

describe("maths request patterns", () => {
  it.each([
    "/maths:derivation the OU variance",
    "use maths:verification on this write-up",
    "Prove or disprove: every bounded monotone sequence converges.",
    "prove that sqrt 2 is irrational",
    "derive a closed form for sum_{k} k^2 binom(n,k)",
    "derive the stationary density of dX = -X^3 dt + dW",
    "derive the moment generating function of the integrated OU process",
    "compute the infinitesimal generator of this diffusion",
    "is M_t = W_t^2 - t a martingale?",
    "apply Itô's formula to log S_t",
    "use Ito calculus to find E[X_t^2]",
    "what is the expected exit time of Brownian motion from (-2, 3)?",
    "estimate the convergence order of my Euler–Maruyama scheme",
    "write a script to estimate the weak order of Euler–Maruyama on this SDE",
    "solve dX_t = -k X_t dt + s dW_t for the transition density",
    "Show that every group of order p^2 is abelian",
    "Find all integer solutions of x^2 - 2y^2 = 1",
    "Evaluate the integral of exp(-x^2) cos x over the real line",
    "Does the series Σ1/(n log n) converge?",
    "Solve the heat equation on [0,1] with Dirichlet data",
    "Formalize this lemma in Lean",
    "Is the inequality true for all positive reals?",
    "Show that every group of order p^2 is abelian.",
    "Find all integer solutions of x^2 + y^2 = z^3.",
    "Evaluate the integral of sin(x)/x from 0 to infinity.",
    "Solve the heat equation on the half-line with Robin boundary conditions.",
    "Formalize this lemma in Lean 4.",
    "Compute the eigenvalues of the Laplacian on the flat torus.",
    "Add the next term to the asymptotic expansion of the error function.",
    "Prove the Sobolev embedding is compact and find its asymptotic constant.",
    "Is the following inequality true for all positive reals a, b, c?",
    "Fit an Ornstein-Uhlenbeck process to this series and give confidence intervals.",
    "Bound the mixing time of the lazy random walk on the hypercube.",
    "Prove that there are infinitely many primes of the form 4k+3.",
    "Prove that the random walk on Z^2 is recurrent.",
    "Is sqrt(2)+sqrt(3) irrational? Prove it.",
    "How many lattice paths from (0,0) to (n,n) never cross the diagonal?",
    "Compute the Laplace transform of the first passage time of Brownian motion to level a.",
    "Find the MLE of the Weibull shape parameter and its asymptotic variance.",
    "Find a closed-form for the number of derangements.",
    "Compile a list of known results on the Collatz conjecture",
    "Solve the optimal stopping problem for the secretary problem",
    "Is the stopped process a supermartingale?",
    "Compute the quadratic variation of W_t^3",
    "Use Girsanov to remove the drift under a new measure",
    "Write down the Fokker–Planck equation for this diffusion",
    "Apply the Feynman-Kac formula to this terminal value problem",
    "What is the mean of a Cox-Ingersoll-Ross process at time t?",
    "Explain why a Wiener process has nowhere differentiable paths",
    "What does the Itô isometry give for this integrand?",
    "Is the stochastic integral of a bounded predictable process a martingale?",
    "Show the Lebesgue measure of the Cantor set is zero",
    "Use the Sylow theorems to classify groups of order 15",
    "Which Galois group does x^4 - 2 have over the rationals?",
    "List the quadratic residues mod 13",
    "Assume the Riemann hypothesis and sharpen this prime-counting bound",
    "Is the closed unit ball in a Hilbert space compact?",
    "Are the torus and the sphere homeomorphic?",
    "Show that Catalan numbers count Dyck paths",
    "Count the derangements of seven letters",
    "Is pi a transcendental number?",
    "Compute the moment generating function of a Poisson variable",
    "What is the asymptotic variance of the sample median?",
    "Write the Navier–Stokes equations in vorticity form",
    "Solve Laplace's equation in the unit disc",
    "Find the eigenfunctions of the Sturm-Liouville problem on [0, pi]",
    "Simplify \\int_0^1 x e^x dx",
    "Evaluate ∫ x e^x dx",
    "What is ∂f/∂x for f = x y^2?",
    "Close the sum ∑ k^3 in terms of n",
    "Bound Σ_{k=1}^{n} 1/k^2 from above",
    "Compute \\binom{10}{3} by hand",
    "Evaluate binom(10, 3) mod 7",
    "Solve dX_t = mu X_t dt + sigma X_t dW_t",
    "Prove that e is irrational",
    "Show that the integral converges for every s > 1",
    "Does the sequence converge almost surely?",
    "Formalize the statement in Coq.",
    "Which mathlib lemma covers this?",
    "Fit an Ornstein–Uhlenbeck process to these rates",
    "Is the power series for log(1+x) convergent at x = 1?",
    "Show that x^2 + y^2 = 3 has no rational points",
  ])("should load the maths workflow for %j", (prompt) => {
    expect(matches(prompt)).toBe(true);
  });

  it.each([
    "train a ResNet and check that the loss converges",
    "the training loss convergence rate is too slow, tune the learning rate",
    "build a data pipeline that computes the mean and variance per day",
    "why is my sklearn estimator biased towards the majority class?",
    "write a stats function that computes the unbiased variance estimator",
    "implement a Python function for linear regression",
    "write a function that returns the standard deviation of a list",
    "add a pandas query that computes rolling means",
    "what's 17 * 23?",
    "calculate a 15% tip on $42",
    "how many seconds are in a week?",
    "what's the asymptotic complexity of my sort function?",
    "fast-check found a counterexample in my property-based test",
    "I conjecture the bug is in the cache layer",
    "write a Python generator that yields Fibonacci numbers",
    "build a proof of concept for the login flow",
    "check that the code is future-proof",
    "prove that the API is faster than before",
    "explain the CAP theorem in our review",
    "mask personally identifiable information in the logs",
    "derive the TypeScript type from the schema",
    "use importance sampling in the PPO policy gradient",
    "add Monte Carlo dropout to the model",
    "hook up the quadrature encoder on the motor",
    "make the user identifiable in the audit log",
    "set up a fine-tuning run with a cosine learning rate schedule",
    "derive state from props in this React component",
    "what is the expected value of a dice roll?",
    "write a Markov chain text generator",
    "review the proof-of-work code in the miner",
    "df = pd.read_sql(query, db)",
    "dt = datetime.now() - db_start; log dt with db",
    "Add strong error handling to the upload endpoint",
    "Why is the container exit time so slow after SIGTERM?",
    "Log the exit times of each worker process",
    "Fix the data truncation error when inserting into the users table",
    "Strip parameters that contain personally identifiable data from the logs",
    "The user model stores personally identifiable information; encrypt it",
    "Verify the Merkle proof in the smart contract",
    "Check the zero-knowledge proof verifier circuit",
    "Check the lemmas produced by the spaCy lemmatizer",
    "Can you prove the bug happens for every request with an empty body?",
    "Prove that the cache stays bounded under load",
    "Derive the variance column in the pandas dataframe for the ETL job",
    "Derive the gradient formula for my custom PyTorch loss",
    "Compute the stationary distribution of the policy's Markov chain in my RL agent",
    "Is there a closed-form solution for the ridge regression weights in sklearn?",
    "Hide the closed form until the user clicks edit",
    "TLC found a counterexample to the liveness property in my TLA+ spec",
    "What is 15% of 80?",
    "Calculate the variance of [1,2,3]",
    "Write a function that computes an unbiased estimator of the variance",
    "Is my training loop's learning rate schedule converging?",
    "Check the CAP theorem trade-offs for this database",
    "Review this proof of concept",
    "derive the gradient for my PyTorch loss",
    "derive the variance column in the pandas dataframe",
    "Prove that the retry loop terminates for every input",
    "Show that the function returns a sorted list for all inputs",
    "Write a function that derives the expectation of a dice roll",
    "Derive the formula for the shipping cost in the checkout page",
    "Is this theorem prover config correct for our CI?",
    "Verify the lemma names in our Coq library compile",
    "Our hash map has a strong convergence of load factor",
    "Add a variance reduction note to the README of the Monte Carlo pricer",
    "The stationary distribution of the queue in our scheduler drifts",
    "Find a counterexample input for this regex",
    "Check the proof of work difficulty adjustment",
    "Compute the Fisher information matrix in my JAX model training code",
    "Prove the invariant holds for the React reducer state",
    "Our Heston pricing service is down again",
    "What is the price of AAPL call options today?",
    "Compare the pricing options for our SaaS plans",
    "Write a blog post about the history of the Black-Scholes model",
    "Show 8 significant digits in the chart labels",
    "Set the solver tolerance to 1e-6 in the config",
    "Fix the flaky test that compares floats to 1e-9",
    "Round invoice totals to 2 decimal places",
    "Add an error budget SLO for the checkout API",
    "Fourier transform the audio signal in our app with numpy",
    "Plan a team offsite for next month",
    "Update the README with installation steps",
  ])("should leave %j to other plugins", (prompt) => {
    expect(matches(prompt)).toBe(false);
  });

  it.each([
    "I'm an SDE on the payments team, can you review my pull request?",
    "Rename the ode helper and run the linter",
    "Write a function that returns the sum for all integers in the list",
    "Find a counterexample input that makes my parser crash",
    "Let's brainstorm a conjecture about why users churn",
    "Show that the sequence of migrations runs in order after the deploy",
    "Our churn dashboard series diverges from the warehouse numbers",
    "What error bounds for the solutions page should the form validation show?",
  ])("should stay silent on the reported leak %j", (prompt) => {
    expect(matches(prompt)).toBe(false);
  });

  it.each([
    "Our time series database drops points when the write sequence number wraps",
    "Add a Postgres sequence for the invoice IDs",
    "Plot the latency series for the last 24 hours on the Grafana board",
    "The pandas Series index is misaligned after the merge",
    "Wait for the cluster state to converge after the rolling deploy",
    "Our CRDT replicas never converge when two clients edit offline",
    "Terraform plan doesn't converge; it keeps recreating the bucket",
    "The training loss converges after 3 epochs but validation diverges",
    "The canary's error budget converges back to normal after the rollback",
    "Add bounds checking to the ring buffer index",
    "Set an upper bound on the retry backoff to 30 seconds",
    "The worker's memory is unbounded under load",
    "Bound the queue size so the consumer never falls behind",
    "Fix the off-by-one error in the pagination limit",
    "Wrap the error in a Result type and bubble it up",
    "Show a friendly error when the upload exceeds the size limit",
    "Track the error rate SLO and its burn-rate limits",
    "Sum the order totals per customer in the SQL report",
    "The sum type in Rust makes this state machine exhaustive",
    "Return the integer part of the price in cents",
    "Raise the integer overflow limit in the parser",
    "Convert the integer timestamps to ISO strings in the export",
    "Our proof of stake validator keeps missing slots",
    "Write a proof-of-concept for the new search UI",
    "Does the PACELC theorem change our replication choice?",
    "My working conjecture is that the leak comes from the websocket pool",
    "Hypothesis shrank the counterexample for the JSON round-trip test",
    "Derive the cache key from the user ID and locale",
    "Derive a secret key with PBKDF2 for the vault",
    "Derive the CSS theme tokens from the brand palette",
    "Estimate how long the migration will take on production",
    "Give me a story-point estimate for the billing epic",
    "Estimate the cloud bill for running the Monte Carlo jobs nightly",
    "Find a solution for the flaky CI job on macOS runners",
    "Open the Visual Studio solution and fix the build",
    "Infer the TypeScript type of the solution field from the zod schema",
    "Add a foreign key to the Order model in Django",
    "Fine-tune the language model on our support tickets",
    "Fit the XGBoost model and estimate feature importance",
    "Add a bounded context for billing to our domain model",
    "Profile the slow odeint call in our physics sim",
    "Our SDE II candidates need a take-home exercise on REST APIs",
    "Store the lemma for each token in the search index",
    "Configure the identity provider for SSO with Okta",
    "Use the identity function as the default mapper",
    "Draw the user identity sequence diagram for the auth flow",
    "Raise the rate limit for the public API to 100 requests per minute",
    "Apply a CSS transform to rotate the icon on hover",
    "Write a Kafka Streams transform that enriches events",
    "Refactor the transform pipeline into a sequence of pure functions",
    "Use a linear gradient background on the hero section",
    "Clip the gradient norm to 1.0 during training",
    "Swap the gradient descent optimizer for AdamW",
    "Model the checkout funnel as a Markov chain in our analytics notebook",
    "Our PageRank job computes the stationary distribution of the link graph in Spark",
    "Track the variance of response times in the APM dashboard",
    "Feature-flag the high-variance experiment arm",
    "Write a function to compute the mean and variance of response times",
    "Run a Monte Carlo simulation of sprint delivery dates in our planning tool",
    "Use Monte Carlo tree search in the game AI",
    "Add Ornstein-Uhlenbeck noise to the DDPG agent's exploration",
    "Compute eigenvectors of the graph Laplacian for spectral clustering in sklearn",
    "Can you prove or disprove that the cache causes the race in checkout?",
    "Add a Σ total row at the bottom of the invoice table",
    "Set σ_noise = 0.1 in the augmentation config",
    "Fix the scipy.stats.binom(n, p) call in the A/B test service",
    "The dedupe step is O(n^2); make it linear",
    "Bail out if n^2 >= MAX_CELLS in the grid allocator",
    "Formalize the onboarding experiment in lean startup terms",
    "Find a Hamiltonian path through the delivery stops",
    "Rebalance the partition numbers on the Kafka topic",
    "Apply a Wiener filter to denoise the audio track",
    "Model request arrivals as a Poisson process in the load test",
    "Make the wave animation in the hero shader smoother",
    "Compute the integral term of the PID controller in the drone firmware",
    "Show that the integration test covers the error path",
    "Prove that the feature flag is off for every tenant",
    "Show that the series of failed logins triggers the lockout",
    "Fix KaTeX so inline maths renders in our docs site",
    "Add a test that shard assignments stay uniformly distributed",
    "Write a function that returns the Collatz sequence length",
    "Generate a random permutation of the playlist",
    "Use AES in Galois counter mode for the token cookie",
    "Build modular forms for the admin settings page",
    "Users make irrational choices on the pricing page",
    "Add round-robin boundary checks to the load balancer",
    "Implement the martingale betting strategy in the casino bot simulator",
    "For exploration, use an Ornstein-Uhlenbeck process in the actor network",
    "from scipy.stats import binom; binom(n, p).pmf(k) is slow in the API",
    "In the game loop, dx = vx * dt + drift; then dy = vy * dt + db",
    "Our Gauss-Legendre quadrature in the FEM solver segfaults",
    "Use interval arithmetic in the CAD kernel to avoid rounding bugs",
    "Show that the series converges to the dashboard total after the backfill",
    "The integral term of the controller diverges when the actuator saturates",
    "Use a Taylor series approximation for sin in the fragment shader",
    "The cluster converges uniformly across regions after the failover",
    "Compute eigenvalues of the Laplacian of the graph in our clustering service",
    "The O(n^2 + m^2) join is too slow for the nightly report",
    "Cache 2^10 entries per shard",
    "Rename the label prefix maths: to math: in the CMS config",
    "Implement a martingale roulette strategy in the casino bot",
    "Copy the build output to C:\\int\\release on the Windows agent",
    "`binom(n, k)` overflows for n > 60 in the stats helpers",
    "Our binom(n, k) helper returns NaN for large n",
    "Formalize the onboarding process in lean.",
  ])("should stay silent on the engineering prompt %j", (prompt) => {
    expect(matches(prompt)).toBe(false);
  });
});

describe("maths tool patterns", () => {
  // domain-context.ts matches tool patterns against the serialized tool input
  const toolMatches = (input: unknown): boolean =>
    policy.tool_patterns.some((pattern) =>
      new RegExp(pattern, "i").test(JSON.stringify(input)),
    );

  it.each([
    { skill: "maths:derivation" },
    { command: "bun plugins/maths/scripts/claims-check.ts work/maths/claims.yaml" },
  ])("should load the maths workflow for the tool input %j", (input) => {
    expect(toolMatches(input)).toBe(true);
  });

  it.each([
    { command: "echo 'maths: 3 failing tests'" },
    { file_path: "config.yaml", content: "subjects:\n  maths: true\n" },
  ])("should stay silent on the tool input %j", (input) => {
    expect(toolMatches(input)).toBe(false);
  });
});

describe("maths policy size", () => {
  it("should keep the policy within its byte budget", () => {
    const bytes = readFileSync(
      resolve(import.meta.dirname, "../hooks/context.json"),
    ).byteLength;

    expect(bytes).toBeLessThanOrEqual(POLICY_BUDGET_BYTES);
  });
});

describe("maths pattern timing", () => {
  const all = [
    ...policy.request_patterns,
    ...policy.tool_patterns,
    ...policy.agent_patterns,
  ];

  it.each(Object.entries(adversarial))(
    "should test every pattern under the limit on %s text",
    (_name, text) => {
      for (const pattern of all) {
        const regexp = new RegExp(pattern, "i");
        const durations = Array.from({ length: SCANS }, () => {
          const start = performance.now();
          regexp.test(text);

          return performance.now() - start;
        });
        expect(Math.min(...durations)).toBeLessThan(LIMIT_MS);
      }
    },
  );
});
