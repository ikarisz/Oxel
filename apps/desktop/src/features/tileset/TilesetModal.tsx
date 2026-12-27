import {
  composite,
  exportGodotTileSet,
  exportLdtkJson,
  exportTiledTmj,
  newId,
  renderNineSlice,
  resolveAutotile47Grid,
  type Sprite,
} from "@oxel/core";
import { Download, Grid, Layers, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { download, native, pickSave, writeFile } from "../../native";
import { useStore } from "../../store";

interface Props {
  open: boolean;
  onClose(): void;
  sprite: Sprite | null;
  embedded?: boolean;
}

type Tab = "tilemap" | "nineslice";

export function TilesetModal({ open, onClose, sprite, embedded }: Props) {
  const session = useStore((s) => s.session);
  const [tab, setTab] = useState<Tab>("tilemap");
  const [tileSize, setTileSize] = useState(16);
  const [mapW] = useState(12);
  const [mapH] = useState(8);
  const [paintMode, setPaintMode] = useState<"tile" | "collision">("tile");
  const [occupancy, setOccupancy] = useState<Uint8Array>(() => {
    const arr = new Uint8Array(12 * 8);
    for (let y = 2; y <= 5; y++) for (let x = 2; x <= 9; x++) arr[y * 12 + x] = 1;
    return arr;
  });
  const [collisions, setCollisions] = useState<Uint8Array>(() => new Uint8Array(12 * 8));
  const [notice, setNotice] = useState("");

  // 9-slice state
  const [borderL, setBorderL] = useState(4);
  const [borderR, setBorderR] = useState(4);
  const [borderT, setBorderT] = useState(4);
  const [borderB, setBorderB] = useState(4);
  const [targetW, setTargetW] = useState(96);
  const [targetH, setTargetH] = useState(48);
  const [tileMid, setTileMid] = useState(false);

  const mapCanvasRef = useRef<HTMLCanvasElement>(null);
  const sliceCanvasRef = useRef<HTMLCanvasElement>(null);

  const resolvedGrid = useMemo(() => resolveAutotile47Grid(occupancy, mapW, mapH), [occupancy, mapW, mapH]);

  const spriteComposite = useMemo(() => {
    if (!sprite?.frames[0]) return null;
    return composite(sprite, sprite.frames[0].id);
  }, [sprite]);

  useEffect(() => {
    if (!open || tab !== "tilemap" || !mapCanvasRef.current) return;
    const c = mapCanvasRef.current;
    const scale = 2;
    c.width = mapW * tileSize * scale;
    c.height = mapH * tileSize * scale;
    const ctx = c.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, c.width, c.height);

    let sheetCanvas: HTMLCanvasElement | null = null;
    if (spriteComposite) {
      sheetCanvas = document.createElement("canvas");
      sheetCanvas.width = spriteComposite.width;
      sheetCanvas.height = spriteComposite.height;
      sheetCanvas
        .getContext("2d")!
        .putImageData(
          new ImageData(new Uint8ClampedArray(spriteComposite.data), spriteComposite.width, spriteComposite.height),
          0,
          0,
        );
    }

    const cols = spriteComposite ? Math.max(1, Math.floor(spriteComposite.width / tileSize)) : 1;
    const rows = spriteComposite ? Math.max(1, Math.floor(spriteComposite.height / tileSize)) : 1;
    const tileCount = cols * rows;

    for (let y = 0; y < mapH; y++) {
      for (let x = 0; x < mapW; x++) {
        const idx = resolvedGrid[y * mapW + x]!;
        const dx = x * tileSize * scale;
        const dy = y * tileSize * scale;
        const dw = tileSize * scale;
        if (idx >= 0 && sheetCanvas) {
          const tid = idx % tileCount;
          const sx = (tid % cols) * tileSize;
          const sy = Math.floor(tid / cols) * tileSize;
          ctx.drawImage(sheetCanvas, sx, sy, tileSize, tileSize, dx, dy, dw, dw);
        } else if (idx >= 0) {
          ctx.fillStyle = "#f2662e";
          ctx.fillRect(dx, dy, dw, dw);
        }
        if (collisions[y * mapW + x]) {
          ctx.fillStyle = "rgba(229, 72, 77, 0.4)";
          ctx.fillRect(dx, dy, dw, dw);
        }
        ctx.strokeStyle = "rgba(255,255,255,0.08)";
        ctx.strokeRect(dx, dy, dw, dw);
      }
    }
  }, [open, tab, resolvedGrid, collisions, spriteComposite, tileSize, mapW, mapH]);

  useEffect(() => {
    if (!open || tab !== "nineslice" || !sliceCanvasRef.current || !sprite) return;
    const img = renderNineSlice(
      sprite,
      { x: 0, y: 0, w: sprite.width, h: sprite.height },
      { l: borderL, r: borderR, t: borderT, b: borderB },
      targetW,
      targetH,
      undefined,
      tileMid,
    );
    const c = sliceCanvasRef.current;
    c.width = img.width;
    c.height = img.height;
    c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  }, [open, tab, sprite, borderL, borderR, borderT, borderB, targetW, targetH, tileMid]);

  if (!open && !embedded) return null;

  const toggleCell = (cx: number, cy: number) => {
    if (cx < 0 || cy < 0 || cx >= mapW || cy >= mapH) return;
    const i = cy * mapW + cx;
    if (paintMode === "tile") {
      const next = new Uint8Array(occupancy);
      next[i] = next[i] ? 0 : 1;
      setOccupancy(next);
    } else {
      const next = new Uint8Array(collisions);
      next[i] = next[i] ? 0 : 1;
      setCollisions(next);
    }
  };

  const saveTextExport = async (filename: string, ext: string, content: string) => {
    if (native) {
      const p = await pickSave(filename, [{ name: ext.toUpperCase(), extensions: [ext] }]);
      if (!p) return;
      await writeFile(p, new TextEncoder().encode(content));
      setNotice(`Exported ${p}`);
    } else {
      download(filename, content, "application/json");
      setNotice(`Downloaded ${filename}`);
    }
  };

  const saveSliceToDoc = () => {
    if (!sprite || !session) return;
    session.dispatch({
      t: "slice.set",
      slice: {
        id: newId("slc"),
        name: "ui-9slice",
        kind: "nine",
        rect: {
          x: borderL,
          y: borderT,
          w: Math.max(1, sprite.width - borderL - borderR),
          h: Math.max(1, sprite.height - borderT - borderB),
        },
      },
    });
    setNotice("Saved 9-slice metadata to document.");
  };

  return (
    <div className={embedded ? "tab-studio-wrap" : "scrim"} onMouseDown={(e) => !embedded && e.target === e.currentTarget && onClose()}>
      <div className={`modal${embedded ? " embedded-studio" : ""}`} style={{ width: embedded ? "min(1040px, 100%)" : "min(760px, calc(100vw - 32px))" }}>
        <header>
          <Grid size={15} strokeWidth={1.5} />
          <h2>Tileset &amp; 9-Slice Builder</h2>
          <div className="seg" style={{ marginLeft: 8 }}>
            <button className={tab === "tilemap" ? "on" : ""} onClick={() => setTab("tilemap")}>
              Autotile 47
            </button>
            <button className={tab === "nineslice" ? "on" : ""} onClick={() => setTab("nineslice")}>
              9-Slice UI
            </button>
          </div>
          <span className="grow" />
          <button className="icon-btn" onClick={onClose} aria-label="Close Tileset Modal">
            <X size={15} />
          </button>
        </header>

        <section style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
          {!sprite ? (
            <p className="muted">Open or create a sprite first.</p>
          ) : tab === "tilemap" ? (
            <>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                  <span>Tile Size</span>
                  <select className="field sm" style={{ width: 84 }} value={tileSize} onChange={(e) => setTileSize(Number(e.target.value))}>
                    {[8, 16, 24, 32, 48, 64].map((s) => (
                      <option key={s} value={s}>{s}×{s}</option>
                    ))}
                  </select>
                </label>
                <button
                  className={`btn sm ${paintMode === "tile" ? "primary" : "ghost"}`}
                  onClick={() => setPaintMode("tile")}
                >
                  Paint Tiles
                </button>
                <button
                  className={`btn sm ${paintMode === "collision" ? "primary" : "ghost"}`}
                  onClick={() => setPaintMode("collision")}
                >
                  <Layers size={13} /> Collision Mask
                </button>
                <span className="muted" style={{ fontSize: 11, marginLeft: "auto" }}>
                  Click grid cells to paint 47-tile autotile or collision
                </span>
              </div>

              <div style={{ background: "#141418", padding: 10, borderRadius: 8, overflow: "auto", display: "grid", placeItems: "center" }}>
                <canvas
                  ref={mapCanvasRef}
                  style={{ imageRendering: "pixelated", cursor: "crosshair" }}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    const cx = Math.floor(((e.clientX - r.left) / r.width) * mapW);
                    const cy = Math.floor(((e.clientY - r.top) / r.height) * mapH);
                    toggleCell(cx, cy);
                  }}
                />
              </div>

              <div className="row" style={{ gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
                <button
                  className="btn sm"
                  onClick={() =>
                    void saveTextExport(
                      "map.tmj",
                      "tmj",
                      exportTiledTmj(sprite, tileSize, resolvedGrid, mapW, mapH, "tileset.png", collisions),
                    )
                  }
                >
                  <Download size={13} /> Tiled (.tmj)
                </button>
                <button
                  className="btn sm"
                  onClick={() => {
                    const solid = new Set<number>();
                    resolvedGrid.forEach((t, i) => {
                      if (t >= 0 && collisions[i]) solid.add(t);
                    });
                    void saveTextExport("tileset.tres", "tres", exportGodotTileSet(sprite, tileSize, "res://tileset.png", solid));
                  }}
                >
                  <Download size={13} /> Godot TileSet (.tres)
                </button>
                <button
                  className="btn sm"
                  onClick={() =>
                    void saveTextExport(
                      "project.ldtk",
                      "ldtk",
                      exportLdtkJson(sprite, tileSize, resolvedGrid, mapW, mapH, "tileset.png"),
                    )
                  }
                >
                  <Download size={13} /> LDtk (.ldtk)
                </button>
              </div>
            </>
          ) : (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: 14, alignItems: "start" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12 }}>
                  <label className="row" style={{ justifyContent: "space-between" }}>
                    Left <input className="field sm num" type="number" min={0} max={sprite.width - 1} value={borderL} onChange={(e) => setBorderL(Number(e.target.value) || 0)} />
                  </label>
                  <label className="row" style={{ justifyContent: "space-between" }}>
                    Right <input className="field sm num" type="number" min={0} max={sprite.width - 1} value={borderR} onChange={(e) => setBorderR(Number(e.target.value) || 0)} />
                  </label>
                  <label className="row" style={{ justifyContent: "space-between" }}>
                    Top <input className="field sm num" type="number" min={0} max={sprite.height - 1} value={borderT} onChange={(e) => setBorderT(Number(e.target.value) || 0)} />
                  </label>
                  <label className="row" style={{ justifyContent: "space-between" }}>
                    Bottom <input className="field sm num" type="number" min={0} max={sprite.height - 1} value={borderB} onChange={(e) => setBorderB(Number(e.target.value) || 0)} />
                  </label>
                  <label className="row" style={{ justifyContent: "space-between" }}>
                    Preview W <input className="field sm num" type="number" min={16} max={512} value={targetW} onChange={(e) => setTargetW(Number(e.target.value) || 32)} />
                  </label>
                  <label className="row" style={{ justifyContent: "space-between" }}>
                    Preview H <input className="field sm num" type="number" min={16} max={512} value={targetH} onChange={(e) => setTargetH(Number(e.target.value) || 32)} />
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={tileMid} onChange={(e) => setTileMid(e.target.checked)} />
                    Tile center instead of stretch
                  </label>
                </div>

                <div style={{ background: "#141418", minHeight: 200, borderRadius: 8, display: "grid", placeItems: "center", padding: 12 }}>
                  <canvas ref={sliceCanvasRef} style={{ imageRendering: "pixelated", maxWidth: "100%" }} />
                </div>
              </div>

              <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
                <button className="btn sm" onClick={saveSliceToDoc}>
                  Save Slice to Document
                </button>
                <button
                  className="btn sm primary"
                  onClick={() =>
                    void saveTextExport(
                      "nineslice.json",
                      "json",
                      JSON.stringify({ width: sprite.width, height: sprite.height, border: { l: borderL, r: borderR, t: borderT, b: borderB }, tileMiddle: tileMid }, null, 2),
                    )
                  }
                >
                  <Download size={13} /> Export JSON
                </button>
              </div>
            </>
          )}
          {notice && <p className="muted" style={{ fontSize: 12, margin: 0 }}>{notice}</p>}
        </section>
      </div>
    </div>
  );
}
