# Workspaces design

## Goal

Several packages in one repository, installed together, able to depend on each other.

## Behaviour

- The root `package.json` lists folders in `workspaces`, as an array or `{ "packages": [] }`.
- Running Flux at the root or in a workspace folder operates on the whole workspace. Any other folder is a normal project.
- `install <package>` records it in the `package.json` of the current folder.
- A dependency named like a workspace is linked to that folder when the range is `workspace:*` or matches its version. Otherwise it comes from the registry.

## Layout

- One `flux-lock.json` and one virtual store, `node_modules/.flux`, both at the root.
- Each workspace gets its own `node_modules` holding only its declared dependencies.
- `importers` in the lockfile has one entry per workspace folder. The root keeps its resolved versions in `roots`, the others in `importers[path].resolved`, so existing lockfiles stay valid.

## Scripts

Project scripts run for every workspace, dependencies first and the root last. `onlyBuiltDependencies` is read from the root only.

## Not covered

Running a script across workspaces, filtering, publishing and rewriting `workspace:` ranges.
