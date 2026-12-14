export type Gap = "model" | "texture" | "rig" | "gear";

export type BacklogJob = {
  id: string;
  name: string;
  kind: string;
  imageUrl: string | null;
  bodyType: string | null;
  role: string | null;
  gaps: Gap[];
  wiki: string | null;
  description: string;
  modelUrl: string | null;
};

export type GearAsset = {
  id: string;
  name: string;
  imageUrl: string | null;
  description: string;
  hasModel: boolean;
  wiki: string | null;
};

export type Backlog = {
  source: "live" | "snapshot";
  universeAddress: string;
  universeName: string;
  jobs: BacklogJob[];
  gearAssets: GearAsset[];
  warning: string | null;
};

export type Limits = {
  maxConcurrency: number;
  tripoMaxConcurrent: number;
  tripoMinIntervalMs: number;
  sandboxHobbyCap: number;
  sandboxProCap: number;
};
