// Keep the emulator, fit addon and CSS outside the initial workbench chunk.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

export { Terminal, FitAddon };
