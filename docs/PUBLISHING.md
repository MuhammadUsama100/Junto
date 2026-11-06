# Publish Junto on the VS Code Marketplace

Release prepared: **0.3.2**. Publication has not been performed.

The owner will push the local commit to GitHub. The configured remote is `https://github.com/MuhammadUsama100/Junto.git`. The updated logo is a recreation of the inline preview, saved under `assets`.

## Release verification: 0.3.2

Validated November 5, 2026 (America/Los_Angeles). The package build and archive inspection passed, including the recreated logo assets, publisher/version, MIT license, GitHub README image links, and excluded local files. The bundled JavaScript is byte-for-byte identical to the tested 0.3.1 runtime; no production TypeScript changed. The 37-test result below belongs to 0.3.1 and was not rerun for these branding and metadata changes.

SHA-256 for `junto-0.3.2.vsix`:

```text
5b5ec01c49e61fea8cad05dac9281b80edb23d37d2e3e6d96547da6002f6f2c6
```

## Previous release verification: 0.3.1

Validated on November 6, 2026:

- Type checking and linting passed; all **37 source tests** passed.
- `vsce package` produced an 18-file VSIX. Archive integrity, publisher/version metadata, MIT attribution, bundled support/privacy/notices, portable build paths, and README links passed inspection.
- A disposable VS Code 1.96.4 profile installed the VSIX and listed `usamamuhammad100.junto@0.3.1`; its bundled entrypoint was verified.
- The UI and agent integration behavior is unchanged from 0.3.0. This release did not repeat the interactive webview suite or make live agent/API calls.
- Existing editor/agent processes and the user's example repository were not modified.

SHA-256 for `junto-0.3.1.vsix`:

```text
922cb5a86fe4508a8dcab81aee3e19302f68bd16d2dea6c9c4814efe0ff08337
```

## Publisher and listing

| Field | Value |
| --- | --- |
| Extension display name | Junto |
| Extension package name | `junto` |
| Chosen publisher ID | `usamamuhammad100` |
| Publisher display name | Muhammad Usama |
| Owner / contact | Muhammad Usama — Researcher / Engineer |
| Public contact email | usamamuhammad100@gmail.com |
| License | MIT |
| Price | Free |
| Package | `junto-0.3.2.vsix` |
| Extension ID after publication | `usamamuhammad100.junto` |

The owner chose this publisher ID, but its account has not been created. Marketplace must accept it, and the signed-in account must own it. A public URL returning 404 does not guarantee that the ID is available. If your publisher has another ID, update `publisher` in `package.json` and the extension-ID references in this guide and the root README, then rebuild the VSIX before upload. The publisher ID cannot be changed after creating the publisher.

## First release: upload in the browser

1. Open the [Marketplace publisher management page](https://marketplace.visualstudio.com/manage) and sign in with your Microsoft account.
2. Create a publisher with ID **usamamuhammad100** and display name **Muhammad Usama**, if available. Use your public contact email where requested. If you already own a publisher, use that publisher instead and rebuild with its exact ID.
3. Open that publisher, choose **New extension → Visual Studio Code**, and upload `junto-0.3.2.vsix` from the project folder.
4. Review the listing and complete the portal's publish/upload flow. Wait for Marketplace validation. A successful local package build does not mean Marketplace has accepted or published it.
5. Confirm the public listing and install it in a separate VS Code profile for a final check:

   ```text
   https://marketplace.visualstudio.com/items?itemName=usamamuhammad100.junto
   ```

   ```sh
   code --install-extension usamamuhammad100.junto
   ```

VS Code has **Install from VSIX…** built in. The separate VSIX Installer extension does not create a Marketplace listing.

This browser upload route does not require creating or sharing an API token. A public source repository and verified-domain badge are not prerequisites for this route. Account registration, sign-in, and any account terms must be completed by the account owner.

## Build a release

From a source checkout with Node.js 20+:

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run package
sha256sum junto-0.3.2.vsix > junto-0.3.2.vsix.sha256
```

Use an isolated checkout for release checks when other work is running. The package command bundles dependencies and includes the README, MIT license, support and privacy files, and third-party notices. It excludes examples, source test fixtures, logs, `.env` files, and local `.agent` data.

The source manifest points to the owner's chosen repository, `https://github.com/MuhammadUsama100/Junto`. Packages rewrite README links and images to that repository's `main` branch. Push the source and make it publicly readable so the listing images and documentation resolve. The bundled extension icon works independently of GitHub.

From the project folder, push the prepared local commit when your GitHub account has access:

```sh
git push -u origin main
```

No push or GitHub authentication change was performed by the release preparation.

The earlier 0.3.1 artifact is retained locally with its original checksum. Upload 0.3.2 to use the recreated logo and GitHub listing links. If 0.3.1 is already published, upload 0.3.2 as a new version of that same extension.

## Existing local installations

The earlier extension ID was `junto-local.junto`. The public ID is a separate VS Code extension identity; private captured snapshots are not automatically migrated. Export captures with **View transcript** before switching and disable the old extension to avoid duplicate scans. Shared Git history under `.agent` is unchanged.

## Later releases

Increment the package version and matching lockfile version, update the changelog, validate, package, and upload a new version under the same Marketplace extension.

For automated publishing, Microsoft's current recommendation is **Trusted Publishing** from GitHub Actions using OIDC, or federated Microsoft Entra credentials from Azure Pipelines. This requires your repository and a policy configured on your publisher. The currently installed local `vsce` is 3.9.2; check the current CLI's OIDC support before setting up that workflow.

Microsoft's publishing documentation states that global Azure DevOps Personal Access Tokens retire on **December 1, 2026**. This guide uses manual upload for the first release instead of setting up PAT-based automation. Do not paste tokens or passwords into chat.

## Official references

Checked November 6, 2026:

- [Publishing extensions](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)
- [Extension manifest and Marketplace presentation](https://code.visualstudio.com/api/references/extension-manifest)
- [Marketplace publisher management](https://marketplace.visualstudio.com/manage)
