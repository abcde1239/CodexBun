export type HookCatalog = {
  cwd: string;
  hooks: {
    event: string;
    source: string;
    plugin?: string;
    enabled: boolean;
    trust: string;
    handler: string;
  }[];
  issues: number;
};
