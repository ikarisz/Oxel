<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/oxel-logo-on-dark.svg">
    <img src="docs/media/oxel-logo-on-light.svg" alt="Oxel" height="56">
  </picture>
</p>

<p align="center">
  <b>Sprites and animation for 2D games, drawn by you and Claude.</b><br>
  A local-first pixel art workstation for macOS, Windows and Linux. Draw by hand with layers, palettes and a timeline,<br>
  or describe what you need and watch Claude draw, shade and animate it on the same canvas.
</p>

<p align="center">
  <a href="https://github.com/ikarisz/Oxel/releases/latest"><img alt="Download" src="https://img.shields.io/github/v/release/ikarisz/Oxel?include_prereleases&label=download&color=f2662e&style=flat-square"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/macOS%20·%20Windows%20·%20Linux-232325?style=flat-square">
  <img alt="Built with Tauri and Rust" src="https://img.shields.io/badge/Tauri%202%20·%20Rust-232325?style=flat-square">
  <a href="LICENSE"><img alt="License: PolyForm Noncommercial" src="https://img.shields.io/badge/license-noncommercial-232325?style=flat-square"></a>
</p>

<p align="center">
  <img src="docs/media/lyra-run-scene.gif" alt="Lyra the elf ranger running through a pixel-art dusk scene" width="720">
</p>

---

## What it is

Oxel is a pixel-art editor designed so that an AI agent can see, understand and draw precisely, while still being a complete tool for people who draw by hand.

- **Draw like a pro.** Pencil, line, rectangle, ellipse, fill and eyedropper, brush sizes, layers with opacity and blend modes, indexed palettes with ramps, onion skin, frames, tags and a live animation preview with a run test.
- **Ask Claude.** Describe a sprite or attach a reference image. Claude Opus 5.5 builds palettes, draws on layers, shades by light direction, adds outlines, rigs parts and animates walk, run and idle cycles. Every change is a normal edit you can undo, or undo the whole run at once.
- **Bring your own agent.** Oxel runs a local MCP server, so Claude Code, Claude Desktop or any MCP client can draw in the open document while you watch.
- **Ship to your engine.** Export sprite sheets, animated GIF, Aseprite JSON, Godot `SpriteFrames`, Phaser atlases and Unity slices.
- **Local first.** Documents are `.pxl` files on your disk. Your Anthropic API key lives in the system keychain and is only ever sent to `api.anthropic.com`.

<p align="center">
  <img src="docs/media/oxel-editor.png" alt="The Oxel editor with Lyra open: tools, canvas, timeline with thumbnails, preview, layers, palette and the Claude panel" width="100%">
</p>

## Download

Get the latest build from [Releases](https://github.com/ikarisz/Oxel/releases/latest).

| Platform | File |
| --- | --- |
| macOS (Apple silicon and Intel) | `Oxel_<version>_aarch64.dmg`, `Oxel_<version>_x64.dmg` |
| Windows 10 and 11 | `Oxel_<version>_x64-setup.exe` or `.msi` |
| Linux | `.AppImage`, `.deb`, `.rpm` |

The builds are not code-signed yet. On macOS, right-click Oxel and choose **Open** the first time, or run `xattr -cr /Applications/Oxel.app`. On Windows, choose **More info → Run anyway** in SmartScreen.

## Drawing with Claude

1. Open **Settings** (`⌘,` / `Ctrl+,`) and paste your [Anthropic API key](https://console.anthropic.com/). It is saved in the macOS Keychain, Windows Credential Manager or Secret Service.
2. Type what you want on the start screen or in the Claude panel (`⌘J`), for example *“A 32×32 fire slime with a 4-frame idle, warm palette”*.
3. Attach reference images with the image button. Claude can extract their palette or pixelize them.

Runs use your key and are billed by Anthropic. Each run stops at 150 steps, $5 or 45 minutes, whichever comes first.

## Connect an agent over MCP

Oxel listens on `http://127.0.0.1:7428/mcp` while it is open, protected by a token that only exists on your machine. **Settings → Connect an agent** shows your exact commands and a prompt you can paste into any agent so it installs Oxel by itself:

```text
Connect yourself to Oxel, the pixel-art app running on this computer, as an MCP server named "oxel".
If you are Claude Code, run:
claude mcp add --transport http oxel http://127.0.0.1:7428/mcp --header "Authorization: Bearer <token>"
If you are another MCP client that launches local commands, add {"mcpServers":{"oxel":{"command":"<path to Oxel>","args":["mcp"]}}}
Then call document_status to confirm the connection.
```

`oxel mcp` is a stdio bridge built into the app binary. It starts Oxel when it is not running. Agents get every drawing tool plus `document_status`, `new_document`, `open_document`, `save_document` and `export_file`.

## Build from source

Requirements: Node 22+, pnpm 10, Rust stable and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```bash
pnpm install
pnpm app          # run the desktop app in development
pnpm app:build    # build installers into apps/desktop/src-tauri/target/release/bundle
pnpm test         # TypeScript tests (vitest)
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

`pnpm dev` runs only the interface in a browser at `localhost:1420`, without the keychain, file dialogs or MCP.

## How it is built

```
apps/desktop          Tauri 2 app: Rust shell (keychain, file I/O, Anthropic transport, MCP server) + React UI
packages/core         Pure TypeScript document model, commands, compositing, codecs (.pxl, PNG, GIF)
packages/agent-tools  The 53 tools Claude uses, validated with zod; the same code runs for hand edits
packages/agent-runner The agent loop (Claude Opus 5.5, adaptive thinking, context editing) and the MCP handler
```

Every edit, by hand, by the in-app agent or by an MCP client, is a `Command` applied through one function, so undo, history and rendering are identical for people and agents. `apps/web` and `apps/worker` hold the earlier cloud version (Cloudflare Workers and Supabase) and are no longer the main app.

## License

Oxel is **source-available** under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, study, modify and share it for any noncommercial purpose, including personal projects, hobby games, education and research. **Selling Oxel, offering it as a paid service or using it in a commercial product is not permitted** without written permission from the author. Art you create with Oxel is yours.

## Credits

- Design pass guided by [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), CC BY 4.0.
- Fonts: [Geist and Geist Mono](https://vercel.com/font) (SIL OFL). Icons: [Lucide](https://lucide.dev) (ISC).
- AI: [Claude](https://www.anthropic.com/claude) by Anthropic.
