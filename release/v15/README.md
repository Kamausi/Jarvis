# Import and verify JARVIS OS v15

The [source manifest](manifest.json) identifies the 435 tracked files in release `547aae640676f4af9566b05032f718e6d890b27c`. The GitHub repository also carries its own Firebase configuration and these import tools.

## Check a checkout

Run `python3 release/v15/import.py` to verify every release file against the committed Git tree. Run `node release/v15/smoke.mjs` for a quick browser code check without a model download. It checks the three copies of the dashboard, parses the embedded scripts and data, then exercises arithmetic follow-ups, context expiry task confirmation, source verification, visual matching and regression counts. The repository list in `runtime/trust/repos.json` records candidates for review. No entry implies installation or approval.

## Restore the full source from the original ZIP

Use a fresh, clean clone of the `release/v15` branch. Keep the ZIP and all private files outside the checkout. The importer accepts the original Autonomous Core ZIP only. It verifies the archive digest, file list, modes and content hashes, then stages the verified source. It does not run any code from the ZIP, commit, push or deploy.

```sh
python3 release/v15/import.py --stage ~/Downloads/JARVIS_OS_v15_Autonomous_Core.zip
git diff --cached --stat
node release/v15/smoke.mjs
git commit -m "Import verified JARVIS OS v15 source and speech assets"
python3 release/v15/import.py
git push origin HEAD:refs/heads/release/v15
```

See [the release guide](../../docs/V15.md) for the full host and browser test commands. Use the full `dist/` directory at the site root for the static app. The existing Firebase production workflow deploys on pushes to `main` and stages files from a different layout. Review hosting and access settings before merging.
