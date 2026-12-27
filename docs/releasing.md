# Releasing

Nothing has been published yet. Both packages are marked `"private": true`. While that is there npm does not publish them, and a version tag fails before it does anything.

## Once, before the first release

1. Choose the real name, then run the rename and the checks:
   ```
   npm run rename-project -- <npm-scope> <name> <github-owner>
   npm test
   npm run test:plugin
   npm run check
   ```
2. Make a **public** GitHub repository and push to it. In its settings, turn on private vulnerability reporting, protect `main`, and make an environment called `npm` that needs your approval.
3. Make the npm scope at npmjs.com and turn on two-factor sign-in.
4. Put a relay online, as [relay/README.md](../relay/README.md) says, and set its address as `RELAY` in `packages/daemon/src/config.ts`. Run `npm run build`.
5. Remove the publishing lock, set the date in `CHANGELOG.md` (`## 0.3.0 - 2027-01-31`), and commit:
   ```
   npm pkg delete private -w packages/protocol -w packages/daemon
   ```
6. Publish the first version by hand, the protocol first. npm lets you set up trusted publishing only for a package that exists. This first version has no provenance, because npm can only make that from CI.
   ```
   npm login
   npm publish -w packages/protocol
   npm publish -w packages/daemon
   ```
7. For **each** package on npmjs.com, open Settings, then Trusted publishing, then GitHub Actions. Enter the owner, the repository, the workflow `publish.yml` and the environment `npm`. Also allow direct publishing with `npm publish`, which is off by default. npm drops this setup if no release uses it within 2 days, so do it just before the next version.

## Every release

**Pushing to `main` is already the release for plugin users,** because the marketplace takes the plugin from there. So the relay must be online, set as `RELAY` and tried between two homes before the push. The tag is only for npm.

1. Set the new version in `packages/protocol/package.json`, `packages/daemon/package.json` (also its protocol dependency), `packages/daemon/src/config.ts` and `plugin/.claude-plugin/plugin.json`. Add the section to `CHANGELOG.md`.
2. `npm install --ignore-scripts && npm test && npm run test:plugin && npm run check`
3. Merge to `main`, then tag it:
   ```
   git tag v0.2.1
   git push origin v0.2.1
   ```

The tag starts `publish.yml`. It checks and tests everything again, publishes what is not on npm yet with provenance, and makes a GitHub release from the changelog. The plugin itself is not on npm: users get it from the repository through the plugin marketplace.

## Counting users honestly

Downloads, dependent projects and contributors must be real. Never add packages, scripts or CI jobs whose purpose is to raise a number. The plugin does not download the npm packages, so plugin users do not appear in npm's numbers.
