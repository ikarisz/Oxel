export * from "./host";
export * from "./registry";
export * from "./helpers";
export * from "./tools/perception";
export * from "./tools/document";
export * from "./tools/drawing";
export * from "./tools/smart";
export * from "./tools/map";
export * from "./tools/reference";
export * from "./tools/animation";
export * from "./tools/lighting";
export * from "./tools/handmade";
export * from "./tools/soft-painting";
export * from "./tools/workflow";
export * from "./tools/script";

import type { ToolDef } from "./registry";
import { animationTools } from "./tools/animation";
import { documentTools } from "./tools/document";
import { drawingTools } from "./tools/drawing";
import { handmadeTools } from "./tools/handmade";
import { softPaintingTools } from "./tools/soft-painting";
import { lightingTools } from "./tools/lighting";
import { mapTools } from "./tools/map";
import { perceptionTools } from "./tools/perception";
import { referenceTools } from "./tools/reference";
import { scriptTools } from "./tools/script";
import { smartTools } from "./tools/smart";
import { workflowTools } from "./tools/workflow";

/** Every tool, in the order presented to the model (stable order keeps the prompt cache warm). */
export const allTools: ToolDef[] = [
  ...perceptionTools,
  ...documentTools,
  ...drawingTools,
  ...smartTools,
  ...mapTools,
  ...referenceTools,
  ...animationTools,
  ...lightingTools,
  ...handmadeTools,
  ...softPaintingTools,
  ...workflowTools,
  ...scriptTools,
] as unknown as ToolDef[];

export * from "./prompts/system";
