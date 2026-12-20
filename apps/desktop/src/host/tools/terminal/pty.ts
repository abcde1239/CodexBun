export type TerminalDimensions = { cols: number; rows: number };
export type TerminalOutput = { data: (bytes: Uint8Array) => void; end: () => void };
export type ProjectPty = {
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  stop: () => Promise<void>;
  exited: Promise<number | null>;
};
