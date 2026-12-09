# Integer relations: a real one and a spurious one

How [guessing](../directions/guessing.md) tells a genuine integer relation from one that precision alone produces. Each target below is rounded to D significant digits, the basis constants are computed at full precision, and the integer-relation search accepts a relation whose residual is at most 10^{−(D−1)} times the Euclidean length of its coefficient vector, the error rounding to D digits can cause.

## A real relation keeps its coefficients

The sum s of 1/n² over n ≥ 1, computed as a series and not from any closed form, is searched for a relation with π².

| Digits D | Relation found for (s, π²) |
| --- | --- |
| 12 | (−6, 1) |
| 20 | (−6, 1) |
| 40 | (−6, 1) |

The same coefficients return at every precision: −6s + π² = 0, so the guess is s = π²/6. With m = 2 numbers, chance alone would produce relations with coefficients of about 10^{D/2}, often a few times smaller, which at D = 12 is still more than 10⁵, so coefficients of size 6 are far below the noise. The guess is still a `conjecture` until `maths:derivation` proves it.

## A spurious relation changes as the digits grow

Euler's constant γ is searched for a relation with 1, π, log 2 and e, among which none is expected. Each relation's residual is then evaluated with γ at full precision.

| Digits D | Relation for (γ, 1, π, log 2, e) | Largest coefficient | Residual at full precision | Noise size 10^{D/5} |
| --- | --- | --- | --- | --- |
| 8 | (−8, −17, −10, 2, 19) | 19 | −2.8 × 10⁻⁶ | 40 |
| 12 | (−59, 77, 24, 143, −80) | 143 | 3.1 × 10⁻¹⁰ | 250 |
| 20 | (14353, 4286, −7697, −22804, 10086) | 22 804 | −2.7 × 10⁻¹⁶ | 10 000 |
| 30 | (−82731, −349526, −500814, −912, 725188) | 725 188 | 2.2 × 10⁻²⁴ | 1 000 000 |

Every precision gives a different relation, its largest coefficient stays within a factor of three of the noise size and grows with D at about the rate the noise size predicts, and each relation fails the same test once one or two more digits of γ are compared. A guess built from the 12-digit row would be refuted by the 20-digit search.

## Why the noise size is 10^{D/m}

Take m real numbers of order 1 and the integer vectors whose entries are at most H in size; there are about (2H)^m of them. Their combinations spread over an interval of width about H times the numbers' total size, and the tolerance for coefficients of size H is a window about H × 10^{−(D−1)} wide, so each vector lands in it by chance with probability about 10^{−(D−1)}, whatever H is. Some vector is therefore expected to pass once (2H)^m reaches about 10^{D−1}, which happens at H of about ½·10^{(D−1)/m}, a few times below 10^{D/m}. Any m numbers known to D digits are expected to admit a relation of that size, true or not, and only a relation far smaller than it, which keeps its coefficients as D grows, is evidence.
