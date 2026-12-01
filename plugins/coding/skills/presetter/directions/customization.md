# Customization and custom presets

<purpose>
Use this reference to adapt an existing stack or package reusable Presetter behavior.
</purpose>

## Contents

<contents>
- [Choose the owning field](#choose-the-owning-field)
- [Compose variables, scripts, and assets](#compose-variables-scripts-and-assets)
- [Apply late overrides](#apply-late-overrides)
- [Extend, merge, or remove assets](#extend-merge-or-remove-assets)
- [Merge list items by key](#merge-list-items-by-key)
- [Author a reusable preset package](#author-a-reusable-preset-package)
- [Validate a custom preset](#validate-a-custom-preset)
</contents>

## Choose the owning field

<owner>
| Need | Put it in |
| --- | --- |
| Shared path or scalar substituted into content | `variables` |
| Task available through `run` | `scripts` |
| File bootstrap should generate | `assets` |
| Change that must apply after the complete inherited stack | `override` |
| Project-only command that intentionally shadows a preset task | local `package.json` |
| Behavior shared by multiple repositories | a custom preset package |

Keep ordinary reusable behavior in the preset stack. Keep only genuine project differences in the consumer config or local package script.
</owner>

## Compose variables, scripts, and assets

<compose>
```typescript
import { resolve } from 'node:path';

import esm from '@presetter/preset-esm';
import { preset } from 'presetter';

export default preset('@scope/service', {
  extends: [esm],
  variables: {
    source: 'source',
    output: 'dist',
    target: 'ES2024',
  },
  scripts: {
    start: 'node {output}/index.js',
    'schema:check': 'tsx {source}/schema/check.ts',
  },
  assets: {
    '.gitignore': ['/dist', '/coverage'],
    'service.config.json': resolve(import.meta.dirname, 'templates', 'service.config.json'),
  },
});
```

`templates/service.config.json` holds the placeholders:

```json
{ "source": "{source}", "output": "{output}" }
```

Definitions merge after earlier `extends` entries. Presetter substitutes `{variable}` placeholders, using the final variables, only in scripts and in template files referenced by path; it then merges the loaded template like any plain value. An object or array literal in the config is merged as written, so `{ source: '{source}' }` would emit a literal `{source}`. Put variable-dependent asset content in a template file. Use this initial pass for new capability. Use `override` when the change must see and amend the final inherited value.
</compose>

## Apply late overrides

<overrides>
Plain object overrides deep-merge into inherited content:

```typescript
export default preset('@scope/service', {
  extends: [esm, strict],
  override: {
    variables: {
      output: 'dist',
    },
    scripts: {
      typecheck: 'tsc --noEmit --pretty false',
    },
    assets: {
      'tsconfig.json': {
        compilerOptions: {
          noUncheckedIndexedAccess: false,
        },
      },
    },
  },
});
```

Use a local package script instead when the difference is intentionally private to one package and should win only at runtime:

```json
{
  "scripts": {
    "build": "vite build",
    "test": "run test --"
  }
}
```

`presetter run build` uses `vite build`; `presetter run build --template` bypasses the local shadow and exposes the preset task for comparison.
</overrides>

## Extend, merge, or remove assets

<assets>
Presetter merges every plain value into the inherited one using the table in [mechanics.md](../references/mechanics.md#preset-graph-and-two-pass-resolution): arrays extend, objects deep-merge, and a primitive or `null` replaces. Write only the addition:

```typescript
import { preset } from 'presetter';

export default preset('@scope/service', {
  extends: [base],
  override: {
    assets: {
      '.gitignore': ['/local-cache'],
      '.prettierignore': ['**/prisma/migrations/**'],
      'vitest.config.ts': {
        default: {
          test: { passWithNoTests: true },
        },
      },
      '.prettierrc.json': null,
    },
  },
});
```

Never write `asset((current) => [...(current ?? []), item])` or spread `...current!`; a plain array already extends the inherited list. Reach for a content function only when the value needs `context` beyond placeholder substitution, such as `packageJson`, `relativeRepoRoot`, or logic over `variables`, or must remove or replace inherited items, and build its return with `merge(current, patch)`. A function's return value replaces `current` unmerged, so return `current` for no change; filtering `current` is the way to remove inherited list items. Use `null` to suppress the asset.
</assets>

## Merge list items by key

<merge-keys>
An array of objects, such as Vitest `test.projects` or ESLint flat-config entries, appends under plain merging. To change an inherited object in place, wrap the override list:

| Need | Use |
| --- | --- |
| Amend the inherited item with the same key, and add the item when none matches | `mergeByKey(key, items)` |
| Amend the inherited item only when one with that key already exists; never add one | `mergeIfExists(key, items)` |

```typescript
import { asset, mergeByKey, preset } from 'presetter';

import type { ViteUserConfig } from 'vitest/config';

export default preset('@scope/service', {
  extends: [base],
  override: {
    assets: {
      'vitest.config.ts': asset<{ default: ViteUserConfig }>({
        default: {
          test: {
            // raises the UNIT timeout, or adds a UNIT project when none is registered
            projects: mergeByKey('test.name', [
              { test: { name: 'UNIT', testTimeout: 10_000 } },
            ]),
          },
        },
      }),
    },
  },
});
```

Replace `mergeByKey` with `mergeIfExists` to extend a project such as `INT` only when an inherited preset registers it, so a package without integration tests gains no empty project. When a preset already wraps the list with a key, a plain override array merges by that key without a wrapper. [Keyed lists](../references/mechanics.md#keyed-lists) owns the matching rules and the first release that ships `mergeIfExists`.
</merge-keys>

## Author a reusable preset package

<preset-package>
Create a normal TypeScript package containing checked-in source and templates. Install the currently compatible packages using the workspace's manager:

```bash
pnpm add @presetter/types @presetter/preset-essentials
pnpm add -D presetter typescript
```

Declare `presetter` as a peer using the compatibility range verified from the installed CLI/presets, and expose compiled source plus templates:

```json
{
  "name": "@scope/preset-service",
  "type": "module",
  "main": "lib/index.js",
  "types": "lib/index.d.ts",
  "exports": {
    ".": {
      "types": "./lib/index.d.ts",
      "default": "./lib/index.js"
    }
  },
  "files": ["lib", "templates"],
  "peerDependencies": {
    "presetter": "workspace:*"
  }
}
```

Replace `workspace:*` with the repository's verified compatible range before publishing outside that workspace.

```typescript
// src/index.ts
import { resolve } from 'node:path';

import essentials from '@presetter/preset-essentials';
import { preset } from '@presetter/types';

const templates = resolve(import.meta.dirname, '..', 'templates');

export default preset('@scope/preset-service', {
  root: resolve(import.meta.dirname, '..'),
  extends: [essentials],
  variables: {
    source: 'src',
    output: 'lib',
  },
  scripts: {
    start: 'node {output}/index.js',
  },
  assets: {
    'service.config.json': resolve(templates, 'service.config.yaml'),
  },
});
```

Set `root` to the preset package root so binaries supplied by that package resolve when consumer scripts run. Put tools required by generated/runtime behavior in the package's appropriate dependency or peer dependency fields.
</preset-package>

## Validate a custom preset

<checks>
Test the definition's default, conditional, function, merge, keyed-list, and null paths. Build the package, install/link it into a disposable representative consumer, run bootstrap, and assert generated files and runnable tasks. A generator-unit test alone does not prove serialization, binary resolution, or consumer package integration.
</checks>
