import {
  applyCommand,
  celKey,
  ellipse,
  emptyDocument,
  makeLayer,
  newId,
  parseHex,
  plotToPatch,
  readRegion,
  resolveCel,
  spriteRegion,
  type Command,
  type Document,
} from "@oxel/core";
import { describe, expect, it } from "vitest";
import { createPluginOxcel, decodeOxcel, encodeOxcel } from "../brushes/oxcel-format";
import { BUILTIN_PLUGINS } from "./builtin-plugins";
import { compileUserPlugin, runPlugin, STARTER_PLUGIN_TEMPLATES } from "./runtime";

function makeSpriteDoc(framesCount = 2): { doc: Document; layerId: string; frameIds: string[] } {
  const doc = emptyDocument("plugin-test");
  const colors = [
    0x00000000,
    parseHex("#14121d"), // 1 dark outline
    parseHex("#2d324c"), // 2 slate shadow
    parseHex("#4f5d80"), // 3 slate mid
    parseHex("#8498bd"), // 4 slate light
    parseHex("#d2e0f5"), // 5 slate highlight
    parseHex("#a83820"), // 6 ember shadow
    parseHex("#f2662e"), // 7 ember mid
    parseHex("#ffbd73"), // 8 ember highlight
  ];
  const f0 = "frm_p000000001";
  applyCommand(doc, { t: "sprite.create", width: 32, height: 32, colorMode: "indexed", palette: colors, frameId: f0 });
  applyCommand(doc, {
    t: "palette.ramps",
    ramps: [
      { id: "rmp_slate", name: "Slate", indices: [1, 2, 3, 4, 5] },
      { id: "rmp_ember", name: "Ember", indices: [6, 7, 8] },
    ],
  });
  const layer = makeLayer("Character", "base");
  applyCommand(doc, { t: "layer.add", layer, index: 0 });
  const body = ellipse({ x: 8, y: 6, w: 16, h: 18 }, true);
  const patch = plotToPatch(doc.sprite!, layer.id, f0, [
    { points: body, value: 3 },
    { points: [[14, 12]], value: 8 }, // high-contrast eye glint
    { points: [[15, 16]], value: 4 }, // low-contrast orphan pixel
  ]);
  applyCommand(doc, patch!);

  const frameIds = [f0];
  for (let i = 1; i < framesCount; i++) {
    const fid = newId("frm");
    applyCommand(doc, { t: "frame.add", frame: { id: fid, durationMs: 100 }, index: i, copyFrom: f0 });
    frameIds.push(fid);
  }
  return { doc, layerId: layer.id, frameIds };
}

function applyAll(doc: Document, cmds: Command[]) {
  if (!cmds.length) return;
  applyCommand(doc, cmds.length === 1 ? cmds[0]! : { t: "batch", label: "plugin", cmds });
}

