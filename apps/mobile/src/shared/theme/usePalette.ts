import { useColorScheme } from "react-native";

export function usePalette() {
  return useColorScheme() === "dark"
    ? {
        dark: true,
        page: "#151517",
        nav: "#1c1c20",
        blue: "#95b4ff",
        composer: "#222225",
        composerSend: "#a8c7fa",
        composerSendPressed: "#86a9df",
        composerSendInk: "#062e6f",
        send: "#dfdfdf",
        sendInk: "#2d2d2d",
        tint: "#272f45",
        bubble: "#242f43",
        viewer: "rgba(21,21,23,0.95)",
        ink: "#f5f5f3",
        soft: "#aaa9a5",
        fill: "#2c2c30",
        line: "#41413f",
        danger: "#ffa599",
      }
    : {
        dark: false,
        page: "#ffffff",
        nav: "#f7f8fb",
        blue: "#304fae",
        composer: "#f5f5f6",
        composerSend: "#0b57d0",
        composerSendPressed: "#0842a0",
        composerSendInk: "#ffffff",
        send: "#242424",
        sendInk: "#ffffff",
        tint: "#e8eeff",
        bubble: "#eef3ff",
        viewer: "rgba(249,250,254,0.96)",
        ink: "#20201f",
        soft: "#626675",
        fill: "#f2f3f6",
        line: "#dededb",
        danger: "#a43b32",
      };
}
