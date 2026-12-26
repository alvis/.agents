# Marketing

Product marketing for people who ship their own products: deciding how big a piece of news is, saying it in words customers use, telling the right people in the right order, and learning from what happened. Depends on `essential`.

Why: a release and a launch are different jobs. Code that works does not explain itself, and a loud launch of something nobody outside the team has used costs the attention the next one needs. This plugin separates the two, ties every public claim to a source, and leaves every publish button to the user.

## Skills

| Skill | Use when |
| --- | --- |
| `marketing:launch` | Launching or announcing a product, feature, integration, price, or beta, or finding out why a launch fell flat. It checks what is true today, sizes the news as Major, Notable, or Small, sets one goal and date, positions the product against what customers would do otherwise, writes and tests the message, chooses channels with their current rules, writes the copy, runs a go/no-go check and an ordered launch day, and compares the result with a baseline. |

Everything about one launch lives in a single plan file: claims with their sources, position, message, measures, channels, assets, calendar, readiness, run sheet, and results. `launch` writes the copy itself and hands the demo to `creative:demo`, films to `creative:motion-design`, pages to `web:design`, and images to `web:imagine` when those plugins are installed; without them it leaves a complete brief in the plan.

It prepares and never publishes. Posts, emails, listings, press contact, spending, and price changes each wait for approval of the exact text, place, and time.