describe("5 bundled art-enhancing plugins", () => {
  it("ships all 5 required first-party plugins", () => {
    const ids = BUILTIN_PLUGINS.map((p) => p.id);
    expect(ids).toEqual([
      "smart-rim-light",
      "palette-harmonizer",
      "auto-outline-polish",
      "seamless-iso-helper",
      "cast-ground-shadow",
    ]);
  });

  it("1. Smart Rim-Light & Atmospheric Depth creates Rim Light layer with highlights", () => {
    const { doc, layerId, frameIds } = makeSpriteDoc(2);
    const plugin = BUILTIN_PLUGINS.find((p) => p.id === "smart-rim-light")!;
    const out = runPlugin(
      plugin,
      doc.sprite!,
      {
        layerId,
        frameId: frameIds[0],
        params: { lightDir: "tl", rimWidth: 1, rimSteps: 1, atmoDepth: 0.25, outputMode: "dedicated-layer", allFrames: true },
      },
      true,
    );
    expect(out.ok).toBe(true);
    expect(out.commands.length).toBeGreaterThanOrEqual(2);
    expect(out.previewImage?.width).toBe(32);

    applyAll(doc, out.commands);
    const rimLayer = doc.sprite!.layers.find((l) => l.name === "Rim Light");
    expect(rimLayer).toBeDefined();
    const rimGrid = readRegion(doc.sprite!, resolveCel(doc.sprite!, celKey(rimLayer!.id, frameIds[0]!)), spriteRegion(doc.sprite!));
    expect(rimGrid.some((v) => v > 0)).toBe(true);
  });

  it("2. Palette Harmonizer & Retro Consoles remaps to GameBoy DMG and harmonizes warm", () => {
    const { doc, layerId, frameIds } = makeSpriteDoc(1);
    const plugin = BUILTIN_PLUGINS.find((p) => p.id === "palette-harmonizer")!;

    const gbOut = runPlugin(plugin, doc.sprite!, { layerId, frameId: frameIds[0], params: { preset: "gameboy" } });
    expect(gbOut.ok).toBe(true);
    applyAll(doc, gbOut.commands);
    // Transparent + 4 GameBoy colors = 5 palette entries
    expect(doc.sprite!.palette.colors.length).toBe(5);
    expect(doc.sprite!.palette.colors[0]).toBe(0);

    const warmOut = runPlugin(plugin, doc.sprite!, {
      layerId,
      frameId: frameIds[0],
      params: { preset: "warm-harmonize", strength: 0.8 },
    });
    expect(warmOut.ok).toBe(true);
    expect(warmOut.commands.some((c) => c.t === "palette.set")).toBe(true);
  });

  it("3. Auto-Outline & Cluster Polish cleans low-contrast orphans, keeps high-contrast eye, and draws selout", () => {
    const { doc, layerId, frameIds } = makeSpriteDoc(1);
    const plugin = BUILTIN_PLUGINS.find((p) => p.id === "auto-outline-polish")!;
    const out = runPlugin(plugin, doc.sprite!, {
      layerId,
      frameId: frameIds[0],
      params: { outlineStyle: "selout", lightDir: "tl", cleanOrphans: true, cleanJaggies: true, orphanThreshold: 0.3 },
    });
    expect(out.ok).toBe(true);
    applyAll(doc, out.commands);

    const baseGrid = readRegion(doc.sprite!, resolveCel(doc.sprite!, celKey(layerId, frameIds[0]!)), spriteRegion(doc.sprite!));
    // High-contrast eye glint (index 8 on index 3) preserved, low-contrast orphan (4 on 3) cleaned to 3
    expect(baseGrid[12 * 32 + 14]).toBe(8);
    expect(baseGrid[16 * 32 + 15]).toBe(3);

    const outlineLayer = doc.sprite!.layers.find((l) => l.name === "Outline");
    expect(outlineLayer).toBeDefined();
    const outGrid = readRegion(doc.sprite!, resolveCel(doc.sprite!, celKey(outlineLayer!.id, frameIds[0]!)), spriteRegion(doc.sprite!));
    expect(outGrid.some((v) => v > 0)).toBe(true);
  });

  it("4. Seamless Tile & Isometric Helper wraps seamlessly and builds 2:1 isometric blocks", () => {
    const { doc, layerId, frameIds } = makeSpriteDoc(1);
    const plugin = BUILTIN_PLUGINS.find((p) => p.id === "seamless-iso-helper")!;

    const wrapOut = runPlugin(plugin, doc.sprite!, {
      layerId,
      frameId: frameIds[0],
      params: { mode: "seamless-wrap", offsetX: 16, offsetY: 16, blendEdge: 2 },
    });
    expect(wrapOut.ok).toBe(true);
    applyAll(doc, wrapOut.commands);

    const isoOut = runPlugin(plugin, doc.sprite!, {
      layerId,
      frameId: frameIds[0],
      activeColor: 3,
      params: { mode: "iso-cube", isoWidth: 24, isoDepth: 10 },
    });
    expect(isoOut.ok).toBe(true);
    applyAll(doc, isoOut.commands);
    const isoLayer = doc.sprite!.layers.find((l) => l.name === "Iso Block");
    expect(isoLayer).toBeDefined();
    const isoGrid = readRegion(doc.sprite!, resolveCel(doc.sprite!, celKey(isoLayer!.id, frameIds[0]!)), spriteRegion(doc.sprite!));
    // Has at least 3 distinct shaded values (top, left, right/outline)
    expect(new Set(isoGrid).size).toBeGreaterThanOrEqual(4);
  });

  it("5. Drop Shadow & Cast Ground Shadow creates Shadow layer at bottom across ALL animation frames", () => {
    const { doc, layerId, frameIds } = makeSpriteDoc(3);
    const plugin = BUILTIN_PLUGINS.find((p) => p.id === "cast-ground-shadow")!;
    const out = runPlugin(plugin, doc.sprite!, {
      layerId,
      frameId: frameIds[0],
      params: { shadowStyle: "contact-ellipse", allFrames: true, opacity: 0.6 },
    });
    expect(out.ok).toBe(true);
    applyAll(doc, out.commands);

    expect(doc.sprite!.layers[0]!.name).toBe("Shadow");
    expect(doc.sprite!.layers[0]!.blend).toBe("multiply");
    // Verify shadow exists on EVERY frame
    for (const fid of frameIds) {
      const g = readRegion(doc.sprite!, resolveCel(doc.sprite!, celKey(doc.sprite!.layers[0]!.id, fid)), spriteRegion(doc.sprite!));
      expect(g.some((v) => v > 0)).toBe(true);
    }
  });
});

