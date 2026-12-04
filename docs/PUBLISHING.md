# Publishing JustInTime

JustInTime is published on the VS Code Marketplace as `pranaaviyer.justintime`:
https://marketplace.visualstudio.com/items?itemName=pranaaviyer.justintime

Each version's VSIX is also attached to its GitHub release, for example [v1.0.0](https://github.com/Pranaav003/justintime/releases/tag/v1.0.0).

## How 1.0.0 was published

- The publisher `pranaaviyer` (display name "Pranaav Iyer") was created at https://marketplace.visualstudio.com/manage, signed in with the owner's Microsoft account.
- The VSIX was uploaded on the web: publisher page → **New extension** → **Visual Studio Code** → pick `justintime-1.0.0.vsix` → **Upload**. No token is needed for this.
- The token route did not work: `vsce login` needs an Azure DevOps personal access token, and Azure DevOps now asks for an Azure subscription (billing) before it creates an organization. We did not set one up.

## Releasing a new version

1. Bump `version` in `package.json`, add a `CHANGELOG.md` entry, and run `npm run verify`.
2. Package: `npx @vscode/vsce package` (this runs `vscode:prepublish`, which builds `dist/`).
3. Commit, push, and attach the VSIX to a GitHub release (`gh release create vX.Y.Z justintime-X.Y.Z.vsix`).
4. Sign in at https://marketplace.visualstudio.com/manage/publishers/pranaaviyer, open the **⋯** menu on JustInTime, choose **Update** and upload the new VSIX. Verification usually takes a few minutes, longer for the first upload.

If you later want command-line publishing, create a token in an Azure DevOps organization (Organization: **All accessible organizations**; Scopes: **Marketplace → Manage**), run `npx @vscode/vsce login pranaaviyer` once and paste the token, then publish with:

```bash
npx @vscode/vsce publish
```

## Open VSX (optional, for VSCodium, Cursor and other editors)

1. Sign in at https://open-vsx.org with GitHub, link an Eclipse account, and sign the Open VSX Publisher Agreement (open-vsx.org asks for this under Settings).
2. On open-vsx.org: avatar → **Settings** → **Access Tokens** → **Generate New Token**.
3. Create the namespace once and publish the release VSIX:
   ```bash
   npx ovsx create-namespace pranaaviyer -p <token>
   npx ovsx publish justintime-1.0.0.vsix -p <token>
   ```
