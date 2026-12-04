# Publishing JustInTime

The 1.0.0 VSIX is built and attached to the [v1.0.0 GitHub release](https://github.com/Pranaav003/justintime/releases/tag/v1.0.0). Everything below needs your own accounts, so only you can do it. It takes about 15 minutes the first time.

## VS Code Marketplace

1. **Create the publisher.** Go to https://marketplace.visualstudio.com/manage, sign in with your Microsoft account and click **Create publisher**. Use the ID `pranaaviyer` (it must match `"publisher"` in `package.json`). The display name can be anything, for example "Pranaav Iyer".
2. **Create an Azure DevOps organization** if you don't have one: https://dev.azure.com, sign in with the same Microsoft account and accept the prompt to create an organization (any name).
3. **Create a personal access token.** In Azure DevOps, click the user-settings icon (top right) → **Personal access tokens** → **New Token**.
   - Organization: **All accessible organizations** (the token fails with a single organization)
   - Expiration: up to one year
   - Scopes: **Custom defined** → **Show all scopes** → **Marketplace** → tick **Manage**
   - Copy the token. Azure shows it only once.
4. **Log in vsce** (it stores the token in your keychain):
   ```bash
   cd ~/Documents/ComputerScience/Approjects/justintime
   git checkout main && git pull
   npx @vscode/vsce login pranaaviyer
   ```
   Paste the token when asked.
5. **Publish.** This builds `dist/` (through `vscode:prepublish`), packages and uploads 1.0.0:

```bash
npx @vscode/vsce publish
```

The listing appears at https://marketplace.visualstudio.com/items?itemName=pranaaviyer.justintime within a few minutes (the first version can take up to an hour to be verified). Then tell Claude it is live, so the website and the 12in12 entry can link to it.

## Open VSX (optional, for VSCodium, Cursor and other editors)

1. Sign in at https://open-vsx.org with GitHub, then on https://accounts.eclipse.org create or link an Eclipse account and sign the **Open VSX Publisher Agreement** (open-vsx.org asks for this under Settings).
2. On open-vsx.org: avatar → **Settings** → **Access Tokens** → **Generate New Token**. Copy it.
3. Create the namespace once and publish the release VSIX (download it from the GitHub release first):
   ```bash
   npx ovsx create-namespace pranaaviyer -p <token>
   npx ovsx publish justintime-1.0.0.vsix -p <token>
   ```

## Later releases

Bump `version` in `package.json`, add a `CHANGELOG.md` entry, run `npm run verify`, then `npx @vscode/vsce publish` again (and `npx ovsx publish` if you use Open VSX).