describe("user-authored plugin sandbox & .oxcel bundle", () => {
  it("compiles, executes, exports, and re-imports a user plugin safely", () => {
    const { doc, layerId, frameIds } = makeSpriteDoc(1);
    const tpl = STARTER_PLUGIN_TEMPLATES[0]!;
    const pkg = createPluginOxcel(tpl);
    const decoded = decodeOxcel(encodeOxcel(pkg));
    expect(decoded.kind).toBe("plugin");
    expect(decoded.plugins).toHaveLength(1);

    const compiled = compileUserPlugin(decoded.plugins![0]!);
    const out = runPlugin(compiled, doc.sprite!, { layerId, frameId: frameIds[0] });
    expect(out.ok).toBe(true);
    expect(out.commands.length).toBe(1);
    applyAll(doc, out.commands);
  });

  it("blocks forbidden DOM, network, Tauri, and prototype escapes", () => {
    const badSources = [
      "window.alert(1); return { commands: [] };",
      "document.cookie; return { commands: [] };",
      "fetch('https://evil.example'); return { commands: [] };",
      "__TAURI__.invoke('key_info'); return { commands: [] };",
      "const f = Function('return this'); return { commands: [] };",
      "({}).constructor.constructor('return process')(); return { commands: [] };",
    ];
    for (const source of badSources) {
      expect(() =>
        compileUserPlugin({
          id: "evil-plugin",
          name: "Evil",
          version: "1.0.0",
          author: "Attacker",
          description: "Bad",
          kind: "filter",
          params: [],
          source,
        }),
      ).toThrow(/Sandbox policy violation/i);
    }
  });

  it("blocks disallowed command types emitted by user plugins", () => {
    const { doc, layerId, frameIds } = makeSpriteDoc(1);
    const badCmdPlugin = compileUserPlugin({
      id: "bad-cmd",
      name: "Bad Cmd",
      version: "1.0.0",
      author: "User",
      description: "Tries to emit doc.restore",
      kind: "filter",
      params: [],
      source: `return { commands: [{ t: "doc.restore", sprite: null }] };`,
    });
    const out = runPlugin(badCmdPlugin, doc.sprite!, { layerId, frameId: frameIds[0] });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/not permitted/i);
  });
});
