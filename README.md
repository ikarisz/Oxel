<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/oxel-logo-on-dark.svg">
    <img src="docs/media/oxel-logo-on-light.svg" alt="Oxel" height="56">
  </picture>
</p>

<p align="center">
  <b>Sprites, animation, and 2D game art — drawn by you and AI agents.</b><br>
  A local-first desktop workstation for macOS, Windows, and Linux built with Tauri 2 + Rust + TypeScript.<br>
  Draw by hand with layers, ramps, custom brushes, and a timeline, convert 3D models to pixel art,<br>
  or connect an AI agent over MCP to draw, shade, rig, and animate on the same canvas.
</p>

<p align="center">
  <a href="https://github.com/ikarisz/Oxel/releases/latest"><img alt="Download" src="https://img.shields.io/github/v/release/ikarisz/Oxel?include_prereleases&label=download&color=f2662e&style=flat-square"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/macOS%20·%20Windows%20·%20Linux-232325?style=flat-square">
  <img alt="Built with Tauri and Rust" src="https://img.shields.io/badge/Tauri%202%20·%20Rust-232325?style=flat-square">
  <a href="LICENSE"><img alt="License: PolyForm Noncommercial" src="https://img.shields.io/badge/license-noncommercial-232325?style=flat-square"></a>
</p>

<p align="center">
  <img src="docs/media/oxel-showcase.gif" alt="Oxel desktop workstation: Welcome screen, full sprite editor, and live MCP-drawn Ember Slime" width="760">
</p>

---

## Real Results

| Live MCP Drawing (`ember-slime-mcp.png`) | Animated Scene (`lyra-run-scene.gif`) |
| :---: | :---: |
| <img src="docs/media/ember-slime-mcp.png" alt="32x32 Ember Slime drawn via Oxel MCP tools: palette_generate, draw, shade, auto_outline" width="280"> | <img src="docs/media/lyra-run-scene.gif" alt="Lyra the elf ranger running through a pixel-art dusk scene" width="440"> |
| *32×32 Ember Slime drawn live via Oxel MCP (`palette_generate` → `draw` → `shade` cel+rim+AO → `auto_outline` selout)* | *Lyra 48×48 8-frame run cycle rigged and animated with Oxel tools* |

---

## What It Does

Oxel is designed so that **humans and AI agents share the exact same `Command` pipeline** — every brush stroke, layer edit, rig bake, or MCP tool call is undoable, deterministic, and rendered identically.

- **Pro Pixel & Sprite Workstation.** Pencil, eraser, line, rectangle, ellipse, flood fill, eyedropper, custom **Brush Studio** (`.oxcel` presets), layers (groups, clipping, opacity, blend modes), indexed palettes with hue-shifted ramps, onion skin, frame tags, and live animation preview.
- **3D-to-2D Pixel Art Converter.** Load built-in 3D presets or `.glb` / `.gltf` / `.obj` models, configure camera angle (Side, Iso 2:1, 3/4, Front, Turntable), lighting, palette quantization, dithering, and outlines, then bake static sprites or multi-frame animations directly into layers.
- **AI Agent & Handmade Techniques.** Built-in agent panel (BYOK saved in OS keychain) plus **MCP server** (`http://127.0.0.1:7428/mcp` & `oxel mcp` stdio bridge) exposing drawing, ramp shading (`shade`, `restyle`, `dither`), selective outlining (`auto_outline`), rigging & motion (`rig_define`, `rig_pose`, `rig_bake`, `motion_template`, `follow_chain`), tileable textures (`texture`, `stamp`, `roughen`, `text`), normal maps, and FX (`fx_generate`).
- **Plugin System.** Built-in Plugin Manager to enable, inspect, and extend editor workflows safely.
- **Ship to Your Engine.** Export PNG sprite sheets (1× / 4×), animated GIF, Aseprite JSON, Godot `SpriteFrames`, Phaser atlases, Unity slices, and local `.pxl` files.
- **Local-First Security.** Documents stay on your disk. API keys are stored in the OS keychain (Windows Credential Manager, macOS Keychain, Linux Secret Service) inside the Rust shell and never enter the webview bundle.

<p align="center">
  <img src="docs/media/oxel-editor.png" alt="The Oxel editor with Lyra open: tools, canvas, timeline with thumbnails, preview, layers, palette and the AI panel" width="100%">
</p>

## Download

Get the latest build from [Releases](https://github.com/ikarisz/Oxel/releases/latest).

| Platform | File |
| --- | --- |
| macOS (Apple Silicon & Intel) | `Oxel_<version>_aarch64.dmg`, `Oxel_<version>_x64.dmg` |
| Windows 10 & 11 | `Oxel_<version>_x64-setup.exe` or `.msi` |
| Linux | `.AppImage`, `.deb`, `.rpm` |

> Builds are currently unsigned. On macOS, right-click Oxel → **Open** (or `xattr -cr /Applications/Oxel.app`). On Windows SmartScreen, choose **More info → Run anyway**.

## Connect an Agent over MCP

Oxel listens on `http://127.0.0.1:7428/mcp` while open, protected by a local bearer token. **Settings → Connect an agent** shows your exact command and a one-click prompt:

```text
Connect yourself to Oxel, the pixel-art app running on this computer, as an MCP server named "oxel".
If you are Claude Code, run:
claude mcp add --transport http oxel http://127.0.0.1:7428/mcp --header "Authorization: Bearer <token>"
If you are another MCP client that launches local commands, add {"mcpServers":{"oxel":{"command":"<path to Oxel>","args":["mcp"]}}}
Then call document_status to confirm the connection.
```

## Build & Verify from Source

Requirements: Node 22+, pnpm 10, Rust stable, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```bash
pnpm install
pnpm app          # run the Tauri desktop app in development
pnpm app:build    # build installers into apps/desktop/src-tauri/target/release/bundle
pnpm typecheck    # TypeScript check across all 5 workspace packages
pnpm test         # 250 Vitest tests across core, desktop features, agent-tools, agent-runner
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml   # 18 Rust security & MCP tests
```

`pnpm dev` runs only the frontend UI in a browser at `http://localhost:1420` (without OS keychain, native file dialogs, or the Rust MCP server).

## Architecture

```text
apps/desktop          Tauri 2 app: Rust shell (keychain, file I/O, AI transport, MCP server) + React UI + 3D-to-2D + Brushes + Plugins
packages/core         Pure TypeScript document model, Command engine, compositing, codecs (.pxl, PNG, GIF)
packages/agent-tools  Zod-validated AI & MCP drawing, shading, animation, map, and inspection tools
packages/agent-runner Streaming agent loop, multi-provider client, pricing, and MCP JSON-RPC bridge
```

## License

Oxel is **source-available** under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, study, modify, and share it for any noncommercial purpose, including personal projects, hobby games, education, and research. **Selling Oxel, offering it as a paid service, or using it in a commercial product is not permitted** without written permission from the author. Art you create with Oxel is yours.

## Credits

- Design pass guided by [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), CC BY 4.0.
- Fonts: [Geist and Geist Mono](https://vercel.com/font) (SIL OFL). Icons: [Lucide](https://lucide.dev) (ISC).
