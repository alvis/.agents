import { realpathSync } from "node:fs";
import { basename, dirname } from "node:path";

import { MarketplaceError, readMarketplace } from "../../../scripts/marketplace.ts";
import type { Marketplace } from "../../../scripts/marketplace.ts";

/** no marketplace checkout is reachable from the essential plugin and none was named */
export class MarketplaceRepoNotFoundError extends MarketplaceError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, "absent", options);
    this.name = "MarketplaceRepoNotFoundError";
  }
}

/**
 * finds the marketplace checkout whose plugins OpenCode loads and whose agents are installed
 *
 * an explicit repo wins and is validated by the marketplace reader. Otherwise the checkout
 * is the one holding the running essential plugin: its parent folder is `plugins` and the
 * marketplace manifest above that lists it. A layout is never guessed, so an installed
 * plugin cache needs an explicit repo
 * (ADR-2: docs/architecture/decisions/harness/adr-2-declared-marketplace-plugin-resolution.md).
 * @param essentialRoot path of the running essential plugin
 * @param repo explicit marketplace checkout from the command line
 * @returns the validated marketplace
 * @throws MarketplaceRepoNotFoundError when no checkout is reachable without `--repo`
 * @throws MarketplaceError when a checkout exists but breaks a marketplace rule
 */
export function resolveMarketplaceRepo(
  essentialRoot: string,
  repo?: string,
): Marketplace {
  if (repo !== undefined) return readMarketplace(repo);
  const own = realpathSync(essentialRoot);
  const plugins = dirname(own);
  if (basename(plugins) !== "plugins")
    throw new MarketplaceRepoNotFoundError(
      `${own} is not a source checkout: its parent folder is not plugins`,
    );
  let marketplace: Marketplace;
  try {
    marketplace = readMarketplace(dirname(plugins));
  } catch (error) {
    // a catalog that exists but breaks a rule is the user's to fix, never a rerun hint
    if (error instanceof MarketplaceError && error.kind === "absent")
      throw new MarketplaceRepoNotFoundError(
        `${own} is not a source checkout: ${error.message}`,
        { cause: error },
      );
    throw error;
  }
  if (marketplace.plugins.get("essential") !== own)
    throw new MarketplaceRepoNotFoundError(
      `${own} is not the essential plugin of marketplace ${marketplace.root}`,
    );
  return marketplace;
}
